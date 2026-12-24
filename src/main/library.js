// Index of the files on disk under the folders the user chose, and of the folders that hold them: since
// 1.6.0 every file, not only videos and pictures. Videos are read by ffprobe (length, codecs); other files
// are only weighed. User details are keyed by a content fingerprint, so favourites, categories and tags
// survive renames and moves.
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { probe, limiter } = require('./ffmpeg');
const { guessDate, validName } = require('./naming');
const { cleanTitle, cleanCategory, cleanTag } = require('./organizer');
const { t } = require('./i18n');

// Where marks and the chosen picture land in the file a montage becomes (shared with the page).
const momentsModule = import('../shared/moments.mjs');

const VIDEOS = new Set(['.mp4', '.mkv', '.mov', '.webm', '.m4v', '.avi', '.flv', '.ts', '.m2ts', '.mts', '.wmv',
  '.mpg', '.mpeg', '.3gp', '.ogv']);
const IMAGES = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif']);
const EXTENSIONS = new Set([...VIDEOS, ...IMAGES]);
// Files Windows and Office write for themselves next to the user's: never shown.
const SYSTEM_FILES = new Set(['desktop.ini', 'thumbs.db', 'ehthumbs.db', '.ds_store']);
const systemFile = (name) => SYSTEM_FILES.has(name.toLowerCase()) || name.startsWith('~$');
// The library as the last scan left it is kept up to this many files (Library.remember).
const REMEMBERED = 20000;
// Entries of the index that belong to no file any more go to the archive past this many.
const STALE_ENTRIES = 5000;
// Files missing from the index in one scan before the archive is read: a disk added back, not a new file.
const WORTH_ARCHIVE = 500;
const SETTLE_MS = 4000;
const SAMPLE_BYTES = 65536;
// How often a long scan shows what it has read (showSoFar), in ms.
const PROGRESS_MS = 3000;
const PROBE_VERSION = 1; // Raise when probe() learns something, so that known files are read again.
const MOVES_KEPT = 5000;
// Folders that hold the files of programs, never media to sort.
const SKIPPED = new Set(['$recycle.bin', 'system volume information', 'node_modules', 'appdata']);
// Whole disks are in the library since 1.8.0: what Windows and the programs keep at the top of a disk
// is not the user's. Folders of these names deeper down (a "Windows" folder of screenshots) are shown.
const SKIPPED_AT_TOP = new Set(['windows', 'windows.old', 'program files', 'program files (x86)', 'programdata', 'recovery',
  'perflogs', 'msocache', 'config.msi', 'intel', 'amd', 'nvidia', 'drivers', 'onedrivetemp', 'swsetup', 'xboxgames']);

/** Whether the folder `name` inside `dir` stays out of the library. */
function skippedDir(dir, name) {
  const lower = name.toLowerCase();
  if (name.startsWith('.') || SKIPPED.has(lower)) return true;
  // At the top of a disk ("C:\"): the folders of Windows, and its hidden ones ($WinREAgent, $SysReset).
  return /^[a-z]:[\\/]?$/i.test(dir) && (SKIPPED_AT_TOP.has(lower) || name.startsWith('$'));
}

/** Whether a change seen by a watcher of `root` is in a folder the library leaves out: no scan for it. */
function skippedChange(root, relative) {
  if (!relative) return false;
  const parts = String(relative).split(/[\\/]/);
  let dir = root;
  for (const name of parts.slice(0, -1)) {
    if (skippedDir(dir, name)) return true;
    dir = path.join(dir, name);
  }
  return false;
}

/** 'video', 'image', or 'file' for anything else, which opens with its Windows program. */
const kindOf = (file) => {
  const extension = path.extname(file).toLowerCase();
  if (IMAGES.has(extension)) return 'image';
  if (VIDEOS.has(extension)) return 'video';
  return 'file';
};
const idOf = (file) => createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 20);
const lower = (dir) => path.resolve(dir).toLowerCase();
/** Whether `file` is `dir` or lies somewhere inside it. */
const inside = (file, dir) => lower(file) === lower(dir) || lower(file).startsWith(`${lower(dir).replace(/\\$/, '')}${path.sep}`);

