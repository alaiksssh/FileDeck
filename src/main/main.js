const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, nativeTheme, protocol, shell, clipboard, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Log } = require('./log');
const { Store } = require('./store');
const { Library } = require('./library');
const { addNewDrives } = require('./drives');
const { Derived, playMode } = require('./derived');
const { Folders } = require('./folders');
const { TextFiles } = require('./textFiles');
const { createHandler } = require('./protocol');
const { Compressor } = require('./compressor');
const { killAll } = require('./ffmpeg');
const { Organizer, editMoments } = require('./organizer');
const { Versions } = require('./versions');
const { Pictures } = require('./pictures');
const { Office } = require('./office');
const { MusicFiles } = require('./musicFiles');
const { setMusicDir } = require('./exporter');
const { importFiles, mainRoot } = require('./importer');
const { Welcome } = require('./welcome');
const { dataFolder } = require('./dataFolder');
const { Privacy } = require('./privacy');
const { Remote } = require('./remote');
const { windowState, placeWindow, pipBounds, PIP_MIN_WIDTH } = require('./windowState');
const { Updater, startBlocked } = require('./updater');
const i18n = require('./i18n');
const { LANGUAGES } = require('../shared/i18n.mjs');

const { t } = i18n;

// FILEDECK_DATA and FILEDECK_VIDEOS isolate a test run from the real library. Without it, the data
// folder of the old name (MediaDeck up to 1.5.1, MediaShelf up to 1.2.0) is renamed before anything opens it.
const dataMove = process.env.FILEDECK_DATA ? null : dataFolder(app.getPath('appData'));
app.setPath('userData', process.env.FILEDECK_DATA || dataMove.dir);
// The id keeps the first name on purpose: the installer finds the MediaShelf or MediaDeck install by it, removes it
// and renames its shortcuts, and Windows keeps the app's taskbar and notification settings.
app.setAppUserModelId('local.mediashelf.app');

protocol.registerSchemesAsPrivileged([
  { scheme: 'shelf', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

const TRASH_RETRIES = 12;
const TRASH_RETRY_DELAY = 500;
const ICON = path.join(__dirname, '../ui/icon.png');
const BACKUP_DAYS = 14;
// Started by HubStation for a phone page while FileDeck was closed: no window and no update, and it
// quits once no phone has asked anything for HUB_IDLE. Started on the PC meanwhile, it opens its window
// and stays like any FileDeck.
const HUB_SERVE = process.argv.includes('--hub-serve');
const HUB_IDLE = Number(process.env.FILEDECK_HUB_IDLE) || 5 * 60e3;

let win;
let log;
let settings;
let meta;
let index;
let last; // The library as the last scan left it (library.recall).
let library;
let derived;
let organizer;
let compressor;
let folders;
let texts; // The text editor (textFiles.js).
let pictures; // The picture editor's saves (pictures.js).
let office; // Word and Excel files shown and exported (office.js).
let welcome;
let privacy;
let remote; // Access from a phone (remote.js).
let updater; // Updates of FileDeck itself (updater.js).
let ready = false; // The library and the phone server are set up: the window may open.
let windowWanted = false; // FileDeck was started on the PC while a background one was setting up.
let versions;
let music;
let freeDisks = []; // For the status bar: refreshFreeSpace().
let scanned = false;
let shortcutsWindow = null;
let pipWindow = null;
let pipRatio = 16 / 9; // Of the file in the small window: its size is kept as if it were wide.
let job = null;
let maximizedBefore = false;
const converting = new Map(); // Id of a video -> the AbortController of its copy for the player.

// The bar of the window takes the colours of the background. Keep in sync with shared/themes.mjs.
// "Auto" has the bar of Grey or Light, as Windows is dark or light.
const THEME_BARS = {
  grey: ['#161618', '#9A9AA3'], oled: ['#000000', '#8A8A8F'], ocean: ['#0A1628', '#7E93B0'],
  pastel: ['#15161E', '#9CA0B5'], mono: ['#0D0D0F', '#8B8B93'], light: ['#EEF0F3', '#5C6370'],
};
const THEME_IDS = new Set(['auto', ...Object.keys(THEME_BARS)]);
const ACCENT_IDS = new Set(['cyan', 'blue', 'violet', 'pink', 'red', 'orange', 'green', 'yellow', 'white']);
const themeBar = () => {
  const theme = settings?.data.theme === 'auto' ? (nativeTheme.shouldUseDarkColors ? 'grey' : 'light') : settings?.data.theme;
  return THEME_BARS[theme] || THEME_BARS.grey;
};

/** The new colours on the bars of the open windows. */
function paintBars() {
  const [color, symbolColor] = themeBar();
  for (const window of [win, shortcutsWindow]) {
    if (!window || window.isDestroyed()) continue;
    window.setBackgroundColor(color);
    window.setTitleBarOverlay({ color, symbolColor, height: window === win ? 51 : 46 });
  }
}

const send = (channel, ...data) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...data);
};

function setTaskbarProgress(value) {
  if (win && !win.isDestroyed()) win.setProgressBar(value);
}

/** What a page gets. `unlocked` is that of the viewer: the window, or a phone with its own lock. */
function state(unlocked = privacy.unlocked) {
  // Locked files and folders are left out here, before anything reaches the page.
  const view = privacy.view(library.list(), library.tree(), unlocked, organizer.createdTags());
  // The colour of a tag would give away its name: only the tags this page may see keep theirs.
  const seen = new Set([...view.tags, ...view.clips.flatMap((clip) => clip.tags || [])]);
  const tagColors = Object.fromEntries(Object.entries(organizer.tagColors()).filter(([tag]) => seen.has(tag)));
  return {
    version: app.getVersion(),
    scanned,
    // While a scan runs: the folder walked, then the files read out of all those found.
    scan: library.progress && { ...library.progress },
    // `play` says whether the player reads a video as it is, or needs a copy first (derived.js).
    clips: view.clips.map((clip) => (clip.kind === 'video' && !clip.busy && !clip.broken ? { ...clip, play: playMode(clip) } : clip)),
    folders: settings.data.folders.map((dir) => ({ path: dir, online: fs.existsSync(dir) })),
    tree: view.tree,
    foldersLocked: Boolean(settings.data.foldersLocked),
    fileOrder: fileOrder(),
    privacy: view.privacy,
    theme: settings.data.theme || 'grey',
    accent: settings.data.accent || 'cyan',
    categories: organizer.categories(),
    categoryLooks: organizer.categoryLooks(),
    tagColors,
    tags: view.tags,
    welcome: welcome.needed,
    disks: freeDisks,
    remote: remote?.view() ?? null,
    pageForge: Boolean(pageForgeExe()),
    update: updater?.status() || null, // A newer version, being downloaded or waiting to be installed.
    updateNotes: updater?.status() ? updater.notes : null,
  };
}

/** The orders of "Ordre perso", with the ids of files renamed or moved since (library.get follows them). */
function fileOrder() {
  const out = {};
  let changed = false;
  for (const [key, ids] of Object.entries(settings.data.fileOrder || {})) {
    // A file not found keeps its place: its drive may be unplugged, or the scan not there yet.
    out[key] = ids.map((id) => currentId(id) || id);
    if (out[key].some((id, i) => id !== ids[i])) changed = true;
  }
  // The new ids are kept: the trail of renames and moves (library.moved) lasts only while FileDeck runs.
  if (changed) {
    settings.data.fileOrder = out;
    settings.save();
  }
  return out;
}

/** The id a file has now, or null once it is gone. */
function currentId(id) {
  try {
    return library.get(id).id;
  } catch {
    return null;
  }
}

function publish() {
  send('changed', state());
  remote?.changed();
}

const trusted = (event) => event.senderFrame?.url.startsWith('shelf://app/');

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trusted(event)) return { error: t('main.denied') };
    try {
      return { value: await fn(...args) };
    } catch (error) {
      return { error: error.message || String(error) };
    }
  });
}

