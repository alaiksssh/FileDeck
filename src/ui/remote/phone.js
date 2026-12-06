// The phone page of MediaDeck: pairing, then the library as on the PC: folders, categories, tags,
// a grid of files, a viewer, and sorting one file or a selection. The state comes from the PC
// (/api/state) and is read again each time the PC says something changed (/api/events).
import {
  t, h, icon, button, api, toast, setLanguage, applyTheme, whenUnpaired, pushLayer, openSheet, row, duration, baseName, samePath,
} from './kit.js';
import { searcher } from '/shared/search.mjs';
import { categoryLook, tagColor } from '/shared/looks.mjs';
import { createOrganizer } from './organize.js';
import { Viewer } from './viewer.js';

const BATCH = 90; // Cards added at a time while scrolling down.
const LONG_PRESS = 450;

// Sorts as on the PC (library.js SORTS), without those a phone hardly needs.
const SORTS = {
  newest: ['sort.newest', (a, b) => b.date - a.date],
  oldest: ['sort.oldest', (a, b) => a.date - b.date],
  name: ['sort.name', (a, b) => (a.title || a.name).localeCompare(b.title || b.name, undefined, { numeric: true, sensitivity: 'base' })],
  largest: ['sort.largest', (a, b) => b.size - a.size],
  longest: ['sort.longest', (a, b) => (b.duration || 0) - (a.duration || 0)],
};
const KINDS = { all: 'lib.all', video: 'phone.videos', image: 'phone.pictures' };

// The keys keep the old name of the app, so a phone keeps its choices made before the rename.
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

const listeners = new Set();

