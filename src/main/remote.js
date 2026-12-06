// Access from a phone: a small web server that the user turns on in the settings. A phone opens
// http://<address of the PC>:<port> in its browser, types once the pairing code shown on the PC,
// and keeps a token in a cookie. Everything else needs that token.
//
// Only requests from a private network are answered: the home network, or Tailscale (100.64.0.0/10)
// to reach the PC from outside. A port opened on the box would expose the library to anyone, so a
// public address gets nothing, not even the pairing page.
//
// Each phone has its own lock: typing the PIN on the PC does not open what is locked on the phone,
// nor the other way round. Locking on the PC locks the phones too, and a phone left alone locks
// itself after a while (phones get lost).
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { randomBytes, randomInt, createHash, timingSafeEqual } = require('node:crypto');
const { serveFile, fileOf } = require('./protocol');

const DEFAULT_PORT = 47811;
// The old name of the app, kept so that phones paired before the rename stay paired.
const COOKIE = 'mediashelf';
const COOKIE_DAYS = 400; // The longest a browser keeps a cookie.
const CODE_TRIES = 5; // Wrong pairing codes before the code changes.
const IDLE_LOCK = 15 * 60e3;
const SEEN_EVERY = 60e3; // How often the last visit of a phone is written down.
const BODY_LIMIT = 64 * 1024;
const MAX_DEVICES = 20;
const PING_EVERY = 25e3; // Keeps the stream of changes open through phones and proxies.

// What the phone page may load: its own files, the shared modules and the icons. Paths are relative
// to src/.
const STATIC_DIRS = ['ui/remote/', 'shared/'];
const STATIC_FILES = ['ui/js/icons.js', 'ui/icon.png'];
const PAGE_POLICY = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; "
  + "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

// What a phone may change of a file. The rest of a patch (the montage, the chosen picture) is the
// editor's, on the PC.
const PATCH_KEYS = ['favorite', 'seen', 'title', 'category', 'addTag', 'addTags', 'removeTag', 'removeTags', 'hidden', 'locked'];
// What the phone page receives of each file.
const CLIP_KEYS = ['id', 'key', 'kind', 'name', 'ext', 'dir', 'root', 'size', 'date', 'mtime', 'duration', 'width', 'height',
  'codec', 'busy', 'broken', 'play', 'favorite', 'title', 'category', 'tags', 'isNew', 'thumb', 'hidden', 'inHidden', 'locked', 'inLocked'];

const hashOf = (token) => createHash('sha256').update(token).digest();
const sameText = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Whether `ip` (as Node gives it) belongs to a private network: home, link, loopback or Tailscale. */
function isPrivate(ip) {
  const text = String(ip || '').toLowerCase();
  const v4 = text.replace(/^::ffff:/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return text === '::1' || /^f[cd][0-9a-f]{2}:/.test(text) || /^fe[89ab][0-9a-f]:/.test(text);
}

/** The kind of phone, from its browser's description, to name it in the settings. */
function deviceKind(agent = '') {
  if (/iPhone/i.test(agent)) return 'iphone';
  if (/iPad/i.test(agent)) return 'ipad';
  if (/Android/i.test(agent)) return 'android';
  return 'other';
}

/** The addresses a phone can use to reach this PC, home network first, then Tailscale. */
function addresses(port, interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' && item.family !== 4) continue;
      if (item.internal || !isPrivate(item.address) || item.address.startsWith('169.254.')) continue;
      const tailscale = /^100\./.test(item.address);
      found.push({ name, url: `http://${item.address}:${port}`, tailscale });
    }
  }
  return found.sort((a, b) => Number(a.tailscale) - Number(b.tailscale));
}

class Remote {
  /**
   * `state(unlocked)` gives what the page of the PC gets, as a viewer with that lock would see it.
   * `actions` holds what the PC does too: update, rename, trash, moveFiles, the folders, categories
   * and tags, playable. `onChange` tells the PC that the settings of this access changed.
   */
  constructor({ settings, library, derived, privacy, state, actions, language, t, onChange = () => {}, listen = null, now = Date.now }) {
    Object.assign(this, { settings, library, derived, privacy, state, actions, language, t, onChange, now });
    this.listen = listen || ((server, port) => new Promise((resolve, reject) => {
      server.once('error', reject);
      // MEDIADECK_REMOTE_HOST keeps a check run on this PC only: no port opened to the network.
      server.listen(port, process.env.MEDIADECK_REMOTE_HOST || '0.0.0.0', () => {
        server.off('error', reject);
        resolve();
      });
    }));
    this.server = null;
    this.error = '';
    this.sessions = new Map(); // Device id -> { unlocked, touched }.
    this.streams = new Set(); // { res, device } of the open streams of changes.
    this.tries = 0;
    this.code = '';
    this.newCode();
    this.changeTimer = null;
    this.ping = null;
  }

