// The page of FileDeck through HubStation: the library as in the app on the PC, for a phone and for a
// browser on a PC: folders, categories, tags, the files by day with their details, a viewer, the info
// panel, and sorting one file or a choice of them. Only the editor stays on the PC. HubStation serves it
// under /t/filedeck/ once the device is paired there, so every address here is relative. The state comes
// from the PC (api/state) and is read again each time the PC says something changed (api/events).
//
// A wide screen gets the layout of the app (phone.css); a mouse gets its clicks (kit.js `desk`): a click
// selects, a double-click opens, a right click shows the menu, a video plays under the pointer. A finger
// taps to open and holds to choose several files.
import {
  t, h, icon, button, toast, setLanguage, applyTheme, whenUnpaired, pushLayer, closeLast, openSheet, openMenu,
  row, duration, baseName, samePath, desk, bytes, words, shown, api, act, askText, confirmAction,
} from './kit.js';
import { searcher } from '../../shared/search.mjs';
import { categoryLook, tagColor } from '../../shared/looks.mjs';
import { fileType, editable } from '../../shared/fileTypes.mjs';
import { openTextEditor } from '../../shared/textEditor.mjs';
import { createOrganizer } from './organize.js';
import { Viewer } from './viewer.js';

const BATCH = 90; // Cards added at a time while scrolling down.
const LONG_PRESS = 450;
const PREVIEW_DELAY = 350; // Before a video plays under the pointer: passing over cards starts nothing.
const CARD_TAGS = 2; // Tags written on a card; the others are counted.

// Sorts as on the PC (library.js SORTS).
const byName = (a, b) => (a.title || a.name).localeCompare(b.title || b.name, undefined, { numeric: true, sensitivity: 'base' });
const SORTS = {
  newest: ['sort.newest', (a, b) => b.date - a.date],
  oldest: ['sort.oldest', (a, b) => a.date - b.date],
  name: ['sort.name', byName],
  folder: ['sort.folder', (a, b) => a.dir.localeCompare(b.dir, undefined, { numeric: true, sensitivity: 'base' }) || byName(a, b)],
  largest: ['sort.largest', (a, b) => b.size - a.size],
  longest: ['sort.longest', (a, b) => (b.duration || 0) - (a.duration || 0)],
  shortest: ['sort.shortest', (a, b) => (a.duration || 0) - (b.duration || 0)],
  favorites: ['sort.favorites', (a, b) => b.favorite - a.favorite || b.date - a.date],
  // The order dragged on the PC (listed() applies it); files not placed yet follow, newest first.
  manual: ['sort.manual', (a, b) => b.date - a.date],
};
const KINDS = {
  all: ['kind.any', 'stack'],
  video: ['kind.video', 'film'],
  image: ['kind.image', 'image'],
  file: ['kind.file', 'file'],
};
const CARD_SIZES = [150, 190, 230, 280, 340];

// The keys keep the old name of the app, so a phone keeps its choices made before the renames.
const remember = (name, fallback) => {
  try {
    return localStorage.getItem(`mediashelf.${name}`) ?? fallback;
  } catch {
    return fallback;
  }
};
const store = (name, value) => {
  try {
    localStorage.setItem(`mediashelf.${name}`, value);
  } catch {
    // Private browsing: the choice lasts this visit only.
  }
};
const choice = (name, options, fallback) => (Object.hasOwn(options, remember(name, fallback)) ? remember(name, fallback) : fallback);
const openFolders = () => {
  try {
    return new Set(JSON.parse(remember('openFolders', '[]')));
  } catch {
    return new Set();
  }
};

const listeners = new Set();
const wideScreen = matchMedia('(min-width: 900px)');

const app = {
  raw: null,
  view: { type: 'all' },
  kind: choice('kind', KINDS, 'all'),
  sort: choice('sort', SORTS, 'newest'),
  layout: remember('layout', 'grid') === 'list' ? 'list' : 'grid',
  size: Math.min(CARD_SIZES.length - 1, Math.max(0, Number(remember('cardSize', 2)) || 0)),
  info: remember('info', 'on') !== 'off',
  open: openFolders(),
  query: '',
  touchSelecting: false,
  selected: new Set(),
  anchor: null,
  language: null,

  clip(id) {
    return this.byId?.get(id) || null;
  },

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /** Files are being chosen: by a long press on a phone, or by clicks with a mouse. */
  get selecting() {
    return this.touchSelecting || (desk && this.selected.size > 0);
  },

  /** The stream said where the PC is: the page reads the state again only if it missed a change. */
  catchUp() {
    if (app.raw && app.revision && app.raw.revision !== app.revision) app.refresh();
  },

  async refresh() {
    try {
      // The first state was asked with the page (boot), without waiting for its language.
      const asked = early;
      early = null;
      const response = (asked && await asked) || await fetch('api/state', { cache: 'no-store' });
      // HubStation no longer knows this device: its page pairs it again.
      if (response.status === 401) {
        location.assign('/');
        return;
      }
      // FileDeck stopped on the PC: HubStation answers in its place.
      if (!response.ok) {
        offline(true);
        return;
      }
      const { value } = await response.json();
      receive(value);
    } catch {
      offline(true);
    }
  },

  /** The viewer closed: the file it showed last is in sight, and chosen with a mouse, as in the app. */
  closedViewer(id) {
    const el = ui.content.querySelector(`[data-id="${CSS.escape(id || '')}"]`);
    el?.scrollIntoView({ block: 'nearest' });
    if (desk && el) {
      select([id]);
      el.focus({ preventScroll: true });
    }
  },
};

let organizer;
let viewer;
let events = null;
let early = null; // The answer to come of the first state asked.
const ui = {};

function offline(on) {
  document.body.classList.toggle('offline', on);
}

/** The state of the PC arrived: the page follows it. */
function receive(raw) {
  offline(false);
  // The PC changed its language: the page is built again in it.
  if (app.language && raw.language !== app.language) {
    location.reload();
    return;
  }
  app.raw = raw;
  app.byId = new Map(raw.clips.map((clip) => [clip.id, clip]));
  app.counts = folderCounts(raw.clips, raw.tree);
  // The first time, the roots of the tree are open, as in the app; then as the user left them.
  if (!app.rootsOpened) {
    app.rootsOpened = true;
    if (remember('openFolders', null) === null) for (const root of raw.tree) app.open.add(lower(root.path));
  }
  applyTheme(raw.theme, raw.accent);
  for (const id of [...app.selected]) if (!app.byId.has(id)) app.selected.delete(id);
  // Every file chosen left (moved, binned, locked): the choice ends with them.
  if (app.touchSelecting && !app.selected.size) endSelection();
  if (!viewExists(app.view)) app.view = { type: 'all' };
  render();
  viewer.update();
  for (const fn of listeners) fn();
}

const lower = (dir) => String(dir).toLowerCase().replace(/[\\/]+$/, '');
const inside = (file, dir) => {
  const a = lower(file);
  const b = lower(dir);
  return a === b || a.startsWith(`${b}\\`) || a.startsWith(`${b}/`);
};

/** How many files each folder holds, those of its folders included, as the column of the app counts. */
function folderCounts(clips, tree) {
  const counts = new Map();
  const walk = (node) => {
    counts.set(lower(node.path), 0);
    node.children.forEach(walk);
  };
  tree.forEach(walk);
  for (const clip of clips) {
    let dir = lower(clip.dir);
    for (;;) {
      if (counts.has(dir)) counts.set(dir, counts.get(dir) + 1);
      const up = dir.replace(/[\\/][^\\/]*$/, '');
      if (up === dir || !up) break;
      dir = up;
    }
  }
  return counts;
}

