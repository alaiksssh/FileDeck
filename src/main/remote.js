// Access from a phone, through HubStation (since 1.5.0). HubStation is the one door of the phone:
// it pairs the phone, then relays the requests of FileDeck's phone page to this server, which
// listens on 127.0.0.1 only. While FileDeck runs, a "link" file in HubStation's data gives the port
// and a key made at each start; every request must carry that key (x-hub-key), so neither the
// network nor a web page open on this PC can reach the library. HubStation names the phone in
// x-hub-device.
//
// Each phone has its own lock: typing the PIN on the PC does not open what is locked on the phone,
// nor the other way round. Locking on the PC locks the phones too, and a phone left alone locks
// itself after a while (phones get lost).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { WebFiles, sendJson } = require('./webFiles');
const { serveFile, fileOf, libraryHeaders } = require('./protocol');

const DEFAULT_PORT = 47811; // Taken by another program: any free port, the link file says which.
const LINK_ID = 'filedeck';
const IDLE_LOCK = 15 * 60e3;
const BODY_LIMIT = 64 * 1024;
// A text saved from the editor of the page: textFiles.js refuses more than 5 MB of text, which JSON
// can make up to six times longer.
const TEXT_BODY_LIMIT = 32 * 1024 * 1024;
const PING_EVERY = 25e3; // Keeps the stream of changes open through HubStation and the phone.
const LINK_CHECK = 30e3; // HubStation installed while FileDeck runs: the link is written within this.
const DEVICE = /^[0-9a-f]{16}$/;

// What the phone page may load: its own files, the shared modules and the icons. Paths are relative
// to src/.
const STATIC_DIRS = ['ui/remote/', 'shared/'];
const STATIC_FILES = ['ui/js/icons.js', 'ui/icon.png'];
const PAGE_POLICY = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; "
  + "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

// What a phone may change of a file. The rest of a patch (the montage, the chosen picture) is the
// editor's, on the PC.
const PATCH_KEYS = ['favorite', 'seen', 'title', 'category', 'addTag', 'addTags', 'removeTag', 'removeTags', 'locked', 'resume'];
// What the phone page receives of each file.
const CLIP_KEYS = ['id', 'key', 'kind', 'name', 'ext', 'dir', 'root', 'size', 'date', 'mtime', 'duration', 'width', 'height',
  'codec', 'busy', 'broken', 'play', 'favorite', 'title', 'category', 'tags', 'isNew', 'thumb', 'locked', 'inLocked',
  // The viewer of the page, as on the PC: the marks of the editor on the seek bar, and where it stopped.
  'moments', 'resume', 'fps'];

const sameText = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * HubStation's links folder: the check's own, or the one in the user's app data. A check run with
 * data of its own and no folder of its own links nowhere: it would take the place of the user's
 * running FileDeck in HubStation.
 */
function linksDir() {
  if (process.env.HUBSTATION_LINKS) return process.env.HUBSTATION_LINKS;
  if (process.env.FILEDECK_DATA) return '';
  return path.join(process.env.APPDATA || '', 'HubStation', 'links');
}

class Remote {
  /**
   * `state(unlocked)` gives what the page of the PC gets, as a viewer with that lock would see it.
   * `actions` holds what the PC does too: update, rename, trash, moveFiles, the folders, categories
   * and tags, playable. `onChange` tells the PC that the settings of this access changed.
   */
  constructor({ settings, library, derived, privacy, state, actions, language, t, version = '', onChange = () => {}, links = linksDir(), port = DEFAULT_PORT, now = Date.now, background = () => false }) {
    Object.assign(this, { settings, library, derived, privacy, state, actions, language, t, version, onChange, links, now, background });
    this.wantedPort = port;
    this.server = null;
    this.port = 0;
    this.error = '';
    // A new key at each start: a link file left by a crash opens nothing once FileDeck runs again.
    this.key = randomBytes(32).toString('base64url');
    this.linked = false;
    this.web = new WebFiles({
      source: path.join(__dirname, '..'), dirs: STATIC_DIRS, files: STATIC_FILES, page: 'ui/remote/index.html', entry: 'ui/remote/phone.js',
    });
    // Counts the changes, so that a phone whose stream opens (again) knows whether it missed one.
    this.changes = 0;
    this.run = randomBytes(4).toString('hex');
    this.sessions = new Map(); // Device id -> { unlocked, touched }.
    this.streams = new Set(); // { res, device } of the open streams of changes.
    this.changeTimer = null;
    this.ping = null;
    this.linkTimer = null;
    // What the phone pages do, for a FileDeck started by HubStation without a window (--hub-serve): it
    // quits once no request is open (a stream of changes, a video being sent) and none came for a while.
    this.open = 0;
    this.lastAsk = now();
  }