const app = {
  raw: null,
  view: { type: 'all' },
  kind: KINDS[remember('kind', 'all')] ? remember('kind', 'all') : 'all',
  sort: SORTS[remember('sort', 'newest')] ? remember('sort', 'newest') : 'newest',
  query: '',
  selecting: false,
  selected: new Set(),
  language: null,

  clip(id) {
    return this.byId?.get(id) || null;
  },

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  async refresh() {
    try {
      const response = await fetch('/api/state', { cache: 'no-store' });
      if (response.status === 401) {
        showPairing();
        return;
      }
      const { value } = await response.json();
      receive(value);
    } catch {
      offline(true);
    }
  },

  closedViewer(id) {
    document.querySelector(`.card[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  },
};

let organizer;
let viewer;
let events = null;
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
  applyTheme(raw.theme, raw.accent);
  for (const id of [...app.selected]) if (!app.byId.has(id)) app.selected.delete(id);
  // Every file chosen left (moved, binned, locked): the choice ends with them.
  if (app.selecting && !app.selected.size) endSelection();
  if (!viewExists(app.view)) app.view = { type: 'all' };
  render();
  viewer.update();
  for (const fn of listeners) fn();
}

const hiddenClip = (clip) => clip.hidden || clip.inHidden;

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
  if (view.type === 'locked') return raw.privacy?.unlocked;
  return true;
}

/** The files of a view, before the kind, the search and the sort. */
function clipsOf(view) {
  const all = app.raw.clips;
  if (view.type === 'hidden') return all.filter(hiddenClip);
  const shown = all.filter((clip) => !hiddenClip(clip));
  switch (view.type) {
    case 'favorites': return shown.filter((clip) => clip.favorite);
    case 'new': return shown.filter((clip) => clip.isNew);
    case 'locked': return all.filter((clip) => clip.locked || clip.inLocked);
    case 'folder': return shown.filter((clip) => samePath(clip.dir, view.path));
    case 'category': return shown.filter((clip) => clip.category === view.name);
    case 'tag': return shown.filter((clip) => clip.tags.includes(view.name));
    default: return shown;
  }
}

function listed() {
  const test = searcher(app.query);
  return clipsOf(app.view)
    .filter((clip) => app.kind === 'all' || clip.kind === app.kind)
    .filter(test)
    .sort(SORTS[app.sort][1]);
}

function titleOf(view) {
  switch (view.type) {
    case 'favorites': return t('lib.favorites');
    case 'new': return t('lib.new');
    case 'hidden': return t('privacy.hiddenRow');
    case 'locked': return t('privacy.lockedRow');
    case 'folder': return findNode(app.raw.tree, view.path)?.name || baseName(view.path);
    case 'category': return view.name;
    case 'tag': return `#${view.name}`;
    default: return t('lib.allMedia');
  }
}

/**
 * Another view. Into a folder from its parent, the back button of the phone goes back up; from the
 * drawer, it replaces the view.
 */
function goTo(view, { push = false } = {}) {
  const before = app.view;
  app.view = view;
  app.query = '';
  ui.search.value = '';
  endSelection();
  if (push) {
    pushLayer(() => {
      app.view = viewExists(before) ? before : { type: 'all' };
      render();
    });
  }
  render();
  ui.content.scrollTop = 0;
}

function render() {
  if (!app.raw) return;
  renderTop();
  renderContent();
  renderSelectionBar();
}

function renderTop() {
  const files = listed();
  ui.title.textContent = app.selecting ? t('lib.selected', { count: app.selected.size }) : titleOf(app.view);
  ui.count.textContent = app.selecting ? '' : t('lib.fileCount', { count: files.length });
  ui.menu.hidden = app.selecting;
  ui.done.hidden = !app.selecting;
  ui.viewMenu.hidden = app.selecting || !['folder', 'category', 'tag'].includes(app.view.type);
  ui.select.hidden = app.selecting;
  ui.random.hidden = app.selecting;
  ui.selectAll.hidden = !app.selecting;
  for (const chip of ui.kinds.children) chip.classList.toggle('on', chip.dataset.kind === app.kind);
  ui.sort.querySelector('span').textContent = t(SORTS[app.sort][0]);
  ui.lock.hidden = !app.raw.privacy?.pin;
  ui.lock.replaceChildren(icon(app.raw.privacy?.unlocked ? 'lockOpen' : 'lock'));
  ui.lock.classList.toggle('on', Boolean(app.raw.privacy?.unlocked));
  ui.lock.setAttribute('aria-label', app.raw.privacy?.unlocked ? t('privacy.lockAgainTitle') : t('privacy.unlockTitle'));
}

let observer = null;

function renderContent() {
  const files = listed();
  const scroll = ui.content.scrollTop;
  observer?.disconnect();
  const parts = [];

  if (app.view.type === 'folder') {
    const node = findNode(app.raw.tree, app.view.path);
    const path = trail(app.view.path);
    parts.push(h('nav', { class: 'crumbs', 'aria-label': t('lib.folders') }, ...path.map((step, i) => [
      i > 0 && icon('next'),
      h('button', { type: 'button', class: i === path.length - 1 ? 'here' : '', onClick: () => i < path.length - 1 && goTo({ type: 'folder', path: step.path }) }, step.name),
    ])));
    const children = (node?.children || []).filter((child) => !child.hidden);
    if (children.length) {
      parts.push(h('div', { class: 'subfolders' }, ...children.map((child) => {
        const count = app.raw.clips.filter((clip) => !hiddenClip(clip) && samePath(clip.dir, child.path)).length;
        return h('button', {
          type: 'button',
          class: 'subfolder',
          'data-folder': child.path,
          // Not while choosing files: the choice belongs to this folder.
          onClick: () => !app.selecting && goTo({ type: 'folder', path: child.path }, { push: true }),
        }, icon(child.locked ? 'lock' : 'folder'), h('span', {}, child.name), count > 0 && h('small', {}, String(count)));
      })));
    }
  }

  if (!files.length) {
    let text = t('lib.nothing');
    if (!app.raw.scanned) text = t('lib.reading');
    else if (app.query) text = t('lib.nothingFor', { query: app.query });
    else if (app.view.type === 'folder') text = t('lib.emptyFolder');
    else if (!app.raw.clips.length) text = t('lib.noMedia');
    parts.push(h('p', { class: 'empty' }, text));
    ui.content.replaceChildren(...parts);
    return;
  }

  const grid = h('div', { class: 'grid' });
  parts.push(grid);
  ui.content.replaceChildren(...parts);
  const order = files.map((clip) => clip.id);
  let shown = 0;
  const more = () => {
    const next = files.slice(shown, shown + BATCH);
    shown += next.length;
    grid.append(...next.map((clip) => card(clip, order)));
    if (shown < files.length) {
      const sentinel = h('div', { class: 'sentinel' });
      grid.append(sentinel);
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
  while (shown < files.length && grid.scrollHeight < scroll + ui.content.clientHeight) {
    grid.querySelector('.sentinel')?.remove();
    observer?.disconnect();
    more();
  }
  ui.content.scrollTop = scroll;
}

const thumbSrc = (clip) => `/thumb/${clip.id}?${clip.key}${clip.thumb === null || clip.thumb === undefined ? '' : `-${clip.thumb}`}`;

const openable = (clip) => Boolean(clip.key) && !clip.busy && !(clip.broken && clip.kind !== 'image');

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

function card(clip, order) {
  const ready = openable(clip);
  const picture = ready
    ? h('img', {
      src: thumbSrc(clip),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      onError: (event) => event.target.replaceWith(h('span', { class: 'no-thumb' }, icon(clip.kind === 'video' ? 'film' : 'image'))),
    })
    : h('span', { class: 'no-thumb' }, icon(clip.busy ? 'refresh' : 'warning'));
  const look = clip.category ? categoryLook(app.raw, clip.category) : null;
  const el = h('button', {
    type: 'button',
    class: `card ${app.selected.has(clip.id) ? 'selected' : ''}`,
    'data-id': clip.id,
    'aria-pressed': app.selecting ? String(app.selected.has(clip.id)) : null,
  },
  picture,
  h('span', { class: 'card-badges' },
    clip.favorite && h('span', { class: 'badge liked' }, icon('heartOn')),
    clip.isNew && h('span', { class: 'badge new' }, t('lib.newBadge')),
    clip.locked && h('span', { class: 'badge' }, icon('lock')),
    clip.hidden && h('span', { class: 'badge' }, icon('eyeSlash'))),
  clip.kind === 'video' && clip.duration > 0 && h('span', { class: 'card-time' }, duration(clip.duration)),
  h('span', { class: 'card-name' },
    look && h('span', { class: `card-dot look-${look.color}` }),
    h('span', { class: 'card-title' }, clip.title || clip.name)),
  h('span', { class: 'card-check' }, icon('tick')));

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
      if (!app.selecting) startSelection();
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
    if (app.selecting) toggle(clip.id);
    else if (ready) viewer.open(clip.id, order);
  });
  return el;
}

function toggle(id) {
  if (app.selected.has(id)) app.selected.delete(id);
  else app.selected.add(id);
  const el = ui.content.querySelector(`.card[data-id="${id}"]`);
  el?.classList.toggle('selected', app.selected.has(id));
  el?.setAttribute('aria-pressed', String(app.selected.has(id)));
  if (!app.selected.size) endSelection();
  else {
    renderTop();
    renderSelectionBar();
  }
}

let closeSelection = null;

function startSelection() {
  app.selecting = true;
  document.body.classList.add('selecting');
  // The back button of the phone ends the choice.
  closeSelection = pushLayer(() => {
    closeSelection = null;
    endSelection();
  });
  render();
}

function endSelection() {
  if (!app.selecting) return;
  app.selecting = false;
  app.selected.clear();
  document.body.classList.remove('selecting');
  const close = closeSelection;
  closeSelection = null;
  close?.();
  render();
}

function renderSelectionBar() {
  ui.selectionBar.hidden = !app.selecting;
  for (const el of ui.selectionBar.querySelectorAll('button')) el.disabled = !app.selected.size;
}

/** The left drawer: the views, the folders of the library, the categories and the tags. */
function openDrawer() {
  const { raw } = app;
  const count = (list) => h('small', {}, String(list.length));
  const entry = (view, iconName, label, list, extra = {}) => h('button', {
    type: 'button',
    class: `drawer-row ${JSON.stringify(view) === JSON.stringify(app.view) ? 'on' : ''} ${extra.class || ''}`,
    onClick: () => {
      close();
      goTo(view);
    },
  }, icon(iconName), h('span', {}, label), list && count(list));
  const shown = raw.clips.filter((clip) => !hiddenClip(clip));
  const hidden = raw.clips.filter(hiddenClip);
  const locked = raw.clips.filter((clip) => clip.locked || clip.inLocked);
  const tags = [...new Set([...raw.tags, ...raw.clips.flatMap((clip) => clip.tags)])].sort((a, b) => a.localeCompare(b));
  const heading = (label, onAdd) => h('div', { class: 'drawer-heading' }, h('h3', {}, label),
    onAdd && button({ icon: 'plus', title: label, class: 'ghost small', onClick: onAdd }));

  const panel = h('nav', { class: 'drawer', 'aria-label': t('lib.folders') },
    h('div', { class: 'drawer-head' }, h('img', { src: '/ui/icon.png', alt: '' }), h('b', {}, 'MediaDeck')),
    entry({ type: 'all' }, 'grid', t('lib.allMedia'), shown),
    entry({ type: 'favorites' }, 'heart', t('lib.favorites'), shown.filter((clip) => clip.favorite)),
    shown.some((clip) => clip.isNew) && entry({ type: 'new' }, 'sparkle', t('lib.new'), shown.filter((clip) => clip.isNew)),
    hidden.length > 0 && entry({ type: 'hidden' }, 'eyeSlash', t('privacy.hiddenRow'), hidden),
    raw.privacy?.unlocked && locked.length > 0 && entry({ type: 'locked' }, 'lockOpen', t('privacy.lockedRow'), locked),
    heading(t('lib.folders')),
    ...raw.tree.map((root) => entry({ type: 'folder', path: root.path }, root.online === false ? 'warning' : 'drive', root.name, null)),
    heading(t('lib.categories'), () => {
      close();
      organizer.newLabel('category');
    }),
    ...raw.categories.map((name) => {
      const look = categoryLook(raw, name);
      return entry({ type: 'category', name }, look.icon, name, shown.filter((clip) => clip.category === name), { class: `look-${look.color}` });
    }),
    heading(t('lib.tags'), () => {
      close();
      organizer.newLabel('tag');
    }),
    ...tags.map((tag) => entry({ type: 'tag', name: tag }, 'tag', `#${tag}`, shown.filter((clip) => clip.tags.includes(tag)),
      { class: `look-${tagColor(raw, tag) || 'none'}` })),
    h('div', { class: 'drawer-foot' },
      h('small', {}, t('phone.version', { version: raw.version })),
      button({ icon: 'close', label: t('phone.unpair'), class: 'ghost small', onClick: unpair })),
  );
  const layer = h('div', { class: 'drawer-layer' }, h('div', { class: 'sheet-dim', onClick: () => close() }), panel);
  document.body.append(layer);
  requestAnimationFrame(() => layer.classList.add('open'));
  const close = pushLayer(() => layer.remove());
}

async function unpair() {
  const { ok } = await api('unpair');
  if (ok) showPairing();
}

/** The menu of the folder, category or tag shown. */
function viewMenu() {
  const { view } = app;
  if (view.type === 'folder') {
    const node = findNode(app.raw.tree, view.path);
    if (!node) return;
    organizer.folderMenu(node, {
      isRoot: app.raw.tree.some((root) => samePath(root.path, node.path)),
      onRenamed: (dir) => {
        app.view = { type: 'folder', path: dir };
        render();
      },
    });
  } else {
    organizer.labelMenu(view.type, view.name, {
      onGone: () => goTo({ type: 'all' }),
      onRenamed: (name) => {
        app.view = { type: view.type, name };
        render();
      },
    });
  }
}

function openSort() {
  const sheet = openSheet({ title: t('lib.sort') });
  sheet.body.append(...Object.entries(SORTS).map(([id, [label]]) => row({
    label: t(label),
    after: app.sort === id ? icon('tick') : null,
    onClick: () => {
      app.sort = id;
      store('sort', id);
      sheet.close();
      render();
    },
  })));
}

function build() {
  ui.title = h('h1', {});
  ui.count = h('small', {});
  ui.menu = button({ icon: 'list', title: t('lib.folders'), class: 'ghost', onClick: openDrawer });
  ui.done = button({ icon: 'close', title: t('lib.deselect'), class: 'ghost', onClick: endSelection });
  ui.lock = button({
    icon: 'lock',
    title: t('privacy.unlockTitle'),
    class: 'ghost lock',
    onClick: () => (app.raw.privacy?.unlocked ? organizer.lock() : organizer.unlock()),
  });
  ui.random = button({ icon: 'shuffle', title: t('lib.randomVideo'), class: 'ghost', onClick: randomVideo });
  ui.viewMenu = button({ icon: 'more', title: t('phone.more'), class: 'ghost', onClick: viewMenu });
  ui.select = button({ icon: 'check', title: t('phone.select'), class: 'ghost', onClick: startSelection });
  ui.selectAll = button({
    label: t('phone.selectAll'),
    class: 'ghost small',
    onClick: () => {
      for (const clip of listed()) app.selected.add(clip.id);
      render();
    },
  });
  ui.search = h('input', {
    class: 'field search',
    type: 'search',
    placeholder: t('lib.searchHint'),
    'aria-label': t('lib.find'),
    enterkeyhint: 'search',
    onInput: () => {
      app.query = ui.search.value;
      renderTop();
      renderContent();
    },
  });
  ui.kinds = h('div', { class: 'chips', role: 'radiogroup' }, ...Object.entries(KINDS).map(([id, label]) => h('button', {
    type: 'button',
    class: 'chip',
    role: 'radio',
    'data-kind': id,
    onClick: () => {
      app.kind = id;
      store('kind', id);
      render();
    },
  }, t(label))));
  ui.sort = h('button', { type: 'button', class: 'btn ghost small sort', 'aria-label': t('lib.sort'), onClick: openSort }, icon('sort'), h('span', {}));
  ui.content = h('main', { class: 'content' });
  const ids = () => [...app.selected];
  ui.selectionBar = h('footer', { class: 'selection-bar', hidden: true },
    button({ icon: 'heart', label: t('phone.favorite'), class: 'ghost', onClick: () => organizer.favorite(ids()) }),
    button({ icon: 'category', label: t('info.category'), class: 'ghost', onClick: () => organizer.category(ids()) }),
    button({ icon: 'tag', label: t('lib.tags'), class: 'ghost', onClick: () => organizer.tags(ids()) }),
    button({ icon: 'folder', label: t('phone.move'), class: 'ghost', onClick: () => organizer.move(ids(), { onDone: endSelection }) }),
    button({ icon: 'more', label: t('phone.more'), class: 'ghost', onClick: () => organizer.more(ids(), { onGone: endSelection }) }));

  document.querySelector('#app').replaceChildren(
    h('header', { class: 'top' },
      ui.menu, ui.done,
      h('div', { class: 'titles' }, ui.title, ui.count),
      ui.selectAll, ui.random, ui.lock, ui.viewMenu, ui.select),
    h('div', { class: 'tools' }, ui.search, h('div', { class: 'tool-row' }, ui.kinds, ui.sort)),
    h('p', { class: 'offline-note' }, t('phone.offline')),
    ui.content,
    ui.selectionBar,
  );
}

/** The changes of the PC, as they happen. The browser opens the stream again by itself when cut. */
function listen() {
  events?.close();
  events = new EventSource('/api/events');
  events.addEventListener('changed', () => app.refresh());
  events.addEventListener('playProgress', (event) => viewer.progress(JSON.parse(event.data)));
  events.addEventListener('open', () => app.refresh());
  events.addEventListener('error', () => offline(true));
}

async function start() {
  build();
  organizer = createOrganizer(app);
  viewer ||= new Viewer(app, organizer);
  await app.refresh();
  listen();
}

/** The first visit, or a phone the PC no longer knows: the code shown in the settings of the PC. */
function showPairing() {
  events?.close();
  events = null;
  const input = h('input', {
    class: 'field code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]*',
    placeholder: '000000', 'aria-label': t('remote.code'),
  });
  const note = h('p', { class: 'pair-note', role: 'alert' });
  const submit = async (event) => {
    event.preventDefault();
    const code = input.value.replace(/\D/g, '');
    if (code.length !== 6) return;
    const { ok, error } = await api('pair', { code });
    if (!ok) {
      note.textContent = error;
      input.select();
      return;
    }
    toast(t('phone.paired'));
    start();
  };
  document.querySelector('#app').replaceChildren(h('form', { class: 'pairing', onSubmit: submit },
    h('img', { src: '/ui/icon.png', alt: '' }),
    h('h1', {}, t('phone.pairTitle')),
    h('p', {}, t('phone.pairText')),
    input,
    note,
    h('button', { type: 'submit', class: 'btn primary' }, t('phone.pair'))));
  input.focus();
}

async function boot() {
  let hello;
  try {
    hello = (await (await fetch('/api/hello', { cache: 'no-store' })).json()).value;
  } catch {
    // The PC did not answer: the phone's language, as the PC's is not known.
    setLanguage(navigator.language.slice(0, 2));
    document.querySelector('#app').replaceChildren(h('p', { class: 'empty' }, t('phone.offline')));
    return;
  }
  setLanguage(hello.language);
  app.language = hello.language;
  applyTheme(hello.theme, hello.accent);
  whenUnpaired(showPairing);
  if (hello.paired) start();
  else showPairing();
}

boot();