function findNode(nodes, dir) {
  for (const node of nodes) {
    if (samePath(node.path, dir)) return node;
    const inner = findNode(node.children, dir);
    if (inner) return inner;
  }
  return null;
}

/** The folders from a root down to `dir`, for the path shown above a folder. */
function trail(dir) {
  const walk = (nodes, path) => {
    for (const node of nodes) {
      const next = [...path, node];
      if (samePath(node.path, dir)) return next;
      const found = walk(node.children, next);
      if (found) return found;
    }
    return null;
  };
  return walk(app.raw.tree, []) || [];
}

function viewExists(view) {
  const { raw } = app;
  if (view.type === 'folder') return Boolean(findNode(raw.tree, view.path));
  if (view.type === 'category') return raw.categories.includes(view.name);
  if (view.type === 'tag') return raw.tags.includes(view.name) || raw.clips.some((clip) => clip.tags.includes(view.name));
  if (view.type === 'locked') return Boolean(raw.privacy?.unlocked);
  return true;
}

/**
 * The list of a folder is a file explorer, as in the app (1.7.0): its folders as lines, then its own
 * files. A search or a kind of file looks through the folders below, as the grid always does.
 */
const explorer = () => app.layout === 'list' && app.view.type === 'folder' && !app.query && app.kind === 'all';

/** The files of a view, before the kind, the search and the sort. A folder holds those of its folders. */
function clipsOf(view) {
  const all = app.raw.clips;
  switch (view.type) {
    case 'favorites': return all.filter((clip) => clip.favorite);
    case 'new': return all.filter((clip) => clip.isNew);
    case 'locked': return all.filter((clip) => clip.locked || clip.inLocked);
    case 'folder': return explorer()
      ? all.filter((clip) => lower(clip.dir) === lower(view.path))
      : all.filter((clip) => inside(clip.dir, view.path));
    case 'category': return all.filter((clip) => clip.category === view.name);
    case 'tag': return all.filter((clip) => clip.tags.includes(view.name));
    default: return all;
  }
}

function listed() {
  const test = searcher(app.query);
  return clipsOf(app.view)
    .filter((clip) => app.kind === 'all' || clip.kind === app.kind)
    .filter(test)
    .sort(sortOf(app.view));
}

/**
 * How the files are sorted; "Ordre perso" is the PC's (orderKey of library.js): a folder has its own,
 * favourites and new files theirs, the other views that of all the files.
 */
function sortOf(view) {
  const [, by] = SORTS[app.sort];
  if (app.sort !== 'manual') return by;
  const key = view.type === 'folder' ? `dir:${lower(view.path)}`
    : `view:${['favorites', 'new'].includes(view.type) ? view.type : 'all'}`;
  const rank = new Map((app.raw.fileOrder?.[key] || []).map((id, i) => [id, i]));
  return (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || by(a, b);
}

function titleOf(view) {
  switch (view.type) {
    case 'favorites': return t('lib.favorites');
    case 'new': return t('lib.new');
    case 'locked': return t('privacy.lockedRow');
    case 'folder': return findNode(app.raw.tree, view.path)?.name || baseName(view.path);
    case 'category': return view.name;
    case 'tag': return `#${view.name}`;
    default: return t('lib.allMedia');
  }
}

/**
 * Another view. Into a folder from its parent on a phone, the back button goes back up; from the
 * column, it replaces the view.
 */
function goTo(view, { push = false } = {}) {
  const before = app.view;
  app.view = view;
  app.query = '';
  ui.search.value = '';
  endSelection();
  if (view.type === 'folder') openUpTo(view.path);
  if (push) {
    pushLayer(() => {
      app.view = viewExists(before) ? before : { type: 'all' };
      render();
    });
  }
  render();
  ui.content.scrollTop = 0;
}

/** The folders above `dir` open in the column, so the folder shown is in sight there. */
function openUpTo(dir) {
  for (const step of trail(dir).slice(0, -1)) app.open.add(lower(step.path));
  store('openFolders', JSON.stringify([...app.open]));
}

function render() {
  if (!app.raw) return;
  document.body.classList.toggle('selecting', app.selecting);
  document.body.classList.toggle('info-off', !app.info);
  setCardSize();
  renderTop();
  renderHead();
  renderRails();
  renderContent();
  renderSelectionBar();
  renderInfo();
}

/** The size of the cards chosen with the slider, on a wide screen; a phone keeps two cards a row. */
function setCardSize() {
  if (wideScreen.matches) document.documentElement.style.setProperty('--card', `${CARD_SIZES[app.size]}px`);
  else document.documentElement.style.removeProperty('--card');
}

function renderTop() {
  const { privacy } = app.raw;
  ui.title.textContent = app.touchSelecting ? t('lib.selected', { count: app.selected.size }) : titleOf(app.view);
  ui.count.textContent = app.touchSelecting ? '' : t('lib.fileCount', { count: listed().length });
  ui.version.textContent = `v${app.raw.version}`;
  ui.menu.hidden = app.touchSelecting;
  ui.done.hidden = !app.touchSelecting;
  ui.viewMenu.hidden = app.touchSelecting || !['folder', 'category', 'tag'].includes(app.view.type);
  ui.select.hidden = app.touchSelecting;
  ui.random.hidden = app.touchSelecting;
  ui.selectAll.hidden = !app.touchSelecting;
  for (const lock of [ui.lock, ui.wideLock]) {
    const label = privacy?.unlocked ? t('privacy.lockAgainTitle') : t('privacy.unlockTitle');
    lock.hidden = !privacy?.pin || (lock === ui.lock && app.touchSelecting);
    lock.replaceChildren(icon(privacy?.unlocked ? 'lockOpen' : 'lock'));
    lock.classList.toggle('on', Boolean(privacy?.unlocked));
    lock.setAttribute('aria-label', label);
    lock.title = label;
  }
}

/** The title of the view with its sum, and the tools beside it (wide screens), or the chips (phone). */
function renderHead() {
  const files = listed();
  const total = files.reduce((sum, clip) => sum + (clip.duration || 0), 0);
  const size = files.reduce((sum, clip) => sum + (clip.size || 0), 0);
  ui.heading.textContent = titleOf(app.view);
  ui.summary.textContent = shown(t('lib.fileCount', { count: files.length }), total > 0 && duration(total), bytes(size)).join(' · ');
  ui.headMenu.hidden = !['folder', 'category', 'tag'].includes(app.view.type);
  for (const chip of ui.kinds.children) chip.classList.toggle('on', chip.dataset.kind === app.kind);
  ui.sortButton.querySelector('span').textContent = t(SORTS[app.sort][0]);
  ui.kindPicker.value = app.kind;
  ui.sortPicker.value = app.sort;
  ui.size.value = String(app.size);
  ui.size.hidden = app.layout === 'list';
  ui.gridButton.classList.toggle('on', app.layout === 'grid');
  ui.listButton.classList.toggle('on', app.layout === 'list');
  ui.infoButton.classList.toggle('on', app.info);
  // On a phone one button swaps the two, showing the one it gives.
  const other = app.layout === 'list' ? 'grid' : 'list';
  ui.layoutButton.replaceChildren(icon(other));
  ui.layoutButton.title = t(other === 'list' ? 'lib.listView' : 'lib.gridView');
  ui.layoutButton.setAttribute('aria-label', ui.layoutButton.title);
}

let observer = null;

/** The day of a file, as the app writes it above its cards: today, yesterday, or the whole date. */
function dayOf(time) {
  const date = new Date(time).toDateString();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date === new Date().toDateString()) return t('day.today');
  if (date === yesterday.toDateString()) return t('day.yesterday');
  const text = new Intl.DateTimeFormat(words.language, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(time);
  return text[0].toUpperCase() + text.slice(1);
}

const shortDate = (time) => new Intl.DateTimeFormat(words.language, { day: 'numeric', month: 'short', year: 'numeric' }).format(time);

/** A folder: the path to it, then its folders as tiles (they open it), as in the app. */
function folderParts() {
  const parts = [];
  const node = findNode(app.raw.tree, app.view.path);
  const path = trail(app.view.path);
  const alone = explorer();
  // The path, then what a folder offers, as the file manager of a server panel.
  const tools = h('div', { class: 'folder-tools' },
    button({ icon: 'filePlus', label: t('files.newFileShort'), class: 'ghost', onClick: () => newFile(app.view.path) }),
    button({ icon: 'folderPlus', label: t('files.newFolderShort'), class: 'ghost', onClick: () => newFolder(node) }),
    button({ icon: 'upload', label: t('files.sendShort'), class: 'ghost', onClick: () => sendFiles(app.view.path) }));
  if (path.length > 1 || alone) {
    parts.push(h('nav', { class: 'crumbs', 'aria-label': t('lib.folders') }, ...path.map((step, i) => [
      i > 0 && icon('next'),
      h('button', {
        type: 'button',
        class: i === path.length - 1 ? 'here' : '',
        onClick: () => i < path.length - 1 && goTo({ type: 'folder', path: step.path }),
      }, step.name),
    ])));
  }
  parts.push(tools);
  const children = node?.children || [];
  if (children.length && !alone) {
    parts.push(h('div', { class: 'subfolders' }, ...children.map((child) => h('button', {
      type: 'button',
      class: 'subfolder',
      'data-folder': child.path,
      // Not while choosing files: the choice belongs to this folder.
      onClick: () => !app.touchSelecting && goTo({ type: 'folder', path: child.path }, { push: !wideScreen.matches }),
      onContextmenu: (event) => {
        event.preventDefault();
        folderMenu(child);
      },
    }, icon(child.locked ? 'lock' : 'folder'), h('span', {}, child.name), h('small', {}, String(app.counts.get(lower(child.path)) || 0))))));
  }
  return parts;
}

function renderContent() {
  const files = listed();
  const scroll = ui.content.scrollTop;
  observer?.disconnect();
  stopPreview();
  const parts = app.view.type === 'folder' ? folderParts() : [];
  const folders = dirLines();

  if (!files.length && !folders.length) {
    let text = t('lib.nothing');
    if (!app.raw.scanned) text = t('lib.reading');
    else if (app.query) text = t('lib.nothingFor', { query: app.query });
    else if (app.view.type === 'folder') text = t('lib.emptyFolder');
    else if (!app.raw.clips.length) text = t('lib.noMedia');
    parts.push(h('p', { class: 'empty' }, text));
    ui.content.replaceChildren(...parts);
    return;
  }

  const order = files.map((clip) => clip.id);
  const list = app.layout === 'list';
  const holder = h('div', { class: list ? 'list' : 'days' });
  if (list) holder.append(listHead(), ...folders.map(dirRow));
  parts.push(holder);
  ui.content.replaceChildren(...parts);
  const byDay = app.sort === 'newest' || app.sort === 'oldest';
  const byFolder = app.sort === 'folder';
  let group = null;
  let shelf = null;
  let count = 0;
  const more = () => {
    const next = files.slice(count, count + BATCH);
    count += next.length;
    for (const clip of next) {
      if (list) {
        holder.append(listRow(clip, order));
        continue;
      }
      // A heading at each new day (or folder), as in the app.
      const key = byDay ? dayOf(clip.date) : byFolder ? clip.dir : '';
      if (!shelf || key !== group) {
        group = key;
        shelf = h('div', { class: 'shelf' });
        holder.append(h('section', { class: 'day' }, key && h('h3', { title: byFolder ? key : null }, byFolder ? baseName(key) : key), shelf));
      }
      shelf.append(card(clip, order));
    }
    if (count < files.length) {
      const sentinel = h('div', { class: 'sentinel' });
      holder.append(sentinel);
      observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        sentinel.remove();
        more();
      }, { root: ui.content, rootMargin: '600px' });
      observer.observe(sentinel);
    }
  };
  more();
  // Drawn again after a change: as many cards as before, at the same place.
  while (count < files.length && holder.scrollHeight < scroll + ui.content.clientHeight) {
    holder.querySelector('.sentinel')?.remove();
    observer?.disconnect();
    more();
  }
  ui.content.scrollTop = scroll;
}