  /** How long no phone page has asked anything; 0 while a request or a stream is open. */
  idleFor() {
    return this.open > 0 ? 0 : this.now() - this.lastAsk;
  }

  get linkFile() {
    return path.join(this.links, `${LINK_ID}.json`);
  }

  /** What the settings of the PC show. */
  view() {
    return { running: Boolean(this.server), linked: this.linked, error: this.error };
  }

  /**
   * Writes the link for HubStation, if HubStation is on this PC (its data folder exists): FileDeck
   * alone creates nothing in another app's folder.
   */
  writeLink() {
    if (!this.server || !this.links) return;
    let ready = fs.existsSync(this.links);
    try {
      if (!ready && fs.existsSync(path.dirname(this.links))) {
        fs.mkdirSync(this.links, { recursive: true });
        ready = true;
      }
    } catch (error) {
      console.error('Cannot make the HubStation links folder:', error.message);
    }
    if (!ready) {
      if (this.linked) this.onChange();
      this.linked = false;
      return;
    }
    const data = JSON.stringify({
      id: LINK_ID, name: 'FileDeck', version: this.version, port: this.port, key: this.key, pid: process.pid, exe: process.execPath,
      // Started by HubStation for a phone, without a window: HubStation shows it as in the background.
      background: Boolean(this.background()),
    });
    try {
      let current = '';
      try {
        current = fs.readFileSync(this.linkFile, 'utf8');
      } catch {
        // Not written yet.
      }
      if (current !== data) {
        fs.writeFileSync(`${this.linkFile}.tmp`, data);
        fs.renameSync(`${this.linkFile}.tmp`, this.linkFile);
      }
      if (!this.linked) {
        this.linked = true;
        this.onChange();
      }
    } catch (error) {
      console.error('Cannot write the HubStation link:', error.message);
    }
  }