async function fingerprint(file, size) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const hash = createHash('sha1').update(String(size));
    const buffer = Buffer.alloc(SAMPLE_BYTES);
    for (const position of [0, Math.floor(size / 2), Math.max(0, size - SAMPLE_BYTES)]) {
      const { bytesRead } = await handle.read(buffer, 0, SAMPLE_BYTES, position);
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex').slice(0, 20);
  } finally {
    await handle.close();
  }
}

/** The files under `root`, and every folder met; those starting with a dot and files of Windows left out. */
async function walk(root) {
  const files = [];
  const dirs = [];
  const visit = async (dir) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // Protected or disconnected folder.
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skippedDir(dir, entry.name)) continue;
        dirs.push(full);
        await visit(full);
      } else if (entry.isFile() && !entry.name.startsWith('.') && !systemFile(entry.name)) files.push(full);
    }
  };
  await visit(root);
  return { files, dirs };
}

/** A name that no file in `dir` has yet: "film (2).mp4" next to "film.mp4". */
function freeName(dir, name, extension) {
  for (let n = 1; n < 1000; n += 1) {
    const file = path.join(dir, `${name}${n > 1 ? ` (${n})` : ''}${extension}`);
    if (!fs.existsSync(file)) return file;
  }
  throw new Error(t('files.tooMany'));
}

class Library extends EventEmitter {
  /** `trashItem` sends a file to the Recycle Bin: the original of a move to another disk. */
  constructor({ settings, meta, index, trashItem = null, last = null }) {
    super();
    Object.assign(this, { settings, meta, index, trashItem, last });
    this.clips = new Map();
    this.dirs = new Map(); // Root -> the folders under it.
    // Old id -> new id. What the page asked for just before a move, such as a thumbnail, still
    // finds the file.
    this.moved = new Map();
    this.watchers = [];
    this.scanning = null;
    this.dirty = false;
    this.timer = null;
    this.progress = null; // { root, done, total } while a scan runs: the status bar shows it.
    this.shownAt = 0;
  }

  /**
   * Shows the library of the last scan while the first one of this run goes: a disk asleep takes several
   * seconds to answer, and the page (a phone's above all) stayed empty meanwhile. The scan corrects it.
   */
  recall() {
    const kept = this.last?.data;
    if (this.clips.size || !Array.isArray(kept?.clips)) return;
    const roots = new Set(this.settings.data.folders);
    this.clips = new Map(kept.clips.filter((clip) => roots.has(clip.root)).map((clip) => [clip.id, clip]));
    this.dirs = new Map(Object.entries(kept.dirs || {}).filter(([root]) => roots.has(root)));
  }

  /** Keeps what a scan found for the next start; written only when it changed. */
  remember() {
    if (!this.last) return;
    const clips = [...this.clips.values()].filter((clip) => !clip.busy);
    const data = clips.length > REMEMBERED ? {} : { clips, dirs: Object.fromEntries(this.dirs) };
    if (JSON.stringify(data) === JSON.stringify(this.last.data)) return;
    this.last.data = data;
    this.last.save();
  }

  start() {
    this.stop();
    for (const root of this.settings.data.folders) {
      try {
        // A whole disk changes all the time where Windows and the programs write (AppData, Windows):
        // those changes start no scan.
        const watcher = fs.watch(root, { recursive: true }, (event, name) => !skippedChange(root, name) && this.schedule(1000));
        watcher.on('error', (error) => console.error(`Watcher ${root}:`, error.message));
        this.watchers.push(watcher);
      } catch (error) {
        console.error(`Cannot watch ${root}:`, error.message);
      }
    }
    return this.scan();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    for (const watcher of this.watchers.splice(0)) watcher.close();
  }