const thumbSrc = (clip) => `thumb/${clip.id}?${clip.key}${clip.thumb === null || clip.thumb === undefined ? '' : `-${clip.thumb}`}`;

/** Whether the file can be opened: a video still being written, or unreadable, cannot. */
const openable = (clip) => Boolean(clip.key) && !clip.busy && !(clip.broken && clip.kind === 'video');
/** A text or code file: it opens in the text editor. */
const isText = (clip) => clip.kind === 'file' && editable(clip.ext) && openable(clip);
/** Whether the PC draws a picture of it. */
const pictured = (clip) => clip.kind !== 'file' && openable(clip);
const kindIcon = (clip) => ({ video: 'film', image: 'image' })[clip.kind] || fileType(clip.ext).icon;
const kindName = (clip) => ({ video: t('info.video'), image: t('info.image') })[clip.kind] || t(`fileType.${fileType(clip.ext).type}`);

/**
 * A video picked at random among those listed (the view, search and filter chosen), in the viewer.
 * Never the one just picked again, while there are others.
 */
let lastRandom = null;
function randomVideo() {
  const files = listed();
  const videos = files.filter((clip) => clip.kind === 'video' && openable(clip));
  const others = videos.length > 1 ? videos.filter((clip) => clip.id !== lastRandom) : videos;
  if (!others.length) {
    toast(t('lib.noVideoHere'));
    return;
  }
  const clip = others[Math.floor(Math.random() * others.length)];
  lastRandom = clip.id;
  viewer.open(clip.id, files.map((file) => file.id));
}

function picture(clip) {
  if (clip.kind === 'file') return h('span', { class: 'file-icon', title: kindName(clip) }, icon(kindIcon(clip)));
  if (!openable(clip)) return h('span', { class: 'no-thumb' }, icon(clip.busy ? 'refresh' : 'warning'));
  return h('img', {
    src: thumbSrc(clip),
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    onError: (event) => event.target.replaceWith(h('span', { class: 'no-thumb' }, icon(kindIcon(clip)))),
  });
}

/** The category and the first tags of a file, under its name, in their colours. */
function labels(clip) {
  if (!clip.category && !clip.tags.length) return null;
  const look = clip.category ? categoryLook(app.raw, clip.category) : null;
  const more = clip.tags.slice(CARD_TAGS);
  const tint = (color) => (color ? { '--tint': `var(--${color})` } : {});
  return h('div', { class: 'card-labels' },
    look && h('span', { class: 'card-category', style: tint(look.color) }, icon(look.icon), h('span', {}, clip.category)),
    ...clip.tags.slice(0, CARD_TAGS).map((tag) => h('span', { class: 'card-tag', style: tint(tagColor(app.raw, tag)) }, `#${tag}`)),
    more.length > 0 && h('span', { class: 'card-more', title: more.join(', ') }, `+${more.length}`));
}