/** A file that was just opened may still be being read, and Windows then refuses to bin it. */
async function trashWhenFree(file) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await shell.trashItem(file); // Recycle Bin, never a permanent delete.
      return;
    } catch (error) {
      if (attempt === TRASH_RETRIES || !fs.existsSync(file)) throw error;
      await new Promise((resolve) => setTimeout(resolve, TRASH_RETRY_DELAY));
    }
  }
}

async function pickFolder(title) {
  const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
}

/** One long task at a time (copy of dropped files, compression). `label` names it in the status bar. */
async function runJob(task, label = '') {
  if (job) throw new Error(t('main.busy'));
  job = new AbortController();
  send('job', { label });
  const { signal } = job;
  const onProgress = (value, phase) => {
    send('progress', value, phase);
    setTaskbarProgress(value);
  };
  try {
    return await task({ signal, onProgress });
  } catch (error) {
    if (signal.aborted) return { canceled: true };
    throw error;
  } finally {
    job = null;
    send('job', null);
    refreshFreeSpace().catch((error) => console.error('Cannot read the free space:', error.message));
    setTaskbarProgress(-1);
  }
}

/** Free and total space of the disks that hold the library. A disconnected drive is left out. */
async function diskSpace() {
  const roots = [...new Set(settings.data.folders.map((dir) => path.parse(path.resolve(dir)).root.toUpperCase()))];
  const disks = [];
  for (const root of roots) {
    try {
      const { bavail, blocks, bsize } = await fs.promises.statfs(root);
      disks.push({ root, free: bavail * bsize, total: blocks * bsize });
    } catch {
      // Disconnected drive.
    }
  }
  return disks;
}

/**
 * The free space shown in the status bar, read again every minute and after each job. Rounded to a
 * tenth of a GB, so that a file being written does not send the whole state again every minute.
 */
async function refreshFreeSpace() {
  const disks = (await diskSpace()).map(({ root, free, total }) => ({
    root, free: Math.round(free / 1e8) * 1e8, low: free < Math.max(10e9, total * 0.05),
  }));
  if (JSON.stringify(disks) === JSON.stringify(freeDisks)) return;
  freeDisks = disks;
  publish();
}