  /** Removes the link, if it is still this run's (another FileDeck may have written its own). */
  removeLink() {
    if (!this.links) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.linkFile, 'utf8'));
      if (data.pid === process.pid) fs.rmSync(this.linkFile, { force: true });
    } catch {
      // No link, or not readable: nothing to remove.
    }
    this.linked = false;
  }

  /** Starts the server on 127.0.0.1, on the usual port or any free one. */
  async start() {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      this.open += 1;
      this.lastAsk = this.now();
      res.once('close', () => {
        this.open -= 1;
        this.lastAsk = this.now();
      });
      this.handle(req, res).catch((error) => {
        console.error('Remote request failed:', error.message);
        if (!res.headersSent) this.json(res, 500, { error: error.message });
        else res.destroy();
      });
    });
    // Phones keep connections open; they must not hold the app when it quits.
    server.keepAliveTimeout = 10e3;
    const listen = (port) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    try {
      await listen(this.wantedPort).catch((error) => {
        if (error.code !== 'EADDRINUSE') throw error;
        return listen(0);
      });
      this.server = server;
      this.port = server.address().port;
      this.error = '';
      this.ping = setInterval(() => this.broadcast('ping'), PING_EVERY);
      this.ping.unref?.();
      this.writeLink();
      this.linkTimer = setInterval(() => this.writeLink(), LINK_CHECK);
      this.linkTimer.unref?.();
    } catch (error) {
      this.error = error.message;
      server.close();
    }
  }

  async stop() {
    clearInterval(this.ping);
    clearInterval(this.linkTimer);
    this.ping = null;
    this.removeLink();
    for (const { res } of this.streams) res.end();
    this.streams.clear();
    const { server } = this;
    this.server = null;
    if (!server) return;
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  /** The PC was locked: every phone is locked too. */
  lockAll() {
    for (const session of this.sessions.values()) session.unlocked = false;
    this.changed();
  }

  /** The library or the settings changed: the phones read the state again, once for many changes. */
  changed() {
    this.changes += 1;
    if (this.changeTimer || !this.streams.size) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.broadcast('changed');
    }, 250);
    this.changeTimer.unref?.();
  }

  /** What the page of a phone was made from: another value means it has to be read again. */
  revision(session) {
    return `${this.run}.${this.changes}.${session.unlocked ? 'open' : 'locked'}`;
  }

  broadcast(event, data = {}, device = null) {
    for (const stream of this.streams) {
      if (device && stream.device !== device) continue;
      stream.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  /** The phone behind a request, as HubStation names it, or null for a request without the key. */
  deviceOf(req) {
    const key = req.headers['x-hub-key'];
    if (typeof key !== 'string' || !sameText(key, this.key)) return null;
    const id = String(req.headers['x-hub-device'] || '');
    return DEVICE.test(id) ? { id } : null;
  }

  /** The lock of a phone. It locks itself once left alone for a while. */
  sessionOf(device) {
    let session = this.sessions.get(device.id);
    if (!session) {
      session = { unlocked: false, touched: 0 };
      this.sessions.set(device.id, session);
    }
    if (this.now() - session.touched > IDLE_LOCK) session.unlocked = false;
    session.touched = this.now();
    if (!this.privacy.hasPin()) session.unlocked = false;
    return session;
  }

  /** What the phone page shows: the state of the PC as this phone may see it, trimmed. */
  phoneState(session) {
    const state = this.state(session.unlocked);
    const pick = (clip) => Object.fromEntries(CLIP_KEYS.filter((key) => key in clip).map((key) => [key, clip[key]]));
    return {
      version: state.version,
      revision: this.revision(session),
      scanned: state.scanned,
      language: this.language(),
      theme: state.theme,
      accent: state.accent,
      privacy: state.privacy,
      tree: state.tree,
      categories: state.categories,
      categoryLooks: state.categoryLooks,
      tagColors: state.tagColors,
      tags: state.tags,
      clips: state.clips.map(pick),
      fileOrder: this.orderSeen(state),
    };
  }

  /**
   * "Ordre perso" of the PC, with only the files this phone sees: an order with none of them goes, so
   * the path of a locked folder never reaches the phone through its key.
   */
  orderSeen(state) {
    const seen = new Set(state.clips.map((clip) => clip.id));
    const out = {};
    for (const [key, ids] of Object.entries(state.fileOrder || {})) {
      const shown = ids.filter((id) => seen.has(id));
      if (shown.length) out[key] = shown;
    }
    return out;
  }

  /** Each id is a file this phone may see now; returns the ids. */
  allowedIds(ids, session) {
    if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string')) throw new Error(this.t('clip.notFound'));
    for (const id of ids) {
      if (!this.privacy.allows(this.library.get(id), session.unlocked)) throw new Error(this.t('clip.notFound'));
    }
    return ids;
  }

  /** A folder of the library that this phone may see now. */
  allowedDir(dir, session) {
    if (!this.library.knows(dir) || (!session.unlocked && this.privacy.folderLocked(dir))) throw new Error(this.t('folders.outside'));
    return dir;
  }

  /** The changes a phone may make, each checked against what it may see. */
  async act(name, body, session, device) {
    const { actions, privacy } = this;
    const text = (value) => (typeof value === 'string' ? value : '');
    switch (name) {
      case 'update': {
        const ids = this.allowedIds(body.ids, session);
        const patch = Object.fromEntries(PATCH_KEYS.filter((key) => body.patch && key in body.patch).map((key) => [key, body.patch[key]]));
        if (typeof patch.locked === 'boolean') privacy.mayLock(patch.locked, session.unlocked);
        return actions.update(ids, patch);
      }
      case 'rename': return actions.rename(this.allowedIds([body.id], session)[0], text(body.name));
      case 'trash': return actions.trash(this.allowedIds(body.ids, session));
      case 'moveFiles': return actions.moveFiles(this.allowedIds(body.ids, session), this.allowedDir(body.dir, session));
      case 'createFolder': return actions.createFolder(this.allowedDir(body.parent, session), text(body.name));
      // The text editor of the page, as that of the window.
      case 'readText': return actions.readText(this.allowedIds([body.id], session)[0]);
      case 'saveText': return actions.saveText(this.allowedIds([body.id], session)[0], text(body.text), {
        encoding: text(body.encoding) || undefined,
        eol: text(body.eol) || undefined,
        mtime: Number.isFinite(body.mtime) ? body.mtime : null,
        force: body.force === true,
      });
      case 'createFile': return actions.createFile(this.allowedDir(body.dir, session), text(body.name));
      case 'renameFolder': return actions.renameFolder(this.allowedDir(body.dir, session), text(body.name));
      case 'setFolderPrivacy': {
        const change = body.change || {};
        privacy.setFolder(this.allowedDir(body.dir, session), {
          locked: typeof change.locked === 'boolean' ? change.locked : undefined,
        }, session.unlocked);
        return actions.changed();
      }
      case 'addCategory': return actions.addCategory(text(body.name));
      case 'renameCategory': return actions.renameCategory(text(body.from), text(body.to));
      case 'removeCategory': return actions.removeCategory(text(body.name));
      case 'addTag': return actions.addTag(text(body.name));
      case 'renameTag': return actions.renameTag(text(body.from), text(body.to));
      case 'removeTag': return actions.removeTag(text(body.name));
      case 'unlock':
        if (!privacy.hasPin()) throw new Error(this.t('privacy.noPin'));
        if (!(await privacy.check(text(body.pin)))) throw new Error(this.t('privacy.wrongPin'));
        session.unlocked = true;
        return true;
      case 'lock':
        session.unlocked = false;
        return true;
      case 'playable': {
        const [id] = this.allowedIds([body.id], session);
        return actions.playable(id, body.force === true, (share) => this.broadcast('playProgress', { id, share }, device.id));
      }
      case 'cancelPlayable': return actions.cancelPlayable(this.allowedIds([body.id], session)[0]);
      // On the PC's own screen: for a browser on this PC, or to have it ready there.
      case 'openOnPc': return actions.openOutside(this.allowedIds([body.id], session)[0], session.unlocked);
      default: throw new Error(this.t('main.denied'));
    }
  }

  json(res, status, data, headers = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      ...headers,
    });
    res.end(body);
  }

  async readBody(req, limit = BODY_LIMIT) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('Too large');
      chunks.push(chunk);
    }
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  }

  /** A Response of protocol.js (a file, with ranges for videos) written to a Node response. */
  async send(req, res, response, headers = {}) {
    res.writeHead(response.status, { ...Object.fromEntries(response.headers), ...headers });
    if (!response.body || req.method === 'HEAD') {
      await response.body?.cancel().catch(() => {});
      res.end();
      return;
    }
    const stream = Readable.fromWeb(response.body);
    // A phone that seeks drops the request: the file stops being read at once.
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  async handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Only HubStation, with this run's key, gets anything: not even the page.
    const device = this.deviceOf(req);
    if (!device) {
      this.json(res, 403, { error: this.t('main.denied') });
      return;
    }
    const url = new URL(req.url, 'http://phone');
    const parts = url.pathname.split('/').filter(Boolean);

    if (req.method === 'GET' || req.method === 'HEAD') {
      // The page, and what it loads: it holds nothing of the library.
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return this.web.sendPage(req, res, { 'Content-Security-Policy': PAGE_POLICY });
      }
      let relative;
      try {
        relative = path.normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, '').split(path.sep).join('/');
      } catch {
        return this.json(res, 404, { error: 'Not found' });
      }
      if (this.web.send(req, res, relative)) return undefined;
    }

    // The language and colours of the page.
    if (url.pathname === '/api/hello' && req.method === 'GET') {
      const { theme, accent } = this.settings.data;
      return this.json(res, 200, { value: { language: this.language(), theme, accent, paired: true } });
    }

    const session = this.sessionOf(device);

    // The files, by id only, as the page of the PC gets them.
    // `strip/<id>/<n>`: a picture of the video at a point, shown over the seek bar of the viewer.
    const fileRoute = ['media', 'thumb', 'play'].includes(parts[0]) ? parts.length === 2 : parts[0] === 'strip' && parts.length === 3;
    if ((req.method === 'GET' || req.method === 'HEAD') && fileRoute) {
      let clip;
      try {
        clip = this.library.get(parts[1]);
      } catch {
        return this.json(res, 404, { error: 'Not found' });
      }
      if (!this.privacy.allows(clip, session.unlocked)) return this.json(res, 404, { error: 'Not found' });
      const file = await fileOf(parts[0], clip, this, parts[2]).catch(() => null);
      if (!file) return this.json(res, 404, { error: 'Not found' });
      // A thumbnail's address changes with the file and with the picture chosen: it can be kept. The file
      // itself never runs as a page here (protocol.js libraryHeaders).
      const headers = ['thumb', 'strip'].includes(parts[0]) ? { 'Cache-Control': 'private, max-age=86400' } : {};
      if (parts[0] === 'media') Object.assign(headers, libraryHeaders(clip));
      // The Download button: any file, even a text or a video, comes as a file to keep.
      if (parts[0] === 'media' && url.searchParams.has('download')) {
        headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(clip.path))}`;
      }
      return this.send(req, res, await serveFile(file, req.headers.range), headers);
    }

    if (url.pathname === '/api/state' && req.method === 'GET') return sendJson(req, res, { value: this.phoneState(session) });

    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`retry: 3000\n\nevent: hello\ndata: ${JSON.stringify({ revision: this.revision(session) })}\n\n`);
      const stream = { res, device: device.id };
      this.streams.add(stream);
      res.on('close', () => this.streams.delete(stream));
      return undefined;
    }

    if (parts[0] === 'api' && parts.length === 2 && req.method === 'POST') {
      // A page of another site cannot add this header without the browser asking first, which this
      // server never answers: no other site can make the phone act here.
      if (req.headers['x-shelf'] !== '1') return this.json(res, 403, { error: this.t('main.denied') });
      // A file sent from the phone: its bytes are the body, the folder and the name are in the address.
      if (parts[1] === 'upload') {
        try {
          const dir = this.allowedDir(url.searchParams.get('dir'), session);
          const value = await this.actions.receive(req, dir, url.searchParams.get('name'));
          return this.json(res, 200, { value });
        } catch (error) {
          req.resume();
          return this.json(res, 200, { error: error.message || String(error) });
        }
      }
      try {
        const body = await this.readBody(req, parts[1] === 'saveText' ? TEXT_BODY_LIMIT : BODY_LIMIT);
        const value = await this.act(parts[1], body && typeof body === 'object' ? body : {}, session, device);
        return this.json(res, 200, { value: value === undefined ? null : value });
      } catch (error) {
        return this.json(res, 200, { error: error.message || String(error) });
      }
    }

    return this.json(res, 404, { error: 'Not found' });
  }
}

module.exports = { Remote, linksDir, DEFAULT_PORT, PATCH_KEYS };