function card(clip, order) {
  const video = clip.kind === 'video';
  const marks = video ? (clip.moments || []).length : 0;
  const secret = clip.locked || clip.inLocked;
  const quality = clip.height ? (video ? `${clip.height}p` : `${clip.width}×${clip.height}`) : '';
  const thumb = h('div', { class: `thumb ${clip.kind === 'image' ? 'picture' : ''}` },
    picture(clip),
    video && clip.duration > 0 && h('span', { class: 'badge length' }, duration(clip.duration)),
    !video && h('span', { class: 'badge length' }, (clip.ext || '?').toUpperCase()),
    (clip.isNew || secret || marks > 0) && h('span', { class: 'badges' },
      clip.isNew && h('span', { class: 'badge fresh' }, icon('sparkle'), t('lib.newBadge')),
      secret && h('span', { class: 'badge secret', title: t('privacy.lockedBadge') }, icon('lock')),
      marks > 0 && h('span', { class: 'badge marks' }, icon('flag'), String(marks))),
    video && clip.resume > 0 && clip.duration > 0 && h('span', { class: 'resume-bar' },
      h('span', { style: { width: `${Math.min(100, (clip.resume / clip.duration) * 100)}%` } })),
    h('button', {
      type: 'button',
      class: `heart ${clip.favorite ? 'on' : ''}`,
      title: t('lib.favorite'),
      'aria-label': t('lib.favorite'),
      tabindex: -1,
      onClick: (event) => {
        event.stopPropagation();
        organizer.favorite([clip.id]);
      },
      onDblclick: (event) => event.stopPropagation(),
    }, icon(clip.favorite ? 'heartOn' : 'heart')),
    h('span', { class: 'check-mark' }, icon('tick')));
  // The folder of the file, unless it is the folder shown.
  const folderShown = app.view.type !== 'folder' || !samePath(clip.dir, app.view.path);
  const el = h('article', {
    class: `card ${app.selected.has(clip.id) ? 'selected' : ''}`,
    tabindex: 0,
    'data-id': clip.id,
    'aria-label': clip.title || clip.name,
  },
  thumb,
  h('div', { class: 'label' },
    h('b', { title: `${clip.name}.${clip.ext}` }, clip.title || clip.name),
    h('small', {},
      h('span', {}, bytes(clip.size)),
      quality && h('span', {}, quality),
      folderShown && h('span', { class: 'card-folder', title: clip.dir }, icon('folder'), baseName(clip.dir))),
    labels(clip)));
  handlers(el, clip, order, thumb);
  return el;
}

function listHead() {
  return h('div', { class: 'list-row list-head' },
    h('span', {}),
    h('span', {}, t('list.title')),
    h('span', { class: 'wide-col' }, t('list.folder')),
    h('span', {}, t('list.duration')),
    h('span', { class: 'wide-col' }, t('list.size')),
    h('span', { class: 'wide-col' }, t('list.date')),
    h('span', {}));
}

/** The button at the end of a line: the menu of the file or folder, for a finger as for a mouse. */
const moreButton = (onOpen) => h('button', {
  type: 'button',
  class: 'list-more',
  title: t('lib.more'),
  'aria-label': t('lib.more'),
  onClick: (event) => {
    event.stopPropagation();
    onOpen(event);
  },
  // A long press there is no choice of files.
  onPointerdown: (event) => event.stopPropagation(),
}, icon('more'));

/** The folders of the list of a folder: the one above it (but over a folder of the library), then those inside. */
function dirLines() {
  if (!explorer()) return [];
  const node = findNode(app.raw.tree, app.view.path);
  if (!node) return [];
  const isRoot = app.raw.tree.some((root) => samePath(root.path, node.path));
  const path = trail(node.path);
  const parent = !isRoot && path.length > 1 ? path.at(-2) : null;
  const children = [...node.children].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return shown(parent && { node: parent, up: true }, ...children.map((child) => ({ node: child })));
}

function dirRow({ node, up = false }) {
  const go = () => !app.touchSelecting && goTo({ type: 'folder', path: node.path }, { push: !wideScreen.matches && !up });
  const count = app.counts.get(lower(node.path)) || 0;
  const el = h('div', { class: `list-row dir-row ${up ? 'up' : ''}`, tabindex: 0, 'data-folder': node.path, title: node.path },
    h('span', { class: 'list-thumb' }, icon(up ? 'back' : node.locked ? 'lock' : 'folder')),
    h('b', {}, up ? '..' : node.name),
    h('span', { class: 'dim wide-col' }),
    h('span', { class: 'dim' }, up ? '' : t('lib.fileCount', { count })),
    h('span', { class: 'dim wide-col' }),
    h('span', { class: 'dim wide-col' }),
    up ? h('span', {}) : moreButton(() => folderMenu(node)));
  el.addEventListener('click', go);
  el.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') go();
  });
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!up) folderMenu(node);
  });
  return el;
}

function listRow(clip, order) {
  const el = h('div', { class: `list-row ${app.selected.has(clip.id) ? 'selected' : ''}`, tabindex: 0, 'data-id': clip.id },
    h('span', { class: 'list-thumb' }, pictured(clip)
      ? h('img', { src: thumbSrc(clip), alt: '', loading: 'lazy', onError: (event) => event.target.remove() })
      : icon(kindIcon(clip))),
    // Any other file shows its extension, as an explorer does.
    h('b', {}, clip.favorite && icon('heartOn'), clip.title || clip.name,
      clip.kind === 'file' && !clip.title && clip.ext && h('span', { class: 'list-ext' }, `.${clip.ext}`)),
    h('span', { class: 'dim wide-col', title: clip.dir }, baseName(clip.dir)),
    h('span', { class: 'dim' }, clip.kind === 'video' ? duration(clip.duration) : (clip.ext || '').toUpperCase()),
    h('span', { class: 'dim wide-col' }, bytes(clip.size)),
    h('span', { class: 'dim wide-col' }, shortDate(clip.date)),
    moreButton((event) => {
      if (!app.selected.has(clip.id)) select([clip.id]);
      const box = event.currentTarget.getBoundingClientRect();
      clipMenu({ clientX: box.left, clientY: box.bottom }, order);
    }));
  el.querySelector('b .icon')?.classList.add('liked');
  handlers(el, clip, order, null);
  return el;
}

/** The clicks of a card or a row: those of the app with a mouse, taps and a long press with a finger. */
function handlers(el, clip, order, thumb) {
  const open = () => {
    if (!openable(clip)) return;
    stopPreview();
    if (isText(clip)) editText(clip);
    else viewer.open(clip.id, order);
  };
  if (desk) {
    el.addEventListener('click', (event) => {
      if (event.target.closest('.heart')) return;
      clickSelect(clip.id, event, order);
    });
    el.addEventListener('dblclick', open);
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') open();
    });
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!app.selected.has(clip.id)) select([clip.id]);
      clipMenu(event, order);
    });
    if (thumb && clip.kind === 'video') {
      el.addEventListener('pointerenter', () => startPreview(clip, thumb));
      el.addEventListener('pointerleave', stopPreview);
    }
    return;
  }
  // A long press starts choosing several files; a tap opens the file, or adds it to the choice.
  let timer = null;
  let pressed = false;
  let origin = null;
  el.addEventListener('pointerdown', (event) => {
    pressed = false;
    origin = { x: event.clientX, y: event.clientY };
    clearTimeout(timer);
    timer = setTimeout(() => {
      pressed = true;
      navigator.vibrate?.(15);
      if (!app.touchSelecting) startSelection();
      toggle(clip.id);
    }, LONG_PRESS);
  });
  const cancel = () => clearTimeout(timer);
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointermove', (event) => {
    if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 10) cancel();
  });
  el.addEventListener('contextmenu', (event) => event.preventDefault());
  el.addEventListener('click', () => {
    if (pressed) return;
    if (app.touchSelecting) toggle(clip.id);
    else open();
  });
}