  schedule(delay) {
    // Not a debounce: a file being copied changes continuously, which would postpone the scan forever.
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scan().catch((error) => console.error('Scan failed:', error));
    }, delay);
  }

  scan() {
    if (this.scanning) {
      this.dirty = true;
      return this.scanning;
    }
    this.scanning = (async () => {
      do {
        this.dirty = false;
        await this.scanOnce();
      } while (this.dirty);
    })().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  /** The root of the library that holds `file`, the deepest when roots are nested. */
  rootOf(file) {
    return [...this.settings.data.folders].sort((a, b) => b.length - a.length).find((root) => inside(file, root)) || null;
  }

  /**
   * Shows what a long scan has read so far: a whole disk of games can hold tens of thousands of files,
   * read for half an hour, and the page would stay empty until the end. Files read are shown, those not
   * read yet keep their place from the scan before, and files gone are left out. At most every few
   * seconds: each change sends the whole library to the page.
   */
  showSoFar(next, found) {
    if (Date.now() - this.shownAt < PROGRESS_MS) return;
    this.shownAt = Date.now();
    const merged = new Map([...this.clips].filter(([id]) => found.has(id)));
    for (const [id, clip] of next) merged.set(id, clip);
    this.clips = merged;
    this.emit('change');
  }

  async scanOnce() {
    const found = new Map();
    const dirs = new Map();
    // Deepest root first: a nested root holds its own files.
    const roots = [...this.settings.data.folders].sort((a, b) => b.length - a.length);
    this.shownAt = Date.now();
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      // Only the status bar changes while the folders are walked: "progress" says so to main.js.
      this.progress = { root, done: 0, total: 0 };
      this.emit('progress');
      const walked = await walk(root);
      dirs.set(root, walked.dirs.filter((dir) => this.rootOf(dir) === root));
      for (const file of walked.files) {
        if (!found.has(idOf(file))) found.set(idOf(file), { file, root });
      }
    }
    // The folders are known long before their files are read: the tree shows them at once.
    this.dirs = dirs;

    await this.fromArchive(found).catch((error) => console.error('Cannot read the archive of the index:', error.message));
    const next = new Map();
    const limit = limiter(6);
    this.progress = { root: null, done: 0, total: found.size };
    this.emit('progress');
    // Files already known and unchanged are counted at once; only the others make a scan long.
    const counted = () => {
      this.progress.done += 1;
      this.showSoFar(next, found);
    };
    await Promise.all([...found].map(([id, { file, root }]) => limit(async () => {
      try {
        await this.readOne(next, id, file, root);
      } finally {
        counted();
      }
    })));

    this.clips = next;
    this.dirs = dirs;
    this.progress = null;
    this.remember();
    if ([...next.values()].some((clip) => clip.busy)) this.schedule(SETTLE_MS);
    this.emit('change');
    // Last, once the files are shown: the archive takes a second or two to write.
    if (roots.every((root) => dirs.has(root))) await this.compactIndex(found).catch((error) => console.error('Cannot archive the index:', error.message));
  }

  get archiveFile() {
    return this.index.file && path.join(path.dirname(this.index.file), 'index-archive.json');
  }

  async readArchive() {
    try {
      return JSON.parse(await fs.promises.readFile(this.archiveFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {};
    }
  }

  /**
   * The index is read whole at each start and written whole at each new file. Disks taken out of the
   * library left hundreds of thousands of entries in it (90 MB): those go to an archive, read only when a
   * disk comes back. Called when every folder of the library answered, so a disk unplugged loses nothing.
   */
  async compactIndex(found) {
    if (!this.archiveFile) return;
    const { data } = this.index;
    const stale = Object.keys(data).filter((id) => !found.has(id));
    if (stale.length < STALE_ENTRIES || stale.length < found.size) return;
    const archive = await this.readArchive();
    for (const id of stale) archive[id] = data[id];
    // Written whole before anything leaves the index.
    await fs.promises.writeFile(`${this.archiveFile}.tmp`, JSON.stringify(archive));
    await fs.promises.rename(`${this.archiveFile}.tmp`, this.archiveFile);
    for (const id of stale) delete data[id];
    this.index.save();
  }

  /** Many files unknown at once: a disk came back, and the archive may know them already. */
  async fromArchive(found) {
    const missing = [...found.keys()].filter((id) => !this.index.data[id]);
    if (missing.length < WORTH_ARCHIVE || !this.archiveFile || !fs.existsSync(this.archiveFile)) return;
    const archive = await this.readArchive();
    let taken = 0;
    for (const id of missing) {
      if (!archive[id]) continue;
      this.index.data[id] = archive[id];
      taken += 1;
    }
    if (taken) this.index.save();
  }

  /** One file of a scan, into `next`. */
  async readOne(next, id, file, root) {
    try {
      const stat = await fs.promises.stat(file);
      const kind = kindOf(file);
      const base = {
        id,
        kind,
        path: file,
        root,
        dir: path.dirname(file),
        mtime: stat.mtimeMs,
        name: path.parse(file).name,
        ext: path.extname(file).slice(1).toLowerCase(),
        size: stat.size,
        date: guessDate(file, stat.mtimeMs),
      };
      const stamp = `${stat.size}:${stat.mtimeMs}`;
      let info = this.index.data[id];
      if (info?.stamp !== stamp || info.version !== PROBE_VERSION) {
        // A file copied in is empty for an instant. But an empty file left alone stays empty: taken for
        // one being written, it brought a new scan of the whole library every few seconds, for ever.
        const settled = Math.abs(Date.now() - stat.mtimeMs) >= SETTLE_MS;
        // An empty document is a file just made (a new text file): it is ready at once.
        if (info?.stamp !== stamp && !settled && (stat.size || kind !== 'file')) {
          next.set(id, { ...base, busy: true, duration: 0, audio: [] }); // Still being written.
          return;
        }
        // Empty files all have the same content: each gets a key of its own, from its place.
        const key = stat.size ? await fingerprint(file, stat.size) : `empty-${id}`;
        if (kind === 'file') {
          // Nothing to read in it: ffprobe would take time over documents and archives for nothing.
          info = { stamp, version: PROBE_VERSION, key, duration: 0, audio: [] };
          this.index.data[id] = info;
          this.index.save();
          const { stamp: _, version, ...known } = info;
          next.set(id, { ...base, ...known, stamp });
          return;
        }
        try {
          const probed = await probe(file);
          // A picture has no length, even a GIF that moves: it shows as a picture.
          info = { stamp, version: PROBE_VERSION, key, ...probed, ...(kind === 'image' ? { duration: 0, audio: [] } : {}) };
          this.index.data[id] = info;
          this.index.save();
        } catch {
          // Not cached, so it is probed again on the next scan.
          info = { key, broken: true, duration: 0, audio: [] };
        }
      }
      const { stamp: _, version, ...known } = info;
      next.set(id, { ...base, ...known, stamp });
    } catch {
      // Moved, deleted or locked during the scan; a later event brings it back.
    }
  }

  /** The id a file of the library has, or will have once a scan finds it. */
  idOf(file) {
    return idOf(file);
  }

  /**
   * A file FileDeck wrote again (the text editor): it keeps its favourite, tags, category and lock,
   * which are kept by content, and the scan does not read it again. The details stay under the old
   * content too: another copy of the file may still have it.
   */
  async rewritten(id) {
    const clip = this.get(id);
    const stat = await fs.promises.stat(clip.path);
    const key = stat.size ? await fingerprint(clip.path, stat.size) : `empty-${id}`;
    if (clip.key && key !== clip.key && this.meta.data[clip.key]) {
      this.meta.data[key] = { ...this.meta.data[key], ...this.meta.data[clip.key], seen: true };
      this.meta.save();
    }
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    this.index.data[id] = { stamp, version: PROBE_VERSION, key, duration: 0, audio: [] };
    this.index.save();
    this.clips.set(id, { ...clip, key, stamp, size: stat.size, mtime: stat.mtimeMs, busy: false });
    this.emit('change');
    return stat;
  }

  get(id) {
    let clip = this.clips.get(id);
    for (let hops = 0; !clip && this.moved.has(id) && hops < 50; hops += 1) {
      id = this.moved.get(id);
      clip = this.clips.get(id);
    }
    if (!clip) throw new Error(t('clip.notFound'));
    return clip;
  }

  list() {
    return [...this.clips.values()].map(({ stamp, ...clip }) => {
      const meta = this.meta.data[clip.key] || {};
      return {
        ...clip,
        favorite: Boolean(meta.favorite),
        title: meta.title || '',
        category: meta.category || '',
        tags: meta.tags || [],
        isNew: this.isNew(clip, meta),
        thumb: this.thumbOf(clip),
        // The editor: its marks, and the montage as it was left (saved as it changes).
        moments: meta.moments?.items || [],
        // Where the viewer stopped it, to take it up again there (0: from the beginning).
        resume: meta.resume || 0,
        rounds: null,
        detected: false,
        edit: meta.edit || null,
      };
    });
  }

  /**
   * The folders of each root, as a tree the page draws: { path, name, children }. Folders that hold no
   * media are there too, so that files can be dragged into a folder just made.
   */
  tree() {
    return this.settings.data.folders.map((root) => {
      const node = { path: root, name: path.basename(root) || root, children: [], online: fs.existsSync(root) };
      const byPath = new Map([[lower(root), node]]);
      const sorted = [...(this.dirs.get(root) || [])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      for (const dir of sorted) {
        const parent = byPath.get(lower(path.dirname(dir)));
        if (!parent) continue;
        const child = { path: dir, name: path.basename(dir), children: [] };
        parent.children.push(child);
        byPath.set(lower(dir), child);
      }
      return node;
    });
  }

  /** Whether `dir` is a root of the library or a folder inside one. */
  knows(dir) {
    return typeof dir === 'string' && path.isAbsolute(dir) && this.settings.data.folders.some((root) => inside(dir, root));
  }

  /**
   * A file is new until it is opened or marked as seen, when it came after `settings.newSince` (the
   * first start, so that a whole library is not new at once).
   */
  isNew(clip, meta) {
    const since = this.settings.data.newSince;
    return Number.isFinite(since) && clip.mtime > since && !meta.seen;
  }

  update(ids, patch) {
    this.updateKeys(ids.map((id) => this.get(id).key), patch);
  }

  /** The same change, by content key: a dropped file takes its details before a scan finds it. */
  updateKeys(keys, patch) {
    for (const key of keys) {
      if (!key) continue;
      const meta = { ...this.meta.data[key] };
      if (typeof patch.favorite === 'boolean') meta.favorite = patch.favorite;
      if (patch.seen === true) meta.seen = true;
      // Locked (privacy.js); main.js checks that a lock can be set or taken off.
      if (patch.locked === true) meta.locked = true;
      if (patch.locked === false) delete meta.locked;
      if (typeof patch.title === 'string') meta.title = cleanTitle(patch.title);
      if (typeof patch.category === 'string') meta.category = cleanCategory(patch.category);
      const added = [patch.addTag, ...(Array.isArray(patch.addTags) ? patch.addTags : [])]
        .map(cleanTag).filter(Boolean);
      if (added.length) meta.tags = [...new Set([...(meta.tags || []), ...added])];
      const removed = [patch.removeTag, ...(Array.isArray(patch.removeTags) ? patch.removeTags : [])];
      if (removed.some(Boolean)) meta.tags = (meta.tags || []).filter((tag) => !removed.includes(tag));
      if ('edit' in patch) meta.edit = patch.edit && typeof patch.edit === 'object' ? patch.edit : null;
      // A time of the video; anything else goes back to the picture chosen by the app.
      // The viewer's place in the video; anything else starts it again from the beginning.
      if ('resume' in patch) meta.resume = Number.isFinite(patch.resume) && patch.resume > 0 ? patch.resume : undefined;
      if ('thumb' in patch) meta.thumb = Number.isFinite(patch.thumb) && patch.thumb >= 0 ? patch.thumb : undefined;
      this.meta.data[key] = meta;
    }
    this.meta.save();
    this.emit('change');
  }

  /** The picture chosen for the card, as a time of the video, or null. */
  thumbOf(clip) {
    const time = clip.key && this.meta.data[clip.key]?.thumb;
    return Number.isFinite(time) ? time : null;
  }

  async rename(id, name) {
    const clip = this.get(id);
    if (clip.busy) throw new Error(t('clip.recording'));
    if (!validName(name)) throw new Error(t('files.badName'));
    const target = path.join(path.dirname(clip.path), name + path.extname(clip.path));
    if (target === clip.path) return id;
    // fs.rename overwrites silently, so check first (a change of case alone is allowed).
    if (idOf(target) !== id && fs.existsSync(target)) throw new Error(t('files.taken'));
    return this.relocate(clip, target);
  }

  /**
   * Into another folder, under a free name. On the same disk it is a rename. To another disk the file
   * is copied under a hidden name, checked, then the original goes to the Recycle Bin. With `quiet`,
   * the caller says when the list changed, once for many files.
   */
  async move(id, dir, { quiet = false } = {}) {
    const clip = this.get(id);
    if (clip.busy) throw new Error(t('clip.recording'));
    if (lower(path.dirname(clip.path)) === lower(dir)) return id;
    const extension = path.extname(clip.path);
    const target = freeName(dir, path.parse(clip.path).name, extension);
    try {
      return await this.relocate(clip, target, { quiet });
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
    }
    const part = path.join(dir, `.${path.basename(target)}.part`);
    try {
      await fs.promises.copyFile(clip.path, part, fs.constants.COPYFILE_EXCL);
      const source = await fs.promises.stat(clip.path);
      const copy = await fs.promises.stat(part);
      if (copy.size !== source.size || await fingerprint(part, copy.size) !== clip.key) throw new Error(t('import.short'));
      await fs.promises.utimes(part, source.atime, source.mtime);
      await fs.promises.rename(part, target);
    } catch (error) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      throw error;
    }
    if (this.trashItem) await this.trashItem(clip.path);
    else await fs.promises.unlink(clip.path);
    return this.follow(clip, target, { quiet });
  }

  /** The index follows the file, so that it is not read again. */
  async relocate(clip, target, { quiet = false } = {}) {
    await fs.promises.rename(clip.path, target);
    return this.follow(clip, target, { quiet });
  }

  follow(clip, target, { quiet = false } = {}) {
    const { id } = clip;
    const newId = idOf(target);
    if (this.index.data[id]) {
      this.index.data[newId] = { ...this.index.data[id] };
      if (newId !== id) delete this.index.data[id];
      // A copy to another disk has a new time: the stamp is read again at the next scan.
      try {
        const { size, mtimeMs } = fs.statSync(target);
        this.index.data[newId].stamp = `${size}:${mtimeMs}`;
      } catch {
        // Gone already; the scan forgets it.
      }
      this.index.save();
    }
    this.clips.delete(id);
    this.clips.set(newId, { ...clip, id: newId, path: target, dir: path.dirname(target), name: path.parse(target).name, root: this.rootOf(target) || clip.root });
    if (newId !== id) {
      this.moved.delete(newId); // A file is at that path again.
      this.moved.set(id, newId);
      if (this.moved.size > MOVES_KEPT) this.moved.delete(this.moved.keys().next().value);
    }
    if (!quiet) this.emit('change');
    this.schedule(500);
    return newId;
  }

  setMoments(key, moments) {
    this.meta.data[key] = { ...this.meta.data[key], moments };
    this.meta.save();
    this.emit('change');
  }

  /** The marks of a file, placed where they land in the file that a montage of it becomes. */
  async momentsAfter(key, pieces) {
    const { carryMoments } = await momentsModule;
    const moments = this.meta.data[key]?.moments;
    return moments && { ...moments, items: carryMoments(moments.items || [], pieces) };
  }

  /** Where the chosen picture is in the file that a montage of this file becomes. */
  async thumbAfter(key, pieces) {
    const { carryTime } = await momentsModule;
    return carryTime(this.meta.data[key]?.thumb, pieces);
  }

  /** A file that FileDeck just put in place: it is known at once, without waiting for it to settle. */
  async adopt(file, info, key) {
    const { size, mtimeMs } = await fs.promises.stat(file);
    const id = idOf(file);
    this.index.data[id] = { ...info, stamp: `${size}:${mtimeMs}`, version: PROBE_VERSION, key };
    this.index.save();
    await this.scan();
    return id;
  }

  forget(id) {
    this.clips.delete(id);
    this.emit('change');
  }
}

module.exports = { Library, fingerprint, walk, skippedDir, skippedChange, freeName, idOf, inside, kindOf, systemFile, EXTENSIONS, VIDEOS, IMAGES };