/** One video after the other. Each one is done or kept as it was; a failure does not stop the others. */
function compress(ids) {
  return runJob(async ({ signal, onProgress }) => {
    const done = [];
    const skipped = [];
    for (const [i, id] of ids.entries()) {
      if (signal.aborted) break;
      let clip;
      try {
        clip = library.get(id);
      } catch {
        continue; // Deleted meanwhile.
      }
      const name = meta.data[clip.key]?.title || clip.name;
      const step = (value, phase) => onProgress((i + value) / ids.length, phase);
      step(0);
      try {
        const result = await compressor.compress(clip, { signal, onProgress: step });
        if (result.skipped) skipped.push({ name, reason: result.skipped });
        else done.push({ name, ...result });
      } catch (error) {
        if (signal.aborted) break;
        skipped.push({ name, reason: error.message });
      }
    }
    return { done, skipped, canceled: signal.aborted };
  }, t('status.compress'));
}

/**
 * A copy of a video that the player can read. Made once, while the viewer waits with its own bar;
 * it does not hold the job of the status bar, so it never blocks a compression.
 */
async function playable(id, force = false, onProgress = (share) => send('playProgress', id, share)) {
  const clip = library.get(id);
  if (clip.kind !== 'video' || clip.broken || !clip.key) throw new Error(t('viewer.cannotPlay'));
  converting.get(id)?.abort();
  const controller = new AbortController();
  converting.set(id, controller);
  try {
    await derived.playable(clip, {
      force,
      signal: controller.signal,
      onProgress,
    });
    return true;
  } finally {
    if (converting.get(id) === controller) converting.delete(id);
  }
}

/** To the Recycle Bin, never a permanent delete. Returns the names of the files that stayed. */
async function trashFiles(ids) {
  const failed = [];
  for (const id of ids) {
    const clip = library.get(id);
    try {
      if (clip.busy) throw new Error('Still being written');
      converting.get(clip.id)?.abort();
      await trashWhenFree(clip.path);
      library.forget(clip.id); // `id` may be the one it had before a move.
    } catch {
      failed.push(clip.name);
    }
  }
  library.schedule(500);
  return failed;
}

/** Files dragged onto a folder of the left column, or onto the page of a folder. */
/**
 * A file opened in its own Windows program, as a double-click in the Explorer: from the window, or from
 * a phone or a browser through HubStation (on this PC's screen). `unlocked` is that of whoever asks.
 */
async function openOutside(id, unlocked = privacy.unlocked) {
  const clip = library.get(id);
  if (!privacy.allows(clip, unlocked)) throw new Error(t('clip.notFound'));
  const error = await shell.openPath(clip.path);
  if (error) throw new Error(t('files.cannotOpen', { error }));
}

/**
 * PageForge, the PDF editor of the series, when it is installed (its one-click installer puts it in
 * %LOCALAPPDATA%\Programs\pageforge). `FILEDECK_PAGEFORGE` points checks to a program of their own.
 */
function pageForgeExe() {
  const exe = process.env.FILEDECK_PAGEFORGE
    || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'pageforge', 'PageForge.exe');
  return fs.existsSync(exe) ? exe : null;
}