/** A click of the mouse, as in the app: alone it chooses one file, Ctrl adds or takes one, Shift a run. */
function clickSelect(id, event, order) {
  if (event.ctrlKey || event.metaKey) {
    const next = new Set(app.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    app.anchor = id;
    select([...next], { keepAnchor: true });
    return;
  }
  if (event.shiftKey && app.anchor && order.includes(app.anchor)) {
    const [a, b] = [order.indexOf(app.anchor), order.indexOf(id)].sort((x, y) => x - y);
    select(order.slice(a, b + 1), { keepAnchor: true });
    return;
  }
  app.anchor = id;
  select([id], { keepAnchor: true });
}

/** The choice of files changes: the cards say so, and the bar and the info panel follow. */
function select(ids, { keepAnchor = false } = {}) {
  app.selected = new Set(ids);
  if (!keepAnchor) app.anchor = ids.at(-1) || null;
  for (const el of ui.content.querySelectorAll('[data-id]')) el.classList.toggle('selected', app.selected.has(el.dataset.id));
  document.body.classList.toggle('selecting', app.selecting);
  renderTop();
  renderSelectionBar();
  renderInfo();
}

function toggle(id) {
  if (app.selected.has(id)) app.selected.delete(id);
  else app.selected.add(id);
  ui.content.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.toggle('selected', app.selected.has(id));
  if (!app.selected.size) {
    endSelection();
    return;
  }
  renderTop();
  renderSelectionBar();
  renderInfo();
}

let closeSelection = null;

function startSelection() {
  app.touchSelecting = true;
  // The back button of the phone ends the choice.
  closeSelection = pushLayer(() => {
    closeSelection = null;
    endSelection();
  });
  render();
}

function endSelection() {
  if (!app.touchSelecting && !app.selected.size) return;
  app.touchSelecting = false;
  app.selected.clear();
  const close = closeSelection;
  closeSelection = null;
  close?.();
  render();
}

function renderSelectionBar() {
  ui.selectionBar.hidden = !app.selecting;
  const ids = [...app.selected];
  const single = ids.length === 1 ? app.clip(ids[0]) : null;
  ui.selectionCount.textContent = t('lib.selected', { count: ids.length });
  ui.openButton.hidden = !single || !openable(single);
  const liked = ids.length > 0 && ids.every((id) => app.clip(id)?.favorite);
  ui.favoriteButton.replaceChildren(icon(liked ? 'heartOn' : 'heart'), h('span', {}, t('phone.favorite')));
  for (const el of ui.selectionBar.querySelectorAll('button')) if (el !== ui.closeSelection) el.disabled = !ids.length;
}

// A video plays, muted, under the pointer, as in the app: from a third of its length, in a loop.
let preview = null;
function startPreview(clip, thumb) {
  stopPreview();
  if (!openable(clip) || (clip.play && clip.play !== 'direct')) return;
  const timer = setTimeout(() => {
    const video = h('video', { src: `media/${clip.id}?${clip.key}`, loop: true, playsinline: true });
    video.muted = true;
    video.addEventListener('loadedmetadata', () => { video.currentTime = (video.duration || 0) * 0.3; }, { once: true });
    video.addEventListener('error', () => video.remove());
    thumb.querySelector('img')?.after(video);
    video.play().catch(() => {});
    preview.video = video;
  }, PREVIEW_DELAY);
  preview = { timer, video: null };
}

function stopPreview() {
  if (!preview) return;
  clearTimeout(preview.timer);
  if (preview.video) {
    preview.video.removeAttribute('src');
    preview.video.load();
    preview.video.remove();
  }
  preview = null;
}

/** The menu of the right click on the files chosen, as in the app. */
function clipMenu(event, order) {
  const ids = [...app.selected];
  const clips = ids.map((id) => app.clip(id)).filter(Boolean);
  const one = clips.length === 1 ? clips[0] : null;
  const locked = clips.every((item) => item.locked);
  openMenu({
    x: event.clientX,
    y: event.clientY,
    title: one ? one.title || one.name : t('lib.selected', { count: clips.length }),
    items: [
      one && isText(one) && { icon: 'fileText', label: t('files.editText'), hint: t('key.enter'), run: () => editText(one) },
      one && openable(one) && {
        icon: { video: 'play', image: 'image' }[one.kind] || 'openWith',
        label: isText(one) ? t('phone.seeText') : t('lib.open'),
        hint: isText(one) ? undefined : t('key.enter'),
        run: () => viewer.open(one.id, order),
      },
      { icon: 'heart', label: clips.every((item) => item.favorite) ? t('lib.unfavorite') : t('lib.addFavorite'), run: () => organizer.favorite(ids) },
      one && { icon: 'pencil', label: t('lib.renameFile'), hint: 'F2', run: () => organizer.rename(one) },
      '-',
      { icon: 'category', label: t('info.category'), run: () => organizer.category(ids) },
      { icon: 'tag', label: t('lib.tags'), run: () => organizer.tags(ids) },
      { icon: 'folder', label: t('folders.moveTo'), run: () => organizer.move(ids, { onDone: endSelection }) },
      '-',
      one && { icon: 'download', label: t('phone.downloadHere'), run: () => organizer.download(one) },
      one && { icon: 'openWith', label: t('phone.openOnPc'), run: () => organizer.openOnPc(one) },
      app.raw.privacy?.pin && {
        icon: locked ? 'lockOpen' : 'lock', label: locked ? t('privacy.unlockItem') : t('privacy.lockItem'), run: () => organizer.setLocked(ids, !locked),
      },
      '-',
      { icon: 'trash', label: t('lib.trash'), hint: t('key.delete'), danger: true, run: () => organizer.trash(ids, endSelection) },
    ],
  });
}

/** The value of a call of the PC, or its error thrown: the text editor shows it itself. */
async function asked(name, body) {
  const { ok, value, error } = await api(name, body);
  if (!ok) throw new Error(error);
  return value;
}

/**
 * The text editor of the app, over the page. The back button of the phone closes it, asking first
 * when a change is not saved; it stays open if the answer is no.
 */
async function editText(clip) {
  if (document.querySelector('.te-layer')) return;
  const full = `${clip.name}.${clip.ext}`;
  let closeEditor = null;
  let popLayer = null;
  const guard = () => {
    popLayer = pushLayer(async () => {
      popLayer = null;
      if (closeEditor && !(await closeEditor())) guard();
    });
  };
  guard();
  await openTextEditor({
    file: { name: clip.name, ext: clip.ext, dir: clip.dir },
    className: 'phone',
    io: {
      read: () => asked('readText', { id: clip.id }),
      save: (text, options) => asked('saveText', { id: clip.id, text, ...options }),
    },
    ask: {
      discard: () => confirmAction({
        title: t('editorText.discardTitle'), text: t('editorText.discardText', { name: full }), action: t('editorText.discard'), danger: true,
      }),
      overwrite: () => confirmAction({
        title: t('editorText.conflictTitle'), text: t('editorText.conflictText', { name: full }), action: t('editorText.overwrite'), danger: true,
      }),
    },
    icon,
    t,
    toast,
    onDownload: () => organizer.download(app.clip(clip.id) || clip),
    onReady: ({ close }) => { closeEditor = close; },
  });
  closeEditor = null;
  popLayer?.();
}

/** The file of `id` once the state of the PC holds it (a file just made). */
async function arrived(id) {
  for (let tries = 0; tries < 20 && !app.clip(id); tries += 1) {
    await app.refresh();
    if (!app.clip(id)) await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
  return app.clip(id);
}

/** A new empty file in the folder, opened in the editor. A name without a dot becomes a .txt. */
async function newFile(dir) {
  const name = await askText({
    title: t('files.newFile'), text: t('files.newFileText', { name: baseName(dir) }), label: t('phone.name'), value: '.txt', action: t('common.create'),
  });
  if (!name || !name.trim() || name.trim() === '.txt') return;
  const clean = name.trim().includes('.') ? name.trim() : `${name.trim()}.txt`;
  const { ok, value } = await act('createFile', { dir, name: clean });
  if (!ok) return;
  toast(t('files.made', { name: clean }));
  const clip = await arrived(value);
  if (clip && isText(clip)) editText(clip);
}

async function newFolder(node) {
  if (!node) return;
  const name = await askText({
    title: t('folders.new'), text: t('folders.newText', { name: node.name || baseName(node.path) }), label: t('phone.name'), action: t('common.create'),
  });
  if (!name || !name.trim()) return;
  const { ok } = await act('createFolder', { parent: node.path, name: name.trim() });
  if (!ok) return;
  await app.refresh();
  toast(t('folders.made', { name: name.trim() }));
}

/** Files of this device sent into the folder, one after the other, with a bar of their progress. */
function sendFiles(dir) {
  const input = h('input', { type: 'file', multiple: true, hidden: true });
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.remove();
    if (!files.length) return;
    const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
    const fill = h('i');
    const label = h('span', {}, t('files.sending', { count: files.length }));
    const bar = h('div', { class: 'upload-bar', role: 'status' }, label, h('span', { class: 'upload-track' }, fill));
    document.body.append(bar);
    let done = 0;
    let sent = 0;
    const failed = [];
    for (const file of files) {
      try {
        await new Promise((resolve, reject) => {
          const request = new XMLHttpRequest();
          request.open('POST', `api/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`);
          request.setRequestHeader('X-Shelf', '1');
          request.upload.addEventListener('progress', (event) => {
            fill.style.width = `${Math.round(((done + event.loaded) / total) * 100)}%`;
          });
          request.addEventListener('load', () => {
            let answer = {};
            try {
              answer = JSON.parse(request.responseText);
            } catch { /* An answer of HubStation in its place: FileDeck stopped. */ }
            if (request.status === 200 && !('error' in answer)) resolve();
            else reject(new Error(answer.error || t('phone.offline')));
          });
          request.addEventListener('error', () => reject(new Error(t('phone.offline'))));
          request.send(file);
        });
        sent += 1;
      } catch (error) {
        failed.push(`${file.name}: ${error.message}`);
      }
      done += file.size;
    }
    bar.remove();
    if (sent) toast(t('files.sent', { count: sent, name: baseName(dir) }));
    if (failed.length) toast(failed[0], 'error');
    app.refresh();
  });
  document.body.append(input);
  input.click();
}