  get data() {
    const { data } = this.settings;
    data.remote ||= {};
    data.remote.devices ||= [];
    if (!Number.isInteger(data.remote.port)) data.remote.port = DEFAULT_PORT;
    return data.remote;
  }

  /** What the settings of the PC show. The tokens never leave this file. */
  view() {
    const { on, port, devices } = this.data;
    return {
      on: Boolean(on),
      running: Boolean(this.server),
      port,
      error: this.error,
      code: this.code,
      addresses: this.server ? addresses(port) : [],
      devices: devices.map(({ id, kind, added, seen }) => ({ id, kind, added, seen })),
    };
  }

  /** A new pairing code: after each pairing, after too many wrong ones, or when the user asks. */
  newCode() {
    this.code = String(randomInt(0, 1e6)).padStart(6, '0');
    this.tries = 0;
  }

  /** Starts the server if the settings say so. A taken port is shown in the settings. */
  async start() {
    if (this.server || !this.data.on) return;
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        console.error('Remote request failed:', error.message);
        if (!res.headersSent) this.json(res, 500, { error: error.message });
        else res.destroy();
      });
    });
    // Phones keep connections open; they must not hold the app when it quits.
    server.keepAliveTimeout = 10e3;
    try {
      await this.listen(server, this.data.port);
      this.server = server;
      this.error = '';
      this.ping = setInterval(() => this.broadcast('ping'), PING_EVERY);
      this.ping.unref?.();
    } catch (error) {
      this.error = error.code === 'EADDRINUSE' ? this.t('remote.portTaken', { port: this.data.port }) : error.message;
      server.close();
    }
  }

  async stop() {
    clearInterval(this.ping);
    this.ping = null;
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

  /** On or off, from the settings of the PC. */
  async setOn(on) {
    this.data.on = Boolean(on);
    this.settings.save();
    if (on) {
      this.newCode();
      await this.start();
    } else {
      await this.stop();
      this.sessions.clear();
      this.error = '';
    }
    this.onChange();
  }

  /** A phone that may no longer come in: its token stops working at once. */
  forget(id) {
    this.data.devices = this.data.devices.filter((device) => device.id !== id);
    this.sessions.delete(id);
    for (const stream of [...this.streams]) {
      if (stream.device !== id) continue;
      stream.res.end();
      this.streams.delete(stream);
    }
    this.settings.save();
    this.onChange();
  }

  /** The PC was locked: every phone is locked too. */
  lockAll() {
    for (const session of this.sessions.values()) session.unlocked = false;
    this.changed();
  }

  /** The library or the settings changed: the phones read the state again, once for many changes. */
  changed() {
    if (this.changeTimer || !this.streams.size) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.broadcast('changed');
    }, 250);
    this.changeTimer.unref?.();
  }

  broadcast(event, data = {}, device = null) {
    for (const stream of this.streams) {
      if (device && stream.device !== device) continue;
      stream.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  /** The phone behind a request, from its cookie, or null. */
  deviceOf(req) {
    const cookie = String(req.headers.cookie || '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE}=`));
    if (!cookie) return null;
    const token = cookie.slice(COOKIE.length + 1);
    if (!/^[\w-]{20,100}$/.test(token)) return null;
    const hash = hashOf(token);
    return this.data.devices.find((device) => {
      const kept = Buffer.from(device.hash || '', 'hex');
      return kept.length === hash.length && timingSafeEqual(kept, hash);
    }) || null;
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
    if (this.now() - (device.seen || 0) > SEEN_EVERY) {
      device.seen = this.now();
      this.settings.save();
    }
    return session;
  }

  /** Pairs a phone with the code shown on the PC. Returns its token. */
  pair(code, agent) {
    if (!/^\d{6}$/.test(String(code)) || !sameText(code, this.code)) {
      this.tries += 1;
      if (this.tries >= CODE_TRIES) {
        this.newCode();
        this.onChange();
      }
      throw new Error(this.t('remote.wrongCode'));
    }
    const token = randomBytes(32).toString('base64url');
    const device = {
      id: randomBytes(8).toString('hex'),
      kind: deviceKind(agent),
      hash: hashOf(token).toString('hex'),
      added: this.now(),
      seen: this.now(),
    };
    // The oldest phones go first when there are too many.
    this.data.devices = [...this.data.devices, device].slice(-MAX_DEVICES);
    this.newCode();
    this.settings.save();
    this.onChange();
    return token;
  }

  /** What the phone page shows: the state of the PC as this phone may see it, trimmed. */
  phoneState(session) {
    const state = this.state(session.unlocked);
    const pick = (clip) => Object.fromEntries(CLIP_KEYS.filter((key) => key in clip).map((key) => [key, clip[key]]));
    return {
      version: state.version,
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
    };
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
      case 'renameFolder': return actions.renameFolder(this.allowedDir(body.dir, session), text(body.name));
      case 'setFolderPrivacy': {
        const change = body.change || {};
        privacy.setFolder(this.allowedDir(body.dir, session), {
          hidden: typeof change.hidden === 'boolean' ? change.hidden : undefined,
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
      // The phone leaves: its token stops working.
      case 'unpair':
        this.forget(device.id);
        return true;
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

  async readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > BODY_LIMIT) throw new Error('Too large');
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
    if (!isPrivate(req.socket.remoteAddress)) {
      req.socket.destroy();
      return;
    }
    const url = new URL(req.url, 'http://phone');
    const parts = url.pathname.split('/').filter(Boolean);
    const source = path.join(__dirname, '..');

    if (req.method === 'GET' || req.method === 'HEAD') {
      // The page, and what it loads: open to all of the private network, it holds nothing of the library.
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return this.send(req, res, await serveFile(path.join(source, 'ui/remote/index.html')), {
          'Content-Security-Policy': PAGE_POLICY, 'Cache-Control': 'no-cache',
        });
      }
      let relative;
      try {
        relative = path.normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, '').split(path.sep).join('/');
      } catch {
        return this.json(res, 404, { error: 'Not found' });
      }
      if (!relative.includes('..') && (STATIC_FILES.includes(relative) || STATIC_DIRS.some((dir) => relative.startsWith(dir)))) {
        try {
          return await this.send(req, res, await serveFile(path.join(source, relative)), { 'Cache-Control': 'no-cache' });
        } catch {
          return this.json(res, 404, { error: 'Not found' });
        }
      }
    }

    // The language and colours of the page, and whether this phone is paired: nothing of the library.
    if (url.pathname === '/api/hello' && req.method === 'GET') {
      const { theme, accent } = this.settings.data;
      return this.json(res, 200, { value: { language: this.language(), theme, accent, paired: Boolean(this.deviceOf(req)) } });
    }

    if (url.pathname === '/api/pair' && req.method === 'POST') {
      if (req.headers['x-shelf'] !== '1') return this.json(res, 403, { error: this.t('main.denied') });
      try {
        const { code } = await this.readBody(req);
        const token = this.pair(code, req.headers['user-agent']);
        return this.json(res, 200, { value: true }, {
          'Set-Cookie': `${COOKIE}=${token}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; SameSite=Strict`,
        });
      } catch (error) {
        return this.json(res, 200, { error: error.message });
      }
    }

    const device = this.deviceOf(req);
    if (!device) return this.json(res, 401, { error: this.t('remote.notPaired') });
    const session = this.sessionOf(device);

    // The files, by id only, as the page of the PC gets them.
    if ((req.method === 'GET' || req.method === 'HEAD') && ['media', 'thumb', 'play'].includes(parts[0]) && parts.length === 2) {
      let clip;
      try {
        clip = this.library.get(parts[1]);
      } catch {
        return this.json(res, 404, { error: 'Not found' });
      }
      if (!this.privacy.allows(clip, session.unlocked)) return this.json(res, 404, { error: 'Not found' });
      const file = await fileOf(parts[0], clip, this).catch(() => null);
      if (!file) return this.json(res, 404, { error: 'Not found' });
      // A thumbnail's address changes with the file and with the picture chosen: it can be kept.
      const headers = parts[0] === 'thumb' ? { 'Cache-Control': 'private, max-age=86400' } : {};
      return this.send(req, res, await serveFile(file, req.headers.range), headers);
    }

    if (url.pathname === '/api/state' && req.method === 'GET') return this.json(res, 200, { value: this.phoneState(session) });

    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const stream = { res, device: device.id };
      this.streams.add(stream);
      res.on('close', () => this.streams.delete(stream));
      return undefined;
    }

    if (parts[0] === 'api' && parts.length === 2 && req.method === 'POST') {
      // A page of another site cannot add this header without the browser asking first, which this
      // server never answers: no other site can make the phone act here.
      if (req.headers['x-shelf'] !== '1') return this.json(res, 403, { error: this.t('main.denied') });
      try {
        const body = await this.readBody(req);
        const value = await this.act(parts[1], body && typeof body === 'object' ? body : {}, session, device);
        return this.json(res, 200, { value: value === undefined ? null : value });
      } catch (error) {
        return this.json(res, 200, { error: error.message || String(error) });
      }
    }

    return this.json(res, 404, { error: 'Not found' });
  }
}

module.exports = { Remote, isPrivate, deviceKind, addresses, DEFAULT_PORT, PATCH_KEYS };