/** A PDF of the library opened in PageForge; a second start of PageForge hands it to the one running. */
async function openInPageForge(id, unlocked = privacy.unlocked) {
  const clip = library.get(id);
  if (!privacy.allows(clip, unlocked)) throw new Error(t('clip.notFound'));
  if (!/^pdf$/i.test(clip.ext || '')) throw new Error(t('docs.notPdf'));
  const exe = pageForgeExe();
  if (!exe) throw new Error(t('docs.noPageForge'));
  // Checks write the start they would make instead of making it.
  if (process.env.FILEDECK_LAUNCH_LOG) {
    fs.appendFileSync(process.env.FILEDECK_LAUNCH_LOG, `${JSON.stringify({ exe, args: [clip.path] })}\n`);
    return;
  }
  const { spawn } = require('node:child_process');
  await new Promise((resolve, reject) => {
    // PageForge is an Electron app too: a variable meant for this run would start it as Node.
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(exe, [clip.path], { detached: true, stdio: 'ignore', env });
    child.once('error', (error) => reject(new Error(t('files.cannotOpen', { error: error.code || error.message }))));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** What a double-click does to a file on this PC: a PDF goes to PageForge when it is installed. */
function openOnPc(id, unlocked = privacy.unlocked) {
  const clip = library.get(id);
  if (/^pdf$/i.test(clip.ext || '') && pageForgeExe()) return openInPageForge(id, unlocked);
  return openOutside(id, unlocked);
}

async function moveFiles(ids, dir) {
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw new Error(t('clip.notFound'));
  return folders.moveFiles(ids, dir);
}

function registerIpc() {
  handle('state', state);
  handle('rescan', () => library.scan());
  handle('update', (ids, patch) => {
    if (typeof patch?.locked === 'boolean') privacy.mayLock(patch.locked);
    library.update(ids, patch);
  });
  // The PIN, and locked folders. Each change is sent to the page at once.
  const privately = (fn) => async (...args) => {
    const value = await fn(...args);
    publish();
    return value;
  };
  handle('setPin', privately((next, current) => privacy.setPin(next, current)));
  handle('removePin', privately((current) => privacy.removePin(current)));
  handle('unlock', privately((pin) => privacy.unlock(pin)));
  handle('lock', privately(() => {
    privacy.lock();
    remote.lockAll();
    // A locked file may be playing in the small window.
    pipWindow?.close();
  }));
  handle('setFolderPrivacy', privately((dir, change) => {
    if (!library.knows(dir)) throw new Error(t('main.denied'));
    privacy.setFolder(dir, change || {});
  }));
  handle('rename', (id, name) => library.rename(id, name));
  handle('reveal', (id) => shell.showItemInFolder(library.get(id).path));
  handle('openFile', (id) => openOutside(id));
  handle('openInPageForge', (id) => openInPageForge(id));
  // A folder of the library, or the main one when `dir` is null.
  handle('revealFolder', async (dir = null) => {
    const target = dir === null ? mainRoot(library.list(), settings.data) : dir;
    if (!target || !library.knows(target)) throw new Error(t('import.noFolder'));
    const problem = await shell.openPath(target);
    if (problem) throw new Error(problem);
  });
  // Files dropped from the Explorer: copied into `dir` with the details of where they fell.
  const importInto = (paths, dir, patch) => {
    if (!Array.isArray(paths) || !paths.every((file) => typeof file === 'string' && path.isAbsolute(file))) {
      throw new Error(t('import.noMedia'));
    }
    return runJob(({ signal, onProgress }) => importFiles(paths, {
      library, settings, dir: typeof dir === 'string' ? dir : null, patch, signal, onProgress,
    }), t('status.import'));
  };
  handle('importFiles', importInto);
  // The "Envoyer" button of a folder: the same copy, from files chosen in a window of Windows.
  handle('pickImport', async (dir) => {
    const result = await dialog.showOpenDialog(win, { title: t('text.sendTitle'), properties: ['openFile', 'multiSelections'] });
    if (result.canceled || !result.filePaths.length) return null;
    return importInto(result.filePaths, dir);
  });
  // The text editor: a file of the library read, written again, or made empty.
  const shown = (id) => {
    const clip = library.get(id);
    if (!privacy.allows(clip, privacy.unlocked)) throw new Error(t('clip.notFound'));
    return clip;
  };
  handle('readText', (id) => texts.read(shown(id)));
  handle('saveText', (id, text, options) => texts.save(shown(id), text, options || {}));
  handle('savePicture', (id, bytes, options) => pictures.save(shown(id), bytes, options || {}));
  handle('readOffice', (id) => office.read(shown(id)));
  handle('exportOffice', (id, options) => office.export(shown(id), options || {}));
  handle('createFile', (dir, name) => texts.create(dir, name));
  handle('copyPath', (id) => clipboard.writeText(library.get(id).path));
  handle('cancelJob', () => job?.abort());
  handle('downloadUpdate', () => updater?.download() || false);
  handle('installUpdate', (want = true) => {
    if (want && job) throw new Error(t('main.busy'));
    return updater?.install(want) || false;
  });

  handle('trash', trashFiles);

  handle('moveFiles', moveFiles);
  handle('createFolder', (parent, name) => folders.create(parent, name));
  handle('renameFolder', (dir, name) => folders.rename(dir, name));
  handle('moveFolder', (dir, parent) => folders.move(dir, parent));
  handle('trashFolder', (dir) => folders.trash(dir));

  handle('addCategory', (name) => organizer.addCategory(name));
  handle('renameCategory', (from, to) => organizer.renameCategory(from, to));
  handle('removeCategory', (name) => organizer.removeCategory(name));
  handle('setCategoryLook', (name, change) => organizer.setCategoryLook(name, change));
  handle('orderCategories', (names) => organizer.orderCategories(names));
  handle('setTagColor', (tag, color) => organizer.setTagColor(tag, color));
  handle('addTag', (name) => organizer.addTag(name));
  handle('renameTag', (from, to) => organizer.renameTag(from, to));
  handle('removeTag', (name) => organizer.removeTag(name));

  handle('playable', (id, force) => playable(id, force));
  handle('cancelPlayable', (id) => converting.get(id)?.abort());

  handle('setTheme', (id) => {
    if (!THEME_IDS.has(id)) throw new Error(t('main.unknownTheme'));
    settings.data.theme = id;
    settings.save();
    paintBars();
    publish();
  });
  handle('setAccent', (id) => {
    if (!ACCENT_IDS.has(id)) throw new Error(t('main.unknownTheme'));
    settings.data.accent = id;
    settings.save();
    publish();
  });
  handle('setLanguage', (id) => {
    if (!LANGUAGES.some((language) => language.id === id)) throw new Error(t('main.unknownLanguage'));
    settings.data.language = id;
    settings.save();
    i18n.setLanguage(id);
    // Every text of a page is built in its language, so the pages open again.
    for (const [window, page] of [[win, 'index.html'], [shortcutsWindow, 'shortcuts.html']]) {
      if (window && !window.isDestroyed()) window.loadURL(pageUrl(page));
    }
  });
  handle('showShortcuts', () => openShortcuts());
  handle('fullScreen', fullScreen);
  handle('openPip', openPip);
  handle('pipBack', ({ id, time }) => {
    send('fromPip', { id, time });
    if (win.isMinimized()) win.restore();
    win.focus();
    pipWindow?.close();
  });
  handle('pipClose', () => pipWindow?.close());
  handle('storage', async () => ({ disks: await diskSpace() }));
  handle('compress', compress);

  // The editor: the sound of each track, a light copy when the file cannot be played, hand-placed
  // marks, music, and the two ways to save a montage.
  handle('analysis', (id) => derived.analysis(library.get(id)));
  handle('proxy', async (id) => {
    await derived.proxy(library.get(id));
  });
  handle('moments', (id, change) => editMoments(library, meta, id, change || {}));
  handle('addMusic', addMusic);
  handle('overwrite', (id, request) => runJob((job) => versions.overwrite(library.get(id), request, job),
    t('status.overwrite', { name: library.get(id).name })));
  handle('saveCopy', (id, request) => runJob((job) => versions.saveCopy(library.get(id), request, job),
    t('status.saveCopy', { name: library.get(id).name })));

  // The list changes at once. Reading a big folder takes a while: its files come in when it is done.
  const rescanFolders = () => {
    settings.save();
    publish();
    library.start().catch((error) => console.error('Scan failed:', error));
  };

  handle('addFolder', async () => {
    const dir = await pickFolder(t('settings.addFolderTitle'));
    if (!dir) return 'canceled';
    if (settings.data.folders.some((folder) => path.resolve(folder).toLowerCase() === path.resolve(dir).toLowerCase())) {
      return 'known';
    }
    settings.data.folders.push(dir);
    rescanFolders();
    return 'added';
  });

  // Only a root: its files stay on the disk, the library no longer shows them.
  handle('removeFolder', async (dir) => {
    settings.data.folders = settings.data.folders.filter((folder) => folder !== dir);
    rescanFolders();
  });

  // The added folders are shown in the order the user gives them (dragged, or up and down in their
  // menu). Once the order is locked, nothing changes it by mistake.
  handle('orderFolders', (order) => {
    if (settings.data.foldersLocked) throw new Error(t('folders.orderLocked'));
    const known = settings.data.folders;
    const first = (Array.isArray(order) ? order : []).filter((dir, i, all) => known.includes(dir) && all.indexOf(dir) === i);
    settings.data.folders = [...first, ...known.filter((dir) => !first.includes(dir))];
    settings.save();
    library.emit('change');
  });
  // "Ordre perso": the order of the files of a page (a folder, or a view such as Favoris), by file id,
  // as the user dragged them. Files not listed follow, newest first. The padlock of the folders
  // locks it too.
  handle('orderFiles', (key, ids) => {
    if (settings.data.foldersLocked) throw new Error(t('folders.orderLocked'));
    if (typeof key !== 'string' || !key || key.length > 4096 || !Array.isArray(ids)) throw new Error(t('main.denied'));
    const order = { ...(settings.data.fileOrder || {}) };
    const known = ids.filter((id) => typeof id === 'string').map(currentId).filter(Boolean);
    // Files the page did not show (the list of a folder leaves out its subfolders' files, a search
    // hides some) keep their places, after those placed now.
    const given = new Set(known);
    const kept = (order[key] || []).filter((id) => !given.has(id));
    order[key] = [...given, ...kept];
    settings.data.fileOrder = order;
    settings.save();
    publish();
  });
  handle('lockFolderOrder', (on) => {
    settings.data.foldersLocked = Boolean(on);
    settings.save();
    library.emit('change');
  });

  handle('welcomeDone', () => {
    welcome.done(t('welcome.fileText'));
    send('changed', state());
  });

  // Native drag and drop, to drop files into another program or the Explorer.
  ipcMain.on('drag', (event, ids) => {
    if (!trusted(event)) return;
    try {
      const clips = ids.map((id) => library.get(id));
      const { name } = derived.thumbOf(clips[0], library.thumbOf(clips[0]));
      let icon = nativeImage.createFromPath(path.join(derived.dir, name));
      if (icon.isEmpty()) icon = nativeImage.createFromPath(ICON);
      event.sender.startDrag({ file: clips[0].path, files: clips.map((c) => c.path), icon: icon.resize({ width: 128 }) });
    } catch (error) {
      console.error('Drag failed:', error.message);
    }
  });
}

/** Audio files for the music lane of the editor, copied into the app data. */
async function addMusic() {
  const { MUSIC_EXTENSIONS } = await import('../shared/music.mjs');
  const result = await dialog.showOpenDialog(win, {
    title: t('music.pick'),
    defaultPath: app.getPath('music'),
    filters: [{ name: t('music.files'), extensions: MUSIC_EXTENSIONS }],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled) return [];
  const added = [];
  for (const file of result.filePaths.slice(0, 8)) added.push(await music.add(file));
  return added;
}

/** The pages build their texts once, in the language and theme given in their address. */
function pageUrl(page) {
  const theme = encodeURIComponent(settings.data.theme || 'grey');
  const accent = encodeURIComponent(settings.data.accent || 'cyan');
  return `shelf://app/ui/${page}?lang=${i18n.language()}&theme=${theme}&accent=${accent}`;
}

/** Shortcuts in a window of their own, which can stay open next to the app. */
function openShortcuts() {
  if (shortcutsWindow && !shortcutsWindow.isDestroyed()) {
    if (shortcutsWindow.isMinimized()) shortcutsWindow.restore();
    shortcutsWindow.focus();
    return;
  }
  const [color, symbolColor] = themeBar();
  shortcutsWindow = new BrowserWindow({
    title: t('shortcuts.window'),
    width: 560,
    height: 760,
    minWidth: 420,
    minHeight: 360,
    backgroundColor: color,
    icon: ICON,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color, symbolColor, height: 46 },
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  shortcutsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  shortcutsWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  shortcutsWindow.on('closed', () => { shortcutsWindow = null; });
  shortcutsWindow.loadURL(pageUrl('shortcuts.html'));
}

/**
 * A file in a small window over every other program, so that it plays on while the user does
 * something else. Only one: a second file replaces the first. Its place and width are kept.
 */
function openPip({ id, kind, src, title, time, paused, width, height }) {
  // The page plays what it is given: only the app's own addresses of a file.
  if (!/^\/(media|play)\/[\w-]+(\?[\w.-]*)?$/.test(String(src))) throw new Error(t('main.denied'));
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9;
  const home = screen.getDisplayMatching(win.getBounds()).workArea;
  const areas = screen.getAllDisplays().map((display) => display.workArea);
  const bounds = pipBounds(settings.data.pip, areas, home, ratio);
  pipRatio = ratio;
  if (!pipWindow || pipWindow.isDestroyed()) {
    pipWindow = new BrowserWindow({
      ...bounds,
      title: String(title || 'FileDeck'),
      frame: false,
      resizable: true,
      maximizable: false,
      fullscreenable: false,
      minWidth: PIP_MIN_WIDTH,
      minHeight: 124,
      alwaysOnTop: true,
      backgroundColor: '#000000',
      icon: ICON,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    // Above full-screen programs too, as players' small windows are. Not the "floating" level: on
    // Windows, Electron places such windows just behind the taskbar, which now and then takes their
    // place over the others away (seen in the checks: about one opening in two).
    pipWindow.setAlwaysOnTop(true, 'screen-saver');
    pipWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    pipWindow.webContents.on('will-navigate', (event) => event.preventDefault());
    pipWindow.webContents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
      if (level === 'error') log.write('PAGE', message, `(pip ${String(sourceId).split('/').pop()}:${lineNumber})`);
    });
    pipWindow.on('close', () => {
      const { x, y, width } = pipWindow.getBounds();
      settings.data.pip = { x, y, width: Math.round(pipRatio < 1 ? width / pipRatio : width) };
      settings.save();
    });
    pipWindow.on('closed', () => { pipWindow = null; });
  } else {
    pipWindow.setBounds(bounds);
    pipWindow.setTitle(String(title || 'FileDeck'));
  }
  pipWindow.setAspectRatio(ratio);
  const query = new URLSearchParams({
    id: String(id), kind: kind === 'image' ? 'image' : 'video', src: String(src), title: String(title || ''),
    time: String(Number(time) || 0), paused: paused ? '1' : '',
  });
  pipWindow.loadURL(`${pageUrl('pip.html')}&${query}`);
  pipWindow.showInactive();
}

/** The window covers the screen only while the viewer shows a file. Only files go full screen. */
function fullScreen(on) {
  // Kept before the window covers the screen, where it is no longer maximized.
  if (on && !win.isFullScreen()) maximizedBefore = win.isMaximized();
  if (Boolean(on) !== win.isFullScreen()) win.setFullScreen(Boolean(on));
  return win.isFullScreen();
}

function createWindow() {
  const [barColor, barSymbols] = themeBar();
  const primary = screen.getPrimaryDisplay();
  const areas = [primary, ...screen.getAllDisplays().filter((display) => display.id !== primary.id)].map((display) => display.workArea);
  const kept = settings.data.window;
  const place = placeWindow(kept, areas, { width: 980, height: 640 });
  win = new BrowserWindow({
    title: 'FileDeck',
    width: 1440,
    height: 900,
    ...place,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: barColor,
    icon: ICON,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: barColor, symbolColor: barSymbols, height: 51 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  // Uncaught errors of the page arrive here as console errors.
  win.webContents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
    if (level === 'error') log.write('PAGE', message, `(${String(sourceId).split('/').pop()}:${lineNumber})`);
  });
  win.on('unresponsive', () => log.write('WARN', 'The window stopped responding.'));
  win.on('responsive', () => log.write('INFO', 'The window responds again.'));
  win.once('ready-to-show', () => {
    if (place && kept.maximized) win.maximize();
    win.show();
  });
  // Kept on close, before the window is gone; the settings are written when the app quits.
  win.on('close', () => {
    settings.data.window = windowState(win, { maximizedBefore });
    settings.save();
  });
  win.on('closed', () => {
    shortcutsWindow?.close();
    pipWindow?.close();
  });
  win.loadURL(pageUrl('index.html'));
}

/** The window, and what only runs with it: updates. HubStation shows the tool as in the background no more. */
function openWindow() {
  if (win && !win.isDestroyed()) return;
  createWindow();
  if (!updater.started) {
    updater.started = true;
    updater.start();
  }
  remote.writeLink();
}

/** A FileDeck without a window quits once the phones left it. */
function quitWhenIdle() {
  const timer = setInterval(() => {
    if (win && !win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (remote.idleFor() < HUB_IDLE) return;
    log.write('INFO', `No phone for ${Math.round(HUB_IDLE / 1000)} s: the background FileDeck quits`);
    clearInterval(timer);
    app.quit();
  }, Math.min(30e3, HUB_IDLE / 4));
}

// While the installer of an update runs, this would be the old version, locking the files it
// replaces before being closed by it: the app does not open at all, unless the installer opens it.
if (!app.requestSingleInstanceLock() || startBlocked({ packaged: app.isPackaged, argv: process.argv })) {
  app.quit();
} else {
  // Only the first instance writes, so that two processes never share the file.
  log = new Log(path.join(app.getPath('userData'), 'logs'));
  log.captureConsole();
  log.captureCrashes();
  // A start that follows no "Quit" line means the previous run ended badly.
  log.write('INFO', `Start: FileDeck ${app.getVersion()}, Electron ${process.versions.electron}, Windows ${os.release()}`);
  if (dataMove?.moved) log.write('INFO', `Old data folder moved to ${dataMove.dir}`);
  if (dataMove?.error) log.write('WARN', `Old data folder not moved, used where it is: ${dataMove.error.message}`);
  app.on('render-process-gone', (_, contents, { reason, exitCode }) => {
    log.write('FATAL', `Page gone (${reason}, code ${exitCode}): ${contents.getURL().split('?')[0]}`);
  });
  app.on('child-process-gone', (_, { type, reason, exitCode, name }) => {
    if (reason !== 'clean-exit') log.write('ERROR', `${name || type} process gone (${reason}, code ${exitCode})`);
  });

  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) {
      // Started in the background for a phone, and now on the PC: it becomes the usual FileDeck.
      if (ready) openWindow();
      else windowWanted = true;
      return;
    }
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const data = app.getPath('userData');
    fs.mkdirSync(data, { recursive: true });

    // Settings and file details are the user's own work, so they keep two weeks of daily copies.
    // The index can be read again from the files.
    settings = new Store(path.join(data, 'settings.json'), {}, { backups: BACKUP_DAYS });
    i18n.setLanguage(settings.data.language); // English unless another language was chosen.
    if (!Array.isArray(settings.data.folders)) settings.data.folders = [process.env.FILEDECK_VIDEOS || app.getPath('videos')];
    // Up to 1.4, phones paired with FileDeck itself; since 1.5 they pair with HubStation (remote.js).
    if (settings.data.remote) {
      delete settings.data.remote;
      settings.save();
    }
    welcome = new Welcome(data);
    // Files that come from now on are new until opened; those already there are not.
    if (!Number.isFinite(settings.data.newSince)) settings.data.newSince = Date.now();
    settings.save();
    meta = new Store(path.join(data, 'media.json'), {}, { backups: BACKUP_DAYS });
    index = new Store(path.join(data, 'index.json'));
    last = new Store(path.join(data, 'library.json')); // The library of the last scan, shown until the next one ends.

    library = new Library({ settings, meta, index, trashItem: trashWhenFree, last });
    library.recall();
    derived = new Derived(path.join(data, 'derived'), {
      // Windows reads the rotation of photos, which ffmpeg leaves aside.
      imageThumb: async (file, out, width) => {
        const image = await nativeImage.createThumbnailFromPath(file, { width, height: width });
        if (image.isEmpty()) throw new Error('No thumbnail');
        await fs.promises.writeFile(out, image.toJPEG(85));
      },
    });
    compressor = new Compressor({ library, trashItem: trashWhenFree });
    organizer = new Organizer({ library, settings });
    privacy = new Privacy({ settings, meta, t });
    // Hidden things of 1.5.1 and before become locked (privacy.js).
    const migrated = privacy.migrate();
    if (migrated) log.write('INFO', `${migrated} hidden files and folders are now locked`);
    versions = new Versions({ library, trashItem: trashWhenFree });
    pictures = new Pictures({ library, trashItem: trashWhenFree });
    office = new Office({ library, language: () => i18n.language() });
    music = new MusicFiles(path.join(data, 'music'));
    setMusicDir(music.dir);
    // Music no montage uses any more goes after a day.
    music.prune(new Set(Object.values(meta.data).flatMap((saved) => (Array.isArray(saved?.edit?.music) ? saved.edit.music : [])
      .map((item) => item?.file)))).catch((error) => console.error('Cannot prune music files:', error.message));
    // Every move is written down, so that a file can be found again whatever happens. A hidden or
    // locked folder that is renamed or moved stays so (privacy.moved returns nothing).
    const journal = path.join(data, 'moves.log');
    folders = new Folders({
      library,
      settings,
      trashItem: trashWhenFree,
      journal: (from, to) => privacy.moved(from, to) || fs.promises.appendFile(journal,`${new Date().toISOString()}\t${from}\t${to}\n`)
        .catch((error) => console.error('Cannot write the moves log:', error.message)),
    });
    texts = new TextFiles({ library, folders });
    derived.prune();
    // At most every 5 s: a scan changes the library many times in a row.
    let spaceRead = 0;
    const freeSpace = () => {
      if (Date.now() - spaceRead < 5e3) return;
      spaceRead = Date.now();
      refreshFreeSpace().catch((error) => console.error('Cannot read the free space:', error.message));
    };
    freeSpace();
    setInterval(freeSpace, 60e3).unref();
    library.on('change', freeSpace);
    library.on('change', () => {
      scanned = true;
      publish();
    });
    library.on('progress', () => publish());

    protocol.handle('shelf', createHandler({ library, derived, privacy, music }));
    // A phone does what the window does, through the same functions; remote.js checks what it may.
    remote = new Remote({
      settings,
      version: app.getVersion(),
      library,
      derived,
      privacy,
      state,
      language: () => i18n.language(),
      t,
      background: () => !win || win.isDestroyed(),
      onChange: () => send('changed', state()),
      actions: {
        update: (ids, patch) => library.update(ids, patch),
        rename: (id, name) => library.rename(id, name),
        trash: trashFiles,
        moveFiles,
        createFolder: (parent, name) => folders.create(parent, name),
        readText: (id) => texts.read(library.get(id)),
        saveText: (id, text, options) => texts.save(library.get(id), text, options),
        createFile: (dir, name) => texts.create(dir, name),
        receive: (stream, dir, name) => texts.receive(stream, dir, name),
        renameFolder: (dir, name) => folders.rename(dir, name),
        addCategory: (name) => organizer.addCategory(name),
        renameCategory: (from, to) => organizer.renameCategory(from, to),
        removeCategory: (name) => organizer.removeCategory(name),
        addTag: (name) => organizer.addTag(name),
        renameTag: (from, to) => organizer.renameTag(from, to),
        removeTag: (name) => organizer.removeTag(name),
        changed: publish,
        playable,
        cancelPlayable: (id) => converting.get(id)?.abort(),
        openOutside: openOnPc,
      },
    });
    registerIpc();
    // Windows switched between light and dark: the bars of "Auto" follow (the pages follow by themselves).
    nativeTheme.on('updated', () => {
      if (settings.data.theme === 'auto') paintBars();
    });
    updater = new Updater({
      app,
      onChange: () => publish(),
      // Its own channel: the whole state would be sent at every percent.
      onProgress: (share) => send('updateProgress', share),
      busy: () => Boolean(job),
    });
    ready = true;
    if (HUB_SERVE && !windowWanted) {
      log.write('INFO', 'Started by HubStation for a phone: no window');
      quitWhenIdle();
    } else {
      openWindow();
    }
    remote.start().then(publish, (error) => console.error('Phone access failed:', error.message));
    // Every disk of the PC is in the library (1.8.0), added once, the first time it is seen; one
    // plugged in later joins within a minute. Checks keep to their own folders (FILEDECK_DRIVES=on
    // lets one try it).
    const drivesOn = process.env.FILEDECK_DRIVES === 'on' || (!process.env.FILEDECK_DATA && process.env.FILEDECK_DRIVES !== 'off');
    const newDrives = async () => {
      if (!drivesOn) return false;
      const added = await addNewDrives(settings).catch((error) => {
        console.error('Cannot list the disks:', error.message);
        return [];
      });
      if (added.length) log.write('INFO', `Disks added to the library: ${added.join(' ')}`);
      return added.length > 0;
    };
    newDrives().finally(() => library.start().catch((error) => console.error('Initial scan failed:', error)));
    setInterval(async () => {
      if (!(await newDrives())) return;
      publish();
      library.start().catch((error) => console.error('Scan failed:', error));
    }, 60e3);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    library?.stop();
    remote?.stop();
    killAll();
    for (const store of [settings, meta, index, last]) store?.flush();
    log.write('INFO', 'Quit');
  });
}