function folderMenu(node) {
  const isRoot = app.raw.tree.some((root) => samePath(root.path, node.path));
  organizer.folderMenu(node, {
    isRoot,
    onRenamed: (dir) => {
      if (app.view.type === 'folder' && samePath(app.view.path, node.path)) app.view = { type: 'folder', path: dir };
      render();
    },
  });
}

/** The info panel of the app: the file chosen in detail, or the sum of several. */
function renderInfo() {
  if (!wideScreen.matches || !app.info) return;
  const clips = [...app.selected].map((id) => app.clip(id)).filter(Boolean);
  if (!clips.length) {
    ui.info.replaceChildren(h('p', { class: 'info-empty' }, icon('info'), t('info.none')));
    return;
  }
  const pair = (label, value) => (value === '' || value === null || value === undefined ? [] : [h('dt', {}, label), h('dd', {}, value)]);
  if (clips.length > 1) {
    const total = clips.reduce((sum, clip) => sum + (clip.duration || 0), 0);
    ui.info.replaceChildren(h('h2', {}, t('lib.selected', { count: clips.length })),
      h('dl', {},
        ...pair(t('list.duration'), total > 0 ? duration(total) : ''),
        ...pair(t('list.size'), bytes(clips.reduce((sum, clip) => sum + clip.size, 0)))));
    return;
  }
  const [clip] = clips;
  const video = clip.kind === 'video';
  ui.info.replaceChildren(
    pictured(clip) ? h('img', { class: 'info-thumb', src: thumbSrc(clip), alt: '' }) : h('div', { class: 'info-icon' }, icon(kindIcon(clip))),
    h('h2', {}, clip.title || clip.name),
    h('p', { class: 'info-file' }, `${clip.name}.${clip.ext}`),
    h('dl', {},
      ...pair(t('info.kind'), kindName(clip)),
      ...pair(t('list.folder'), baseName(clip.dir)),
      ...pair(t('list.date'), shortDate(clip.date)),
      ...pair(t('list.duration'), video ? duration(clip.duration) : ''),
      ...pair(t('list.size'), bytes(clip.size)),
      ...pair(t('info.picture'), clip.width ? `${clip.width}×${clip.height}` : ''),
      ...pair(t('info.codec'), video ? (clip.codec || '').toUpperCase() : ''),
      ...pair(t('info.category'), clip.category || ''),
      ...pair(t('lib.tags'), clip.tags.map((tag) => `#${tag}`).join(' '))),
    h('p', { class: 'info-path' }, `${clip.dir}\\${clip.name}.${clip.ext}`),
    h('div', { class: 'info-actions' },
      button({ icon: 'download', label: t('phone.downloadHere'), class: 'ghost small', onClick: () => organizer.download(clip) }),
      button({ icon: 'openWith', label: t('phone.openOnPc'), class: 'ghost small', onClick: () => organizer.openOnPc(clip) })));
}

/**
 * The rows of the column of the app (or of the drawer on a phone): the views, the tree of folders,
 * the categories and the tags. `onPick` runs before a view is shown (the drawer closes).
 */
function railBody({ onPick = () => {} }) {
  const { raw } = app;
  const isOn = (view) => JSON.stringify(view) === JSON.stringify(app.view);
  const pick = (view) => () => {
    onPick();
    goTo(view);
  };
  const entry = (view, iconName, label, list, look = null) => h('button', {
    type: 'button',
    class: `rail-row ${isOn(view) ? 'on' : ''} ${look ? `look-${look}` : ''}`,
    onClick: pick(view),
    onContextmenu: (event) => {
      event.preventDefault();
      if (view.type === 'category' || view.type === 'tag') labelMenu(view);
    },
  }, h('span', { class: 'badge-icon' }, icon(iconName)), h('span', { class: 'name' }, label), h('span', { class: 'count' }, String(list.length)));
  const locked = raw.clips.filter((clip) => clip.locked || clip.inLocked);
  const tags = [...new Set([...raw.tags, ...raw.clips.flatMap((clip) => clip.tags)])].sort((a, b) => a.localeCompare(b));
  const caption = (label, onAdd) => h('div', { class: 'caption' }, h('h3', {}, label),
    onAdd && button({ icon: 'plus', title: label, class: 'ghost small', onClick: onAdd }));

  // The tree of folders, opened where the user opened it, as in the app.
  const tree = [];
  const walk = (node, depth) => {
    const key = lower(node.path);
    const open = app.open.has(key);
    const here = app.view.type === 'folder' && samePath(app.view.path, node.path);
    tree.push(h('button', {
      type: 'button',
      class: `tree-row ${here ? 'on' : ''}`,
      style: { '--depth': String(depth) },
      'data-folder': node.path,
      onClick: pick({ type: 'folder', path: node.path }),
      onContextmenu: (event) => {
        event.preventDefault();
        folderMenu(node);
      },
    },
    node.children.length ? h('span', {
      class: `twist ${open ? 'open' : ''}`,
      role: 'button',
      'aria-label': node.name,
      'aria-expanded': String(open),
      onClick: (event) => {
        event.stopPropagation();
        if (open) app.open.delete(key);
        else app.open.add(key);
        store('openFolders', JSON.stringify([...app.open]));
        renderRails();
      },
    }, icon('next')) : h('span', { class: 'twist' }),
    icon(depth === 0 ? (node.online === false ? 'warning' : 'drive') : 'folder'),
    h('span', { class: 'name' }, node.name),
    node.locked && h('span', { class: 'secret' }, icon('lock')),
    h('span', { class: 'count' }, String(app.counts.get(key) || 0))));
    if (open) for (const child of node.children) walk(child, depth + 1);
  };
  for (const root of raw.tree) walk(root, 0);

  return shown(
    h('div', { class: 'rail-head' }, h('img', { src: 'ui/icon.png', alt: '' }), h('b', {}, 'FileDeck')),
    entry({ type: 'all' }, 'grid', t('lib.allMedia'), raw.clips),
    entry({ type: 'favorites' }, 'heart', t('lib.favorites'), raw.clips.filter((clip) => clip.favorite), 'ram'),
    raw.clips.some((clip) => clip.isNew) && entry({ type: 'new' }, 'sparkle', t('lib.new'), raw.clips.filter((clip) => clip.isNew), 'ok'),
    raw.privacy?.unlocked && locked.length > 0 && entry({ type: 'locked' }, 'lockOpen', t('privacy.lockedRow'), locked, 'warn'),
    caption(t('lib.folders')),
    ...tree,
    caption(t('lib.categories'), () => {
      onPick();
      organizer.newLabel('category');
    }),
    ...raw.categories.map((name) => {
      const look = categoryLook(raw, name);
      return entry({ type: 'category', name }, look.icon, name, raw.clips.filter((clip) => clip.category === name), look.color);
    }),
    caption(t('lib.tags'), () => {
      onPick();
      organizer.newLabel('tag');
    }),
    tags.length > 0 && h('div', { class: 'tags' }, ...tags.map((tag) => {
      const color = tagColor(raw, tag);
      const view = { type: 'tag', name: tag };
      return h('button', {
        type: 'button',
        class: `tag ${color ? `tinted look-${color}` : ''} ${isOn(view) ? 'on' : ''}`,
        onClick: pick(view),
        onContextmenu: (event) => {
          event.preventDefault();
          labelMenu(view);
        },
      }, `#${tag} (${raw.clips.filter((clip) => clip.tags.includes(tag)).length})`);
    })),
    h('div', { class: 'rail-foot' },
      h('small', {}, t('phone.version', { version: raw.version })),
      // Back to HubStation, the page of every tool (the root of the same address).
      h('a', { class: 'btn ghost small', href: '/' }, icon('back'), h('span', {}, 'HubStation'))),
  );
}

let drawer = null;
function renderRails() {
  if (wideScreen.matches) {
    const scroll = ui.rail.scrollTop;
    ui.rail.replaceChildren(...railBody({}));
    ui.rail.scrollTop = scroll;
  }
  drawer?.refresh();
}

/** The column as a drawer from the left, on a phone. */
function openDrawer() {
  const panel = h('nav', { class: 'drawer rail-body', 'aria-label': t('lib.folders') });
  let close = null;
  const layer = h('div', { class: 'drawer-layer' }, h('div', { class: 'sheet-dim', onClick: () => close() }), panel);
  const fill = () => panel.replaceChildren(...railBody({ onPick: () => close() }));
  fill();
  document.body.append(layer);
  requestAnimationFrame(() => layer.classList.add('open'));
  drawer = { refresh: fill };
  close = pushLayer(() => {
    layer.remove();
    drawer = null;
  });
}

function labelMenu(view) {
  organizer.labelMenu(view.type, view.name, {
    onGone: () => goTo({ type: 'all' }),
    onRenamed: (name) => {
      if (app.view.type === view.type && app.view.name === view.name) app.view = { type: view.type, name };
      render();
    },
  });
}

/** The menu of the folder, category or tag shown. */
function viewMenu() {
  const { view } = app;
  if (view.type === 'folder') {
    const node = findNode(app.raw.tree, view.path);
    if (node) folderMenu(node);
  } else labelMenu(view);
}

function openSort() {
  const sheet = openSheet({ title: t('lib.sort') });
  sheet.body.append(...Object.entries(SORTS).map(([id, [label]]) => row({
    label: t(label),
    after: app.sort === id ? icon('tick') : null,
    onClick: () => {
      setSort(id);
      sheet.close();
    },
  })));
}

function setSort(id) {
  app.sort = id;
  store('sort', id);
  render();
}

function setKind(id) {
  app.kind = id;
  store('kind', id);
  render();
}

function build() {
  document.body.classList.toggle('desk', desk);
  ui.title = h('h1', {});
  ui.count = h('small', {});
  ui.version = h('small', {});
  ui.menu = button({ icon: 'list', title: t('lib.folders'), class: 'ghost phone-only', onClick: openDrawer });
  ui.done = button({ icon: 'close', title: t('lib.deselect'), class: 'ghost phone-only', onClick: endSelection });
  const lockButton = (extra) => button({
    icon: 'lock',
    title: t('privacy.unlockTitle'),
    class: `ghost lock ${extra}`,
    onClick: () => (app.raw.privacy?.unlocked ? organizer.lock() : organizer.unlock()),
  });
  ui.lock = lockButton('phone-only');
  ui.wideLock = lockButton('wide-only');
  ui.random = button({ icon: 'shuffle', title: t('lib.randomVideo'), class: 'ghost phone-only', onClick: randomVideo });
  ui.viewMenu = button({ icon: 'more', title: t('phone.more'), class: 'ghost phone-only', onClick: viewMenu });
  ui.select = button({ icon: 'check', title: t('phone.select'), class: 'ghost phone-only', onClick: startSelection });
  ui.selectAll = button({
    label: t('phone.selectAll'),
    class: 'ghost small phone-only',
    onClick: () => {
      for (const clip of listed()) app.selected.add(clip.id);
      render();
    },
  });

  ui.heading = h('h2', {});
  ui.summary = h('small', {});
  ui.headMenu = button({ icon: 'more', title: t('phone.more'), class: 'ghost small', onClick: viewMenu });
  ui.search = h('input', {
    class: 'field search',
    type: 'search',
    placeholder: t('lib.searchHint'),
    'aria-label': t('lib.find'),
    enterkeyhint: 'search',
    onInput: () => {
      app.query = ui.search.value;
      renderTop();
      renderHead();
      renderContent();
    },
  });
  ui.kinds = h('div', { class: 'chips', role: 'radiogroup' }, ...Object.entries(KINDS).map(([id, [label, iconName]]) => h('button', {
    type: 'button',
    class: 'chip',
    role: 'radio',
    'data-kind': id,
    onClick: () => setKind(id),
  }, id !== 'all' && icon(iconName), t(id === 'all' ? 'lib.all' : label))));
  ui.sortButton = h('button', { type: 'button', class: 'btn ghost small sort', 'aria-label': t('lib.sort'), onClick: openSort }, icon('sort'), h('span', {}));
  ui.kindPicker = h('select', { class: 'picker', 'aria-label': t('kind.any'), onChange: (event) => setKind(event.target.value) },
    ...Object.entries(KINDS).map(([id, [label]]) => h('option', { value: id }, t(label))));
  ui.sortPicker = h('select', { class: 'picker', 'aria-label': t('lib.sort'), onChange: (event) => setSort(event.target.value) },
    ...Object.entries(SORTS).map(([id, [label]]) => h('option', { value: id }, t(label))));
  ui.size = h('input', {
    class: 'size',
    type: 'range',
    min: '0',
    max: String(CARD_SIZES.length - 1),
    step: '1',
    title: t('lib.cardSize'),
    'aria-label': t('lib.cardSize'),
    onInput: (event) => {
      app.size = Number(event.target.value);
      store('cardSize', app.size);
      setCardSize();
    },
  });
  const layout = (value) => () => {
    app.layout = value;
    store('layout', value);
    render();
  };
  ui.gridButton = button({ icon: 'grid', title: t('lib.gridView'), class: 'ghost', onClick: layout('grid') });
  ui.listButton = button({ icon: 'list', title: t('lib.listView'), class: 'ghost', onClick: layout('list') });
  ui.layoutButton = button({ icon: 'list', title: t('lib.listView'), class: 'ghost small', onClick: () => layout(app.layout === 'list' ? 'grid' : 'list')() });
  ui.infoButton = button({
    icon: 'info',
    title: t('info.title'),
    class: 'ghost small',
    onClick: () => {
      app.info = !app.info;
      store('info', app.info ? 'on' : 'off');
      render();
    },
  });

  ui.content = h('main', { class: 'content' });
  ui.rail = h('nav', { class: 'rail rail-body', 'aria-label': t('lib.folders') });
  ui.info = h('aside', { class: 'info-panel', 'aria-label': t('info.title') });
  const ids = () => [...app.selected];
  ui.selectionCount = h('b', { class: 'count-text' });
  ui.openButton = button({
    icon: 'play',
    label: t('lib.open'),
    class: 'primary wide-only',
    onClick: () => viewer.open(ids()[0], listed().map((clip) => clip.id)),
  });
  ui.favoriteButton = button({ icon: 'heart', label: t('phone.favorite'), class: 'ghost', onClick: () => organizer.favorite(ids()) });
  ui.closeSelection = button({ icon: 'close', title: t('lib.deselect'), class: 'ghost wide-only', onClick: endSelection });
  ui.selectionBar = h('footer', { class: 'selection-bar', hidden: true },
    ui.selectionCount,
    ui.openButton,
    ui.favoriteButton,
    button({ icon: 'category', label: t('info.category'), title: t('info.category'), class: 'ghost', onClick: () => organizer.category(ids()) }),
    button({ icon: 'tag', label: t('lib.tags'), title: t('lib.tags'), class: 'ghost', onClick: () => organizer.tags(ids()) }),
    button({ icon: 'folder', label: t('phone.move'), title: t('folders.moveTo'), class: 'ghost', onClick: () => organizer.move(ids(), { onDone: endSelection }) }),
    button({ icon: 'more', label: t('phone.more'), title: t('phone.more'), class: 'ghost', onClick: () => organizer.more(ids(), { onGone: endSelection }) }),
    ui.closeSelection);

  document.querySelector('#app').replaceChildren(
    h('header', { class: 'top' },
      h('div', { class: 'brand' }, h('img', { src: 'ui/icon.png', alt: '' }), h('b', {}, 'FileDeck'), ui.version),
      ui.menu, ui.done,
      h('div', { class: 'titles' }, ui.title, ui.count),
      h('span', { class: 'top-space' }),
      ui.selectAll, ui.random, ui.lock, ui.viewMenu, ui.select,
      ui.wideLock,
      h('a', { class: 'btn ghost small wide-only', href: '/' }, icon('back'), h('span', {}, 'HubStation'))),
    h('div', { class: 'frame' },
      ui.rail,
      h('section', { class: 'main' },
        h('div', { class: 'view-head' },
          h('div', { class: 'heading' }, ui.heading, ui.summary, ui.headMenu),
          h('div', { class: 'controls' },
            h('div', { class: 'search-box' }, icon('search'), ui.search),
            h('div', { class: 'wide-tools' },
              ui.kindPicker,
              button({ icon: 'shuffle', title: t('lib.randomVideo'), class: 'ghost small', onClick: randomVideo }),
              ui.sortPicker,
              ui.size,
              h('div', { class: 'switch' }, ui.gridButton, ui.listButton),
              ui.infoButton),
            h('div', { class: 'tool-row' }, ui.kinds, ui.sortButton, ui.layoutButton))),
        h('p', { class: 'offline-note' }, t('phone.offline')),
        ui.content),
      ui.info),
    ui.selectionBar,
  );
  // A phone turned, or a window made wider: the column and the info panel come and go.
  wideScreen.addEventListener('change', () => render());

  // The keys of the app, with a keyboard.
  addEventListener('keydown', (event) => {
    if (viewer.on) {
      viewer.key(event);
      return;
    }
    if (event.key === 'Escape') {
      if (closeLast()) return;
      if (app.selected.size) endSelection();
      return;
    }
    if (event.target.closest?.('input, textarea, select') || document.querySelector('.sheet-layer, .menu-layer, .drawer-layer')) return;
    const ids = [...app.selected];
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl && key === 'a') {
      event.preventDefault();
      select(listed().map((clip) => clip.id));
    } else if (ctrl && key === 'f') {
      event.preventDefault();
      ui.search.focus();
    } else if (ctrl && key === 'i') {
      event.preventDefault();
      ui.infoButton.click();
    } else if (event.key === 'Delete' && ids.length) {
      organizer.trash(ids, endSelection);
    } else if (!ctrl && key === 'f' && ids.length) {
      organizer.favorite(ids);
    } else if (event.key === 'F2' && ids.length === 1) {
      event.preventDefault();
      organizer.rename(app.clip(ids[0]));
    }
  });
}

/** The changes of the PC, as they happen. The browser opens the stream again by itself when cut. */
function listen() {
  events?.close();
  events = new EventSource('api/events');
  events.addEventListener('changed', () => app.refresh());
  events.addEventListener('playProgress', (event) => viewer.progress(JSON.parse(event.data)));
  events.addEventListener('hello', (event) => {
    offline(false);
    app.revision = JSON.parse(event.data).revision;
    app.catchUp();
  });
  events.addEventListener('error', () => offline(true));
}

async function start() {
  build();
  organizer = createOrganizer(app);
  viewer ||= new Viewer(app, organizer);
  listen();
  await app.refresh();
  app.catchUp();
}

async function boot() {
  let hello;
  early = fetch('api/state', { cache: 'no-store' }).catch(() => null);
  try {
    hello = (await (await fetch('api/hello', { cache: 'no-store' })).json()).value;
  } catch {
    // The PC did not answer: the device's language, as the PC's is not known.
    setLanguage(navigator.language.slice(0, 2));
    document.querySelector('#app').replaceChildren(h('p', { class: 'empty' }, t('phone.offline')));
    return;
  }
  setLanguage(hello.language);
  app.language = hello.language;
  applyTheme(hello.theme, hello.accent);
  // HubStation no longer knows this device: its own page pairs it again.
  whenUnpaired(() => location.assign('/'));
  start();
}

boot();
