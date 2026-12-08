import { h, icon, button, slider, call, remember, store, toast } from './dom.js';
import { openSettings, askText, confirmAction } from './dialogs.js';
import { dropdown, showMenu } from './menu.js';
import * as format from './format.js';
import { searcher, plain } from '/shared/search.mjs';
import { openStorage } from './storage.js';
import { actionOf, hintOf } from './keys.js';
import { compressible } from '/shared/storage.mjs';
import { categoryColor, categoryIcon, tagColor, openLook, pickCategory } from './categories.js';
import { moveBefore } from '/shared/looks.mjs';
import { startDrag } from './dragDrop.js';
import { t, language } from './i18n.js';
import { shuffled } from '/shared/playback.mjs';
import { Preview } from './preview.js';
import { listHead, listRow, folderRow, infoPanel, thumbSrc, viewable, usable, kindIcon, kindName } from './clipViews.js';
import { editable as textual, officeKind } from '/shared/fileTypes.mjs';
import { openPalette } from './palette.js';
import { lockFiles, setFolder, unlock, lockAgain } from './privacy.js';

/** A video the editor can open: whole, read, and not being written. */
const editable = (clip) => clip.kind === 'video' && !clip.busy && !clip.broken && Boolean(clip.key);
// Pictures open in the picture editor (1.9.0), with the same key as the video editor.
const retouchable = (clip) => clip.kind === 'image' && !clip.busy && Boolean(clip.key);

/** What a dragged file can be dropped on. */
const CLIP_TARGETS = '.rail .folder-node, .subfolders .subfolder, .dir-row, .rail .game.category, .rail .tags .tag, .rail .game.favorites';
// Files drawn at once; more come as the page is scrolled down. A whole disk holds tens of thousands.
const PAGE = 300;
/** Whether a text editor file is one: a document of the editor, not a video. */
const isOffice = (clip) => clip.kind === 'file' && Boolean(officeKind(clip.ext)) && !clip.busy && Boolean(clip.key);
const isPdf = (clip) => clip.kind === 'file' && /^pdf$/i.test(clip.ext || '') && !clip.busy && Boolean(clip.key);
const isText = (clip) => clip.kind === 'file' && textual(clip.ext) && !clip.busy && Boolean(clip.key);
/** The same folder, written with or without a closing backslash. */
const sameDir = (a, b) => lower(a).replace(/\\+$/, '') === lower(b).replace(/\\+$/, '');

const VIEWS = [
  { id: 'all', label: t('lib.all'), title: t('lib.allMedia'), match: () => true },
  { id: 'favorites', label: t('lib.favorites'), match: (clip) => clip.favorite },
  { id: 'new', label: t('lib.new'), match: (clip) => clip.isNew },
];

const folderOf = (clip) => clip.dir || '';
const lower = (dir) => String(dir).toLowerCase();
/** Whether `file` lies in `dir` or one of its folders. */
const within = (file, dir) => lower(file).startsWith(`${lower(dir).replace(/\\$/, '')}\\`);
const nameOf = (dir) => String(dir).split(/[\\/]/).filter(Boolean).at(-1) || dir;
const compare = (a, b) => a.localeCompare(b, language, { numeric: true, sensitivity: 'base' });

const SORTS = {
  newest: [t('sort.newest'), (a, b) => b.date - a.date],
  oldest: [t('sort.oldest'), (a, b) => a.date - b.date],
  name: [t('sort.name'), (a, b) => compare(format.title(a), format.title(b))],
  folder: [t('sort.folder'), (a, b) => compare(folderOf(a), folderOf(b)) || compare(format.title(a), format.title(b))],
  largest: [t('sort.largest'), (a, b) => b.size - a.size],
  longest: [t('sort.longest'), (a, b) => b.duration - a.duration],
  shortest: [t('sort.shortest'), (a, b) => a.duration - b.duration],
  favorites: [t('sort.favorites'), (a, b) => b.favorite - a.favorite || b.date - a.date],
  // The order the user dragged (matching() applies it); files not placed yet follow, newest first.
  manual: [t('sort.manual'), (a, b) => b.date - a.date],
};

const KINDS = {
  any: [t('kind.any'), 'stack', () => true],
  video: [t('kind.video'), 'film', (clip) => clip.kind === 'video'],
  image: [t('kind.image'), 'image', (clip) => clip.kind === 'image'],
  file: [t('kind.file'), 'file', (clip) => clip.kind === 'file'],
};

/** The icon of "Ouvrir": play, a picture, or the program of another file. */
const openIcon = (clip) => ({ video: 'play', image: 'image' })[clip.kind] || 'openWith';

const NO_FILTER = { view: 'all', folder: null, categories: [], tags: [], kind: 'any', query: '' };
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
/** Adds a value that is not there, removes one that is. */
const toggle = (list, value) => (list.some((item) => sameName(item, value))
  ? list.filter((item) => !sameName(item, value))
  : [...list, value]);
/** Ctrl, or Cmd, adds to what is selected instead of replacing it. */
const adds = (event) => event.ctrlKey || event.metaKey;

const PREVIEW_DELAY = 350;
const CARD_TAGS = 3;

/** Every folder of the tree, depth first, with its depth. */
function flatten(nodes, depth = 0, out = []) {
  for (const node of nodes) {
    out.push({ node, depth });
    flatten(node.children, depth + 1, out);
  }
  return out;
}

export class Library {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.filter = { ...NO_FILTER };
    this.sort = remember('sort', 'newest');
    if (!SORTS[this.sort]) this.sort = 'newest';
    this.selected = new Set();
    this.cards = new Map();
    this.built = new Map();
    this.shown = null;
    this.visible = [];
    // Folders of the tree opened by the user. Roots are open unless closed.
    this.opened = new Set(remember('openFolders', []));
    this.closedRoots = new Set(remember('closedRoots', []));
    // Grid of cards or list of rows, and the info panel on the right: kept for the next start.
    this.layout = remember('layout', 'grid') === 'list' ? 'list' : 'grid';
    this.infoOpen = Boolean(remember('infoPanel', true));
    this.anchor = null;
    // Where the pointer is, so that a menu opened from the keyboard appears there.
    this.pointer = null;
    addEventListener('pointermove', (event) => { this.pointer = { x: event.clientX, y: event.clientY }; });
    document.documentElement.addEventListener('pointerleave', () => { this.pointer = null; });
    this.build();
    app.subscribe(() => this.render());
  }

  build() {
    this.search = h('input', {
      class: 'field',
      type: 'search',
      placeholder: t('lib.searchHint'),
      title: t('lib.searchTitle'),
      spellcheck: 'false',
      onInput: () => {
        this.filter.query = this.search.value;
        this.limit = PAGE;
        this.render();
        this.content.scrollTop = 0;
        this.suggestTags();
      },
      onKeydown: (event) => this.suggestKey(event),
      onBlur: () => this.hideSuggestions(),
      onClick: () => this.suggestTags(),
    });
    this.suggestions = h('div', { class: 'suggest', role: 'listbox', hidden: true });
    this.suggestion = null;
    this.clearSearch = button({
      icon: 'close',
      title: t('lib.clearSearch'),
      class: 'ghost clear',
      hidden: true,
      onClick: () => this.setQuery(''),
    });
    this.kindFilter = dropdown({
      class: 'kind-filter',
      title: t('lib.kindFilter'),
      value: 'any',
      options: Object.entries(KINDS).map(([value, [label, symbol]]) => ({ value, label, icon: symbol })),
      onChange: (kind) => this.setFilter({ kind }),
    });

    const sort = this.sortPicker = dropdown({
      class: 'sort',
      title: t('lib.sort'),
      value: this.sort,
      options: Object.entries(SORTS).map(([value, [label]]) => ({ value, label })),
      onChange: (value) => {
        this.sort = value;
        store('sort', value);
        this.render();
      },
    });

    // In "Ordre perso", the padlock of the order beside the sort (the same as the folders').
    this.orderLock = button({
      icon: 'lockOpen',
      class: 'ghost order-lock',
      hidden: true,
      onClick: () => call('lockFolderOrder', !this.app.state.foldersLocked),
    });

    const cardSize = remember('cardSize', 250);
    const size = slider({
      class: 'size',
      min: 160, max: 440, step: 10,
      title: t('lib.cardSize'),
      value: cardSize,
      onInput: (value) => {
        this.content.style.setProperty('--card', `${value}px`);
        store('cardSize', value);
      },
    });

    this.railTop = h('div', { class: 'rail-top' });
    this.railBody = h('div', { class: 'rail-body' });
    this.rail = h('aside', { class: 'rail' }, this.railTop, this.railBody);
    this.heading = h('h1');
    this.summary = h('span');
    this.subfolders = h('div', { class: 'subfolders', hidden: true });
    this.content = h('div', {
      class: 'content',
      style: { '--card': `${cardSize}px` },
      onClick: (event) => {
        if (!event.target.closest('.card, .list-row')) this.select([]);
      },
      // The page of a folder, or of all the files, is a folder on disk. A category is not.
      onContextmenu: (event) => {
        if (event.target.closest('.card, .list-row, .subfolder')) return;
        event.preventDefault();
        const dir = this.pageFolder();
        if (dir) this.folderMenu(dir, event);
      },
    });
    this.watchFileDrops();
    this.info = h('aside', { class: 'info-panel', hidden: !this.infoOpen, 'aria-label': t('info.title') });
    // A tab at the edge of the panel folds it away, and brings it back from the edge of the window.
    this.infoTab = h('button', { class: 'side-tab', onClick: () => this.toggleInfo() }, icon('next'));
    this.sizeSlider = size;
    this.layoutButtons = {
      grid: button({ icon: 'grid', title: t('lib.gridView'), class: 'ghost', onClick: () => this.setLayout('grid') }),
      list: button({ icon: 'list', title: t('lib.listView'), class: 'ghost', onClick: () => this.setLayout('list') }),
    };
    this.infoButton = button({ icon: 'info', title: t('info.toggleKey'), class: 'ghost', onClick: () => this.toggleInfo() });
    this.bar = h('div', { class: 'selection', hidden: true });
    // What a folder offers, as the file manager of a server panel: a new file, a new folder, files sent in.
    this.folderActions = h('div', { class: 'folder-actions', hidden: true },
      button({ icon: 'filePlus', title: t('files.newFile'), class: 'ghost', onClick: () => this.newFile(this.pageFolder()) }),
      button({ icon: 'folderPlus', title: t('folders.new'), class: 'ghost', onClick: () => this.newFolder(this.pageFolder()) }),
      button({ icon: 'upload', title: t('files.send'), class: 'ghost', onClick: () => this.sendFiles(this.pageFolder()) }));
    this.limit = PAGE;
    // The end of the page: once in sight, the next files are drawn.
    this.moreMark = h('div', { class: 'more-files' }, t('lib.loadingMore'));
    this.moreWatch = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting) || this.visible.length <= this.limit) return;
      this.limit += PAGE;
      this.renderContent();
    }, { root: this.content, rootMargin: '900px' });
    this.moreWatch.observe(this.moreMark);
    const version = h('small', { class: 'version' });
    this.app.subscribe(() => {
      version.textContent = this.app.state.version ? `v${this.app.state.version}` : '';
    });

    this.root.replaceChildren(
      h('header', { class: 'topbar drag-region' },
        h('div', { class: 'brand' }, h('img', { src: 'icon.png', alt: '' }), 'FileDeck', version),
        h('div', { class: 'spacer' }),
        button({ icon: 'search', title: t('palette.button'), class: 'ghost palette-open', onClick: () => openPalette(this.app) }),
        button({ icon: 'drive', title: t('storage.title'), class: 'ghost', onClick: () => openStorage(this.app) }),
        button({ icon: 'refresh', title: t('lib.refresh'), class: 'ghost', onClick: () => call('rescan') }),
        button({ icon: 'gear', title: t('settings.title'), class: 'ghost', onClick: () => openSettings(this.app) })),
      this.rail,
      h('main', { class: 'main' },
        h('div', { class: 'view-head' },
          h('div', { class: 'view-title' }, this.heading, this.summary),
          this.folderActions,
          h('div', { class: 'search' }, icon('search'), this.search, this.clearSearch, this.suggestions),
          this.kindFilter,
          button({ icon: 'shuffle', title: t('lib.randomVideo'), class: 'ghost random', onClick: () => this.openRandomVideo() }),
          sort,
          this.orderLock,
          size,
          h('div', { class: 'segmented' }, this.layoutButtons.grid, this.layoutButtons.list),
          this.infoButton),
        h('div', { class: 'main-body' }, h('div', { class: 'content-wrap' }, this.subfolders, this.content), this.infoTab, this.info)),
      this.bar,
    );
    this.paintLayout();
  }

  /** "favorites", "new" or "all", alone. */
  showView(id) {
    this.clearInputs();
    this.setFilter({ ...NO_FILTER, view: id });
  }

  setSort(value) {
    if (!SORTS[value] || value === this.sort) return;
    this.sort = value;
    store('sort', value);
    this.sortPicker.value = value;
    this.render();
  }

  setLayout(layout) {
    if (layout === this.layout) return;
    this.layout = layout;
    store('layout', layout);
    this.shown = null;
    this.limit = PAGE;
    this.paintLayout();
    this.render();
  }

  toggleInfo() {
    this.infoOpen = !this.infoOpen;
    store('infoPanel', this.infoOpen);
    this.info.hidden = !this.infoOpen;
    this.paintLayout();
    this.renderInfo();
  }

  paintLayout() {
    this.content.classList.toggle('as-list', this.layout === 'list');
    this.sizeSlider.hidden = this.layout === 'list';
    for (const [id, el] of Object.entries(this.layoutButtons)) el.classList.toggle('active', id === this.layout);
    this.infoButton.classList.toggle('active', this.infoOpen);
    this.infoTab.classList.toggle('open', this.infoOpen);
    this.infoTab.dataset.tip = t(this.infoOpen ? 'info.fold' : 'info.unfold');
  }

  /** Read only while the panel is open: closed, it costs nothing. */
  renderInfo() {
    if (!this.infoOpen) return;
    const clips = this.selection();
    const key = JSON.stringify(clips);
    if (key === this.infoShown) return;
    this.infoShown = key;
    this.info.replaceChildren(...infoPanel(this.app, clips).filter(Boolean));
  }

  matching() {
    const { view, folder, categories, tags, kind, query } = this.filter;
    const inView = VIEWS.find((v) => v.id === view).match;
    const found = searcher(query, format.title);
    const [, , wanted] = KINDS[kind];
    const alone = this.explorer;
    return this.app.state.clips.filter((clip) => {
      if (!inView(clip) || !wanted(clip)) return false;
      // The list of a folder holds its own files only: its folders are lines of their own.
      if (folder && (alone ? !sameDir(clip.dir, folder) : !within(clip.path, folder))) return false;
      if (categories.length && !categories.includes(clip.category)) return false;
      if (tags.length && !tags.some((tag) => clip.tags.includes(tag))) return false;
      return found(clip);
    }).sort(this.sortOf());
  }

  /** How the files are sorted; "Ordre perso" puts first, in their order, the files the user placed. */
  sortOf() {
    const [, by] = SORTS[this.sort];
    if (this.sort !== 'manual') return by;
    const rank = new Map((this.app.state.fileOrder?.[this.orderKey()] || []).map((id, i) => [id, i]));
    return (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || by(a, b);
  }

  paintOrderLock() {
    const locked = Boolean(this.app.state.foldersLocked);
    const lock = this.orderLock;
    lock.hidden = this.sort !== 'manual';
    lock.classList.toggle('on', locked);
    lock.replaceChildren(icon(locked ? 'lock' : 'lockOpen'));
    const tip = locked ? t('folders.unlockOrder') : `${t('folders.lockOrder')}\n${t('lib.dragToOrder')}`;
    lock.dataset.tip = tip;
    lock.setAttribute('aria-label', tip);
    lock.setAttribute('aria-pressed', String(locked));
  }

  /** Each folder keeps its own order; outside folders, each view (all files, favourites...) has one. */
  orderKey() {
    // Without its last backslash, as the phone page writes it: a drive is "d:", not "d:\".
    return this.filter.folder ? `dir:${lower(this.filter.folder).replace(/[\\/]+$/, '')}` : `view:${this.filter.view}`;
  }

  /** Whether files dragged onto files take their place: "Ordre perso", order not locked. */
  get ordering() {
    return this.sort === 'manual' && !this.app.state.foldersLocked;
  }

  /** The dragged files go just before the file they were dropped on, or just after it past its middle. */
  placeFiles(ids, target, up) {
    if (ids.includes(target.dataset.id)) return;
    const box = target.getBoundingClientRect();
    // Cards flow along the line, rows of the list down the page.
    const after = target.classList.contains('card') ? up.clientX > box.left + box.width / 2 : up.clientY > box.top + box.height / 2;
    const order = this.visible.map((clip) => clip.id).filter((id) => !ids.includes(id));
    const at = order.indexOf(target.dataset.id) + (after ? 1 : 0);
    const moved = this.visible.map((clip) => clip.id).filter((id) => ids.includes(id));
    call('orderFiles', this.orderKey(), [...order.slice(0, at), ...moved, ...order.slice(at)]);
  }

  /** A real folder: its files and those of its folders. */
  openDir(dir) {
    this.clearInputs();
    this.setFilter({ ...NO_FILTER, folder: dir });
  }

  /** A category: all its files, wherever they are. With Ctrl, categories add up. */
  openCategory(name, event = {}) {
    const { categories } = this.filter;
    if (adds(event)) {
      this.setFilter({ view: 'all', categories: toggle(categories, name) });
      return;
    }
    const only = categories.length === 1 && categories[0] === name;
    this.clearInputs();
    this.setFilter({ ...NO_FILTER, categories: only ? [] : [name] });
  }

  /** A tag is a quick search: all its files, wherever they are. With Ctrl, tags add up. */
  chooseTag(name, event = {}) {
    const { tags } = this.filter;
    if (adds(event)) {
      this.setFilter({ tags: toggle(tags, name) });
      return;
    }
    const only = tags.length === 1 && tags[0] === name;
    this.clearInputs();
    this.setFilter({ ...NO_FILTER, tags: only ? [] : [name] });
  }

  clearInputs() {
    this.search.value = '';
    this.kindFilter.value = 'any';
  }

  /** After a "#", the tags that start with or contain what follows it. */
  suggestTags() {
    const { value } = this.search;
    const caret = this.search.selectionStart ?? value.length;
    const word = /(^|\s)#([^\s#]*)$/.exec(value.slice(0, caret));
    if (!word) {
      this.hideSuggestions();
      return;
    }
    const typed = plain(word[2]);
    const counts = new Map();
    for (const clip of this.app.state.clips) for (const tag of clip.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
    const items = [...counts]
      .filter(([tag]) => plain(tag).includes(typed))
      .sort(([a, x], [b, y]) => plain(b).startsWith(typed) - plain(a).startsWith(typed) || y - x || a.localeCompare(b, language))
      .slice(0, 8);
    if (!items.length) {
      this.hideSuggestions();
      return;
    }
    const index = Math.min(this.suggestion?.index ?? 0, items.length - 1);
    this.suggestion = { start: caret - word[2].length - 1, end: caret, items, index };
    this.suggestions.replaceChildren(...items.map(([tag, count], i) => h('button', {
      type: 'button',
      class: `suggest-item ${i === index ? 'active' : ''}`,
      role: 'option',
      'aria-selected': String(i === index),
      tabindex: -1,
      // Picked on press: a click would first take the focus from the field.
      onMousedown: (event) => {
        event.preventDefault();
        this.pickTag(tag);
      },
    }, h('span', {}, `#${tag}`), h('small', {}, String(count)))));
    this.suggestions.hidden = false;
  }

  hideSuggestions() {
    this.suggestion = null;
    this.suggestions.hidden = true;
  }

  pickTag(tag) {
    const { start, end } = this.suggestion;
    const { value } = this.search;
    const inserted = `#${tag} `;
    this.search.value = value.slice(0, start) + inserted + value.slice(end).replace(/^\s+/, '');
    const caret = start + inserted.length;
    this.search.setSelectionRange(caret, caret);
    this.hideSuggestions();
    this.setFilter({ query: this.search.value });
  }

  suggestKey(event) {
    const { suggestion } = this;
    if (!suggestion) return;
    const moves = { ArrowDown: 1, ArrowUp: -1 };
    if (Object.hasOwn(moves, event.key)) {
      suggestion.index = (suggestion.index + moves[event.key] + suggestion.items.length) % suggestion.items.length;
      this.suggestTags();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      this.pickTag(suggestion.items[suggestion.index][0]);
    } else if (event.key === 'Escape') {
      this.hideSuggestions();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  setQuery(query) {
    this.search.value = query;
    this.setFilter({ query });
    this.search.focus();
  }

  clearFilters() {
    this.clearInputs();
    this.setFilter({ ...NO_FILTER });
  }

  /**
   * The list of a folder is a file explorer, as that of a server panel: its folders, then its own
   * files. A search, a category or a tag looks through the folders below it, as the grid always does.
   */
  get explorer() {
    const { view, folder, categories, tags, query } = this.filter;
    return this.layout === 'list' && Boolean(folder) && view === 'all' && !categories.length && !tags.length && !query.trim();
  }

  get filtered() {
    const { view, folder, categories, tags, kind, query } = this.filter;
    return view !== 'all' || folder || categories.length || tags.length || kind !== 'any' || query.trim();
  }

  render() {
    if (this.root.hidden) return; // Rendered again when shown.
    const { clips, categories = [], tree = [] } = this.app.state;
    this.clearSearch.hidden = !this.filter.query;
    this.filter.categories = this.filter.categories.filter((name) => categories.includes(name));
    const known = new Set([...clips.flatMap((clip) => clip.tags), ...(this.app.state.tags || [])]);
    this.filter.tags = this.filter.tags.filter((tag) => known.has(tag));
    // A folder that went away (renamed, moved, binned) leaves the page to its parent.
    if (this.filter.folder && !flatten(tree).some(({ node }) => lower(node.path) === lower(this.filter.folder))) {
      const parent = flatten(tree).map(({ node }) => node.path).filter((dir) => within(this.filter.folder, dir))
        .sort((a, b) => b.length - a.length)[0];
      this.filter.folder = parent || null;
    }
    const ids = new Set(clips.map((clip) => clip.id));
    for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);

    this.renderRail(clips);
    this.visible = this.matching();
    this.renderSubfolders();
    this.renderContent();
    this.paintSelection();
  }

  setFilter(change) {
    Object.assign(this.filter, change);
    this.selected.clear();
    this.limit = PAGE;
    this.render();
    this.content.scrollTop = 0;
  }

  /** How many files each folder holds, its folders included. */
  folderCounts(clips, tree) {
    const counts = new Map(flatten(tree).map(({ node }) => [lower(node.path), 0]));
    for (const clip of clips) {
      let dir = clip.dir;
      // Up to its root: each folder on the way holds it.
      for (let hops = 0; dir && hops < 64; hops += 1) {
        const key = lower(dir);
        if (counts.has(key)) counts.set(key, counts.get(key) + 1);
        if (key === lower(clip.root)) break;
        const up = dir.replace(/[\\/][^\\/]+$/, '');
        if (up === dir) break;
        dir = up;
      }
    }
    return counts;
  }

  isOpen(node, root) {
    return root ? !this.closedRoots.has(node.path) : this.opened.has(node.path);
  }

  setOpen(node, root, open) {
    if (root) {
      if (open) this.closedRoots.delete(node.path);
      else this.closedRoots.add(node.path);
      store('closedRoots', [...this.closedRoots]);
    } else {
      if (open) this.opened.add(node.path);
      else this.opened.delete(node.path);
      store('openFolders', [...this.opened]);
    }
    this.railShown = null;
    this.renderRail(this.app.state.clips);
  }

  renderRail(clips) {
    const tags = new Map();
    for (const clip of clips) for (const tag of clip.tags) tags.set(tag, (tags.get(tag) || 0) + 1);
    for (const tag of this.app.state.tags || []) if (!tags.has(tag)) tags.set(tag, 0);
    const { filter } = this;
    const { categories = [], categoryLooks, tagColors, tree = [] } = this.app.state;
    const counts = this.folderCounts(clips, tree);
    this.counts = counts;
    // Rebuilding would lose the hover of the pointer on each scan.
    const state = JSON.stringify([[...tags], filter, categories, categoryLooks, tagColors, tree, [...counts],
      clips.length, categories.map((name) => clips.filter((clip) => clip.category === name).length),
      clips.filter((clip) => clip.isNew).length, clips.filter((clip) => clip.favorite).length,
      this.app.rawState.privacy, this.app.state.foldersLocked]);
    if (state === this.railShown) return;
    this.railShown = state;

    const ctrl = t('lib.ctrlClick');
    this.railTop.replaceChildren(...[
      h('button', {
        class: `game everything ${this.filtered ? '' : 'active'}`,
        style: { '--tint': 'var(--accent)' },
        title: t('lib.allTitle'),
        'aria-pressed': String(!this.filtered),
        onClick: () => this.clearFilters(),
      },
      h('span', { class: 'badge-icon' }, icon('grid')),
      h('span', { class: 'name' }, t('lib.allMedia')),
      h('span', { class: 'count' }, String(clips.length))),
      h('button', {
        class: `game favorites ${filter.view === 'favorites' ? 'active' : ''}`,
        style: { '--tint': 'var(--liked)' },
        title: t('lib.favoritesTitle'),
        'aria-pressed': String(filter.view === 'favorites'),
        onClick: () => {
          this.clearInputs();
          this.setFilter({ ...NO_FILTER, view: filter.view === 'favorites' ? 'all' : 'favorites' });
        },
      },
      h('span', { class: 'badge-icon' }, icon('heart')),
      h('span', { class: 'name' }, t('lib.favorites')),
      h('span', { class: 'count' }, String(clips.filter((clip) => clip.favorite).length))),
      this.newButton(clips, filter),
      ...this.privacyButtons(),
    ].filter(Boolean));

    const folderRows = [];
    const orderLocked = Boolean(this.app.state.foldersLocked);
    const rootPaths = tree.map((node) => node.path);
    const addRows = (node, depth) => {
      const root = depth === 0;
      const open = this.isOpen(node, root);
      const active = filter.folder && lower(filter.folder) === lower(node.path);
      const offline = root && node.online === false;
      folderRows.push(h('button', {
        class: `folder-node ${active ? 'active' : ''} ${root ? 'root' : ''} ${offline ? 'offline' : ''}`,
        style: { '--depth': String(depth) },
        'data-folder': node.path,
        title: `${node.path}\n${t('lib.dropOnFolder')}${root ? (orderLocked ? '' : `\n${t('lib.dragRoot')}`) : `\n${t('lib.dragFolder')}`}`,
        'aria-pressed': String(Boolean(active)),
        'aria-expanded': node.children.length ? String(open) : null,
        onClick: (event) => {
          if (event.target.closest('.twisty')) return;
          this.openDir(node.path);
        },
        onContextmenu: (event) => this.folderMenu(node.path, event),
        // A folder dragged onto another goes into it, on the same disk. An added folder dragged onto
        // another takes its place in the list (above it in its upper half, else below), unless the
        // order is locked; nothing moves on the disk.
        onPointerdown: (event) => {
          if (event.target.closest('.twisty')) return;
          if (!root) {
            startDrag(event, {
              payload: node.path,
              label: node.name,
              symbol: 'folder',
              accepts: '.rail .folder-node, .subfolders .subfolder',
              onDrop: (dir, target) => this.dropFolder(dir, target.dataset.folder),
            });
          } else if (!orderLocked && rootPaths.length > 1) {
            startDrag(event, {
              payload: node.path,
              label: node.name,
              symbol: 'drive',
              accepts: '.rail .folder-node.root',
              onDrop: (dragged, target, up) => {
                const box = target.getBoundingClientRect();
                const order = moveBefore(rootPaths, dragged, target.dataset.folder, up.clientY > box.top + box.height / 2);
                if (order.some((other, i) => other !== rootPaths[i])) call('orderFolders', order);
              },
            });
          }
        },
      },
      h('span', {
        class: `twisty ${node.children.length ? '' : 'none'} ${open ? 'open' : ''}`,
        onClick: (event) => {
          event.stopPropagation();
          if (node.children.length) this.setOpen(node, root, !open);
        },
      }, node.children.length > 0 && icon('next')),
      icon(root ? 'drive' : 'folder'),
      h('span', { class: 'name' }, offline ? t('lib.offline', { name: node.name }) : node.name),
      node.locked && h('span', { class: 'secret', title: t('privacy.lockedBadge') }, icon('lock')),
      h('span', { class: 'count' }, String(counts.get(lower(node.path)) || 0))));
      if (open) for (const child of node.children) addRows(child, depth + 1);
    };
    for (const node of tree) addRows(node, 0);

    this.railBody.replaceChildren(...[
      h('div', { class: 'caption with-action' }, t('lib.folders'),
        tree.length > 1 && button({
          icon: orderLocked ? 'lock' : 'lockOpen',
          title: t(orderLocked ? 'folders.unlockOrder' : 'folders.lockOrder'),
          class: `ghost rail-add lock-order ${orderLocked ? 'on' : ''}`,
          'aria-pressed': String(orderLocked),
          onClick: () => call('lockFolderOrder', !orderLocked),
        }),
        button({
          icon: 'plus',
          title: t('settings.addFolder'),
          class: 'ghost rail-add add-root',
          onClick: () => this.addRoot(),
        })),
      ...folderRows,
      !tree.length && h('p', { class: 'hint' }, t('lib.noFolder')),
      h('div', { class: 'caption with-action' }, t('lib.categories'),
        button({
          icon: 'plus',
          title: t('lib.newCategory'),
          class: 'ghost rail-add add-category',
          onClick: () => this.app.actions.newCategory(),
        })),
      ...categories.map((name) => {
        const active = filter.categories.includes(name);
        return h('button', {
          class: `game category ${active ? 'active' : ''}`,
          style: { '--tint': `var(--${categoryColor(this.app.state, name)})` },
          'data-category': name,
          title: `${name}\n${ctrl}\n${t('lib.dropOnCategory')}\n${t('lib.dragCategory')}`,
          'aria-pressed': String(active),
          onClick: (event) => this.openCategory(name, event),
          onContextmenu: (event) => this.categoryMenu(name, event),
          // Dragged onto another category, it takes its place: above it in its upper half, else below.
          onPointerdown: (event) => startDrag(event, {
            payload: name,
            label: name,
            symbol: categoryIcon(this.app.state, name),
            accepts: '.rail .game.category',
            onDrop: (dragged, target, up) => {
              const box = target.getBoundingClientRect();
              const order = moveBefore(categories, dragged, target.dataset.category, up.clientY > box.top + box.height / 2);
              if (order.some((other, i) => other !== categories[i])) call('orderCategories', order);
            },
          }),
        },
        h('span', { class: 'badge-icon' }, icon(categoryIcon(this.app.state, name))),
        h('span', { class: 'name' }, name),
        h('span', { class: 'count' }, String(clips.filter((clip) => clip.category === name).length)));
      }),
      !categories.length && h('p', { class: 'hint' }, t('lib.makeCategory')),
      h('div', { class: 'caption with-action' }, t('lib.tags'),
        button({
          icon: 'plus',
          title: t('lib.newTag'),
          class: 'ghost rail-add add-tag',
          onClick: () => this.app.actions.newTag(this.selection()),
        })),
      !tags.size && h('p', { class: 'hint' }, t('lib.makeTag')),
      tags.size > 0 && h('div', { class: 'tags' }, [...tags].sort().map(([name, count]) => h('button', {
        class: `tag ${filter.tags.includes(name) ? 'active' : ''} ${tagColor(this.app.state, name) ? 'tinted' : ''}`,
        style: tagColor(this.app.state, name) ? { '--tint': `var(--${tagColor(this.app.state, name)})` } : {},
        'data-tag': name,
        title: `${t('lib.tagFiles', { tag: name })}\n${ctrl}\n${t('lib.dragTag')}`,
        onClick: (event) => this.chooseTag(name, event),
        onPointerdown: (event) => startDrag(event, {
          payload: name,
          label: `#${name}`,
          symbol: 'tag',
          accepts: '.card[data-id], .list-row[data-id]',
          onDrop: (tag, card) => this.dropTag(tag, card),
        }),
        onContextmenu: (event) => this.tagMenu(name, event),
      }, `#${name}`, h('span', { class: 'tag-count' }, `(${count})`)))),
    ].filter(Boolean));
  }

  /** The folders of the folder shown, as tiles above its files: open one, or drop files on it. */
  renderSubfolders() {
    const { folder } = this.filter;
    const node = folder && flatten(this.app.state.tree || []).find((item) => lower(item.node.path) === lower(folder))?.node;
    const roots = (this.app.state.tree || []).map((item) => lower(item.path));
    const parent = node && !roots.includes(lower(node.path)) ? node.path.replace(/[\\/][^\\/]+$/, '') : null;
    // The list of a folder shows its folders as lines: no tiles above it.
    const alone = this.explorer;
    const shown = JSON.stringify([folder, node?.children.map((child) => child.path), parent, alone]);
    if (shown === this.subShown) return;
    this.subShown = shown;
    if (alone) {
      this.subfolders.hidden = true;
      this.subfolders.replaceChildren();
      return;
    }
    const tile = (dir, label, symbol, extra = '') => h('button', {
      class: `subfolder ${extra}`,
      'data-folder': dir,
      title: dir,
      onClick: () => this.openDir(dir),
      onContextmenu: (event) => this.folderMenu(dir, event),
    }, icon(symbol), h('span', {}, label));
    const tiles = [
      parent && tile(parent, nameOf(parent), 'back', 'up'),
      ...(node?.children || []).map((child) => tile(child.path, child.name, 'folder')),
    ].filter(Boolean);
    this.subfolders.hidden = !tiles.length;
    this.subfolders.replaceChildren(...tiles);
  }

  /**
   * The padlock is there once a PIN exists: closed, it asks for the PIN; open, it locks again, and
   * what is locked leaves the page (folders, files, and tags only they carry).
   */
  privacyButtons() {
    const { pin, unlocked } = this.app.rawState.privacy || {};
    return [
      pin && h('button', {
        class: `game lock-toggle ${unlocked ? 'active' : ''}`,
        style: { '--tint': 'var(--warn)' },
        title: unlocked ? t('privacy.lockAgainTitle') : t('privacy.unlockTitle'),
        'aria-pressed': String(Boolean(unlocked)),
        onClick: () => (unlocked ? lockAgain() : unlock(this.app)),
      },
      h('span', { class: 'badge-icon' }, icon(unlocked ? 'lockOpen' : 'lock')),
      h('span', { class: 'name' }, unlocked ? t('privacy.unlockedRow') : t('privacy.lockedRow'))),
    ];
  }

  /** "Ouvrir dans l'Explorateur", new folder, rename, bin: what a real folder offers. */
  folderMenu(dir, event) {
    event.preventDefault();
    const { tree = [] } = this.app.state;
    const root = tree.some((node) => lower(node.path) === lower(dir));
    const node = flatten(tree).find((entry) => lower(entry.node.path) === lower(dir))?.node || {};
    // Up and down among the added folders, while their order is not locked.
    const roots = tree.map((entry) => entry.path);
    const at = roots.findIndex((entry) => lower(entry) === lower(dir));
    const movable = root && !this.app.state.foldersLocked && roots.length > 1;
    const shift = (step) => {
      const order = [...roots];
      [order[at], order[at + step]] = [order[at + step], order[at]];
      call('orderFolders', order);
    };
    showMenu({
      x: event.clientX,
      y: event.clientY,
      title: nameOf(dir),
      items: [
        { icon: 'folder', label: t('lib.openFolder'), run: () => call('revealFolder', dir) },
        { icon: 'plus', label: t('folders.new'), run: () => this.newFolder(dir) },
        '-',
        {
          icon: node.locked ? 'lockOpen' : 'lock',
          label: node.locked ? t('privacy.unlockFolder') : t('privacy.lockFolder'),
          run: () => setFolder(this.app, dir, { locked: !node.locked }),
        },
        '-',
        !root && { icon: 'pencil', label: t('common.rename'), run: () => this.renameFolder(dir) },
        !root && { icon: 'trash', label: t('folders.trash'), danger: true, run: () => this.trashFolder(dir) },
        movable && at > 0 && { icon: 'caretUp', label: t('folders.moveUp'), run: () => shift(-1) },
        movable && at < roots.length - 1 && { icon: 'caretDown', label: t('folders.moveDown'), run: () => shift(1) },
        root && { icon: 'close', label: t('folders.removeRoot'), run: () => this.removeRoot(dir) },
      ],
    });
  }

  async addRoot() {
    const { ok, value } = await call('addFolder');
    if (ok && value === 'known') toast(t('settings.folderKnown'));
  }

  async removeRoot(dir) {
    const confirmed = await confirmAction({
      title: t('folders.removeRootTitle'),
      symbol: 'folder',
      danger: false,
      text: t('folders.removeRootText', { path: dir }),
      action: t('folders.removeRoot'),
    });
    if (confirmed) await call('removeFolder', dir);
  }

  async newFolder(parent) {
    const name = await askText({
      title: t('folders.new'),
      symbol: 'folder',
      text: t('folders.newText', { name: nameOf(parent) }),
      action: t('common.create'),
    });
    if (!name?.trim()) return;
    const { ok, value } = await call('createFolder', parent, name.trim());
    if (!ok) return;
    // The parent opens, so that the new folder shows where it was made.
    const root = (this.app.state.tree || []).find((node) => lower(node.path) === lower(parent));
    if (root) this.closedRoots.delete(root.path);
    else this.opened.add(parent);
    store('openFolders', [...this.opened]);
    store('closedRoots', [...this.closedRoots]);
    this.railShown = null;
    this.render();
    toast(t('folders.made', { name: nameOf(value) }));
  }

  async renameFolder(dir) {
    const name = await askText({
      title: t('folders.rename'),
      symbol: 'folder',
      value: nameOf(dir),
      action: t('common.rename'),
    });
    if (name === null || !name.trim() || name.trim() === nameOf(dir)) return;
    const { ok, value } = await call('renameFolder', dir, name.trim());
    if (ok) this.followFolder(dir, value);
  }

  async trashFolder(dir) {
    const inside = this.app.state.clips.filter((clip) => within(clip.path, dir));
    const confirmed = await confirmAction({
      title: t('folders.trashTitle'),
      symbol: 'folder',
      text: inside.length
        ? t('folders.trashText', { name: nameOf(dir), count: inside.length, size: format.bytes(inside.reduce((sum, clip) => sum + clip.size, 0)) })
        : t('folders.trashEmpty', { name: nameOf(dir) }),
      action: t('lib.trash'),
    });
    if (confirmed && (await call('trashFolder', dir)).ok) toast(t('folders.trashed'));
  }

  /** A folder dropped onto another: it goes inside. */
  async dropFolder(dir, parent) {
    if (!parent || lower(dir) === lower(parent)) return;
    const { ok, value } = await call('moveFolder', dir, parent);
    if (!ok) return;
    this.followFolder(dir, value);
    toast(t('folders.moved', { name: nameOf(dir), into: nameOf(parent) }));
  }

  /** The page and the open folders follow a folder that moved or got another name. */
  followFolder(from, to) {
    const swap = (dir) => (lower(dir) === lower(from) || within(dir, from) ? to + dir.slice(from.length) : dir);
    this.opened = new Set([...this.opened].map(swap));
    store('openFolders', [...this.opened]);
    if (this.filter.folder) this.filter.folder = swap(this.filter.folder);
    this.railShown = null;
    this.render();
  }

  /** The folder the page shows, which new files go into: the one open, else none. */
  pageFolder() {
    return this.filter.folder || null;
  }

  /** What a file dropped on the page takes: the category, tags or favourite shown. */
  pagePatch() {
    const { view, categories, tags } = this.filter;
    const patch = {};
    if (categories.length === 1) patch.category = categories[0];
    if (tags.length) patch.addTags = [...tags];
    if (view === 'favorites') patch.favorite = true;
    return patch;
  }

  /**
   * Files dragged from the Explorer: dropped on a folder, they are copied into it; on a category, a
   * tag or the favourites, they take it; on the page, they go into the folder shown with what the page
   * shows. The main process copies them.
   */
  watchFileDrops() {
    let marked = null;
    let timer = null;
    const unmark = () => {
      clearTimeout(timer);
      marked?.classList.remove('drop-target', 'file-drop');
      marked = null;
    };
    const targetOf = (event) => {
      if (!event.dataTransfer?.types.includes('Files') || document.querySelector('dialog[open]') || this.app.viewer?.on) return null;
      return event.target.closest(`${CLIP_TARGETS}, .rail .game.everything`)
        || (event.target.closest('.main') && this.content) || null;
    };
    this.root.addEventListener('dragover', (event) => {
      const target = targetOf(event);
      if (target !== marked) {
        unmark();
        marked = target;
        marked?.classList.add(target === this.content ? 'file-drop' : 'drop-target');
      }
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      // No event says that a drag left for good: the mark goes when the events stop.
      clearTimeout(timer);
      timer = setTimeout(unmark, 250);
    });
    this.content.dataset.dropHint = t('import.dropHere');
    this.root.addEventListener('drop', (event) => {
      const target = targetOf(event);
      unmark();
      if (!target) return;
      event.preventDefault();
      // An array: the bridge to the preload does not carry a FileList.
      const paths = window.bridge.pathsOf([...event.dataTransfer.files]);
      if (!paths.length) return;
      if (target === this.content) this.importFiles(paths, this.pageFolder(), this.pagePatch());
      else if (target.dataset.folder) this.importFiles(paths, target.dataset.folder, {});
      else this.importFiles(paths, this.pageFolder(), this.targetPatch(target));
    });
  }

  /** What a file dropped on a category, a tag or the favourites takes. */
  targetPatch(target) {
    const { category, tag } = target.dataset;
    if (category !== undefined) return { category };
    if (tag !== undefined) return { addTags: [tag] };
    if (target.classList.contains('favorites')) return { favorite: true };
    return {};
  }

  async importFiles(paths, dir, patch) {
    const { ok, value } = await call('importFiles', paths, dir, patch);
    if (ok) this.reportImport(value);
  }

  /** What a copy of files into the library did. */
  reportImport(value) {
    if (!value || value.canceled) return;
    const { copied, known, failed } = value;
    if (copied) toast(t('import.copied', { count: copied, name: nameOf(value.dir) }));
    else if (known && !failed.length) toast(t('import.known', { count: known }));
    if (failed.length) toast(t('import.failed', { count: failed.length, reason: failed[0].reason }), 'error');
  }

  /** Files that came since the first start and were not opened yet; shown only while there are some. */
  newButton(clips, filter) {
    const fresh = clips.filter((clip) => clip.isNew);
    const active = filter.view === 'new';
    if (!fresh.length && !active) return null;
    return h('button', {
      class: `game new-clips ${active ? 'active' : ''}`,
      style: { '--tint': 'var(--ok)' },
      title: t('lib.newTitle'),
      'aria-pressed': String(active),
      onClick: () => {
        this.clearInputs();
        this.setFilter({ ...NO_FILTER, view: active ? 'all' : 'new' });
      },
      onContextmenu: (event) => {
        event.preventDefault();
        showMenu({
          x: event.clientX,
          y: event.clientY,
          title: t('lib.new'),
          items: [{ icon: 'check', label: t('lib.allSeen'), run: () => this.markSeen(fresh) }],
        });
      },
    },
    h('span', { class: 'badge-icon' }, icon('sparkle')),
    h('span', { class: 'name' }, t('lib.new')),
    h('span', { class: 'count' }, String(fresh.length)));
  }

  /** No longer new: the badge goes, as when the file is opened. */
  markSeen(clips) {
    const ids = clips.filter((clip) => clip.isNew).map((clip) => clip.id);
    if (ids.length) call('update', ids, { seen: true });
  }

  categoryMenu(name, event) {
    event.preventDefault();
    const { actions } = this.app;
    showMenu({
      x: event.clientX,
      y: event.clientY,
      title: name,
      items: [
        {
          icon: 'pencil',
          label: t('common.rename'),
          run: async () => {
            const renamed = await actions.renameCategory(name);
            if (renamed) this.setFilter({ categories: [renamed] });
          },
        },
        { icon: 'category', label: t('look.menu'), run: () => openLook(this.app, { name }) },
        '-',
        { icon: 'trash', label: t('lib.deleteCategory'), danger: true, run: () => actions.removeCategory(name) },
      ],
    });
  }

  tagMenu(name, event) {
    event.preventDefault();
    const { actions } = this.app;
    showMenu({
      x: event.clientX,
      y: event.clientY,
      title: `#${name}`,
      items: [
        {
          icon: 'pencil',
          label: t('common.rename'),
          run: async () => {
            const renamed = await actions.renameTag(name);
            if (renamed) this.setFilter({ tags: [renamed] });
          },
        },
        { icon: 'tag', label: t('look.tagMenu'), run: () => openLook(this.app, { name, tag: true }) },
        '-',
        { icon: 'trash', label: t('lib.deleteTag'), danger: true, run: () => actions.removeTag(name) },
      ],
    });
  }

  renderContent() {
    this.paintCounts();
    const { view, folder, categories, tags, kind } = this.filter;
    const current = VIEWS.find((v) => v.id === view);
    const total = this.visible.reduce((sum, clip) => sum + clip.duration, 0);
    const size = this.visible.reduce((sum, clip) => sum + clip.size, 0);
    const count = t('lib.fileCount', { count: this.visible.length });
    const named = folder ? nameOf(folder) : categories.join(' + ');
    const main = named || (tags.length ? '' : current.title || current.label);
    const tagged = tags.map((tag) => `#${tag}`).join(', ');
    const symbol = (folder && 'folder') || (categories.length === 1 && categoryIcon(this.app.state, categories[0])) || (categories.length && 'category');
    // A folder shows its path from the folder of the library: each part opens that folder.
    const title = folder ? this.crumbs(folder, tagged) : [main, tagged].filter(Boolean).join(' · ');
    this.heading.replaceChildren(...[symbol && icon(symbol), title].filter(Boolean));
    this.folderActions.hidden = !this.pageFolder();
    this.paintOrderLock();
    this.heading.classList.toggle('folder', Boolean(symbol));
    this.heading.dataset.tip = folder || this.heading.textContent;
    this.summary.textContent = [count, total > 0 && format.duration(total), format.bytes(size), kind !== 'any' && KINDS[kind][0]]
      .filter(Boolean).join(', ');

    const groups = new Map();
    const byDay = this.sort === 'newest' || this.sort === 'oldest';
    const byFolder = this.sort === 'folder';
    const page = this.visible.slice(0, this.limit);
    const folders = this.folderLines();
    for (const clip of page) {
      let key = '';
      if (byDay) key = format.day(clip.date);
      else if (byFolder) key = clip.dir;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(clip);
    }

    // Scans repeat while files are copied: rebuilding would lose double-clicks and previews.
    const shown = JSON.stringify([this.layout, this.sort, page, this.visible.length, this.app.state.scanned, [...groups.keys()],
      this.app.state.categories, this.app.state.categoryLooks, this.app.state.tagColors, !this.visible.length && this.filter,
      folders.map(({ dir, count }) => [dir, count])]);
    if (shown === this.shown) return;
    this.shown = shown;
    this.cards.clear();
    const scroll = this.content.scrollTop;
    let views = [this.empty()];
    this.content.classList.toggle('explorer', this.explorer);
    if ((page.length || folders.length) && this.layout === 'list') {
      views = [listHead(this), h('div', { class: 'list-body', role: 'rowgroup' },
        folders.map((line) => folderRow({
          ...line,
          onOpen: () => this.openDir(line.dir),
          onMenu: (event) => this.folderMenu(line.dir, event),
        })),
        page.map((clip) => this.rowFor(clip)))];
    } else if (page.length) {
      views = [...groups].map(([name, clips]) => h('section', { class: 'day' },
        name && h('h3', { title: byFolder ? name : null }, byFolder ? nameOf(name) : name),
        h('div', { class: 'shelf' }, clips.map((clip) => this.cardFor(clip)))));
    }
    if (this.visible.length > page.length) views.push(this.moreMark);
    this.content.replaceChildren(...views);
    this.paintSelection();
    this.content.scrollTop = scroll;
    // A finished scan must not cut the preview under the pointer. Moved, it paused.
    const previewed = this.preview && this.cards.get(this.preview.clip.id);
    if (previewed) this.preview.moveTo(previewed.querySelector('.thumb'));
    else this.stopPreview();
  }

  /** The lines of folders of the list of a folder: the one above (but over a folder of the library), then those inside. */
  folderLines() {
    if (!this.explorer) return [];
    const { folder } = this.filter;
    const tree = this.app.state.tree || [];
    const node = flatten(tree).find((item) => sameDir(item.node.path, folder))?.node;
    if (!node) return [];
    const root = tree.some((item) => sameDir(item.path, folder));
    const parent = root ? null : node.path.replace(/[\\/][^\\/]+$/, '');
    const children = [...node.children].sort((a, b) => compare(a.name, b.name));
    return [
      parent && { dir: parent, name: nameOf(parent), up: true, count: 0 },
      ...children.map((child) => ({ dir: child.path, name: child.name, count: this.counts?.get(lower(child.path)) || 0 })),
    ].filter(Boolean);
  }

  /** The path of `folder` from the folder of the library it is in, as buttons. */
  crumbs(folder, tagged) {
    const separator = () => {
      const el = icon('next');
      el.classList.add('crumb-sep');
      return el;
    };
    const roots = (this.app.state.tree || []).map((node) => node.path);
    const root = roots.filter((dir) => sameDir(dir, folder) || within(folder, dir)).sort((a, b) => b.length - a.length)[0];
    const dirs = [root || folder];
    if (root) {
      for (const part of folder.slice(root.length).split(/[\\/]/).filter(Boolean)) {
        dirs.push(`${dirs.at(-1).replace(/[\\/]+$/, '')}\\${part}`);
      }
    }
    const parts = dirs.flatMap((dir, i) => {
      const last = i === dirs.length - 1;
      const name = i === 0 ? nameOf(dir).replace(/[\\/]+$/, '') : nameOf(dir);
      return [
        i > 0 && separator(),
        last
          ? h('span', { class: 'crumb here' }, name)
          : h('button', { class: 'crumb', 'data-folder': dir, title: dir, onClick: () => this.openDir(dir) }, name),
      ];
    });
    return h('span', { class: 'crumbs' }, ...parts, tagged && h('span', { class: 'crumb here' }, `· ${tagged}`));
  }

  /** A new empty file in `dir`, opened in the text editor. A name without a dot becomes a .txt. */
  async newFile(dir) {
    if (!dir) return;
    const name = await askText({
      title: t('files.newFile'),
      symbol: 'filePlus',
      text: t('files.newFileText', { name: nameOf(dir) }),
      value: '.txt',
      action: t('common.create'),
    });
    if (!name?.trim() || name.trim() === '.txt') return;
    const clean = name.trim().includes('.') ? name.trim() : `${name.trim()}.txt`;
    const { ok, value } = await call('createFile', dir, clean);
    if (!ok) return;
    toast(t('files.made', { name: clean }));
    const clip = this.app.clip(value);
    if (clip && isText(clip)) this.app.editText(clip);
    else this.focusCard(value);
  }

  /** Files chosen in a window of Windows, copied into `dir`. */
  async sendFiles(dir) {
    if (!dir) return;
    const { ok, value } = await call('pickImport', dir);
    if (ok && value) this.reportImport(value);
  }

  empty() {
    if (!this.app.state.scanned) return h('div', { class: 'empty' }, h('b', {}, t('lib.reading')));
    if (!this.app.state.clips.length) {
      return h('div', { class: 'empty' },
        h('b', {}, t('lib.noMedia')),
        h('p', {}, t('lib.addFolderHint')),
        button({ icon: 'plus', label: t('settings.addFolder'), class: 'primary', onClick: () => this.addRoot() }));
    }
    const { query, folder } = this.filter;
    return h('div', { class: 'empty' },
      h('b', {}, query.trim() ? t('lib.nothingFor', { query: query.trim() }) : (folder ? t('lib.emptyFolder') : t('lib.nothing'))),
      !folder && h('p', {}, t('lib.filterHides')),
      button({ icon: 'close', label: t('lib.showAll'), class: 'reset-filters', onClick: () => this.clearFilters() }));
  }

  /** Reuses the element while nothing changed for this file. */
  cardFor(clip) {
    // The folder shown is there too: it decides whether the card names its folder.
    const state = JSON.stringify([clip, this.filter.folder, this.app.state.categories, this.app.state.categoryLooks, this.app.state.tagColors]);
    let built = this.built.get(clip.id);
    if (built?.state !== state) {
      built = { state, el: this.card(clip) };
      this.built.set(clip.id, built);
    }
    this.cards.set(clip.id, built.el);
    return built.el;
  }

  card(clip) {
    // `shown`: a picture of it can be drawn; `ready`: it can be opened, dragged and sorted.
    const shown = viewable(clip);
    const ready = usable(clip);
    const video = clip.kind === 'video';
    const other = clip.kind === 'file';
    let status = null;
    if (clip.busy) status = [t('card.writing'), 'refresh'];
    else if (clip.broken && video) status = [t('card.broken'), 'close'];
    // Shown only once the PIN was typed: a badge says so.
    const secret = clip.locked || clip.inLocked;
    const marks = shown && video ? (clip.moments || []).length : 0;

    const thumb = h('div', { class: `thumb ${video ? '' : 'picture'} ${other ? 'file-thumb' : ''}` },
      // Any other file: the icon of its type, as in the Explorer, and its extension.
      other && h('span', { class: 'file-icon', title: kindName(clip) }, icon(kindIcon(clip))),
      other && h('span', { class: 'badge length kind' }, (clip.ext || '?').toUpperCase()),
      shown && h('img', {
        src: thumbSrc(clip),
        loading: 'lazy',
        draggable: 'false',
        alt: '',
        onError: (event) => event.target.remove(),
      }),
      shown && (video
        ? h('span', { class: 'badge length' }, format.duration(clip.duration))
        : h('span', { class: 'badge length kind' }, icon('image'), clip.ext.toUpperCase())),
      (status || clip.isNew || secret || marks > 0) && h('span', { class: 'badges' },
        clip.isNew && ready && h('span', { class: 'badge fresh', title: t('lib.newBadgeTitle') }, icon('sparkle'), t('lib.newBadge')),
        status && h('span', { class: 'badge state' }, icon(status[1]), status[0]),
        (clip.locked || clip.inLocked) && h('span', { class: 'badge secret', title: t('privacy.lockedBadge') }, icon('lock')),
        marks > 0 && h('span', { class: 'badge marks', title: t('lib.marksBadge', { count: marks }) }, icon('flag'), String(marks))),
      // How far the video was watched: the viewer takes it up again there.
      shown && video && clip.resume > 0 && clip.duration > 0 && h('span', { class: 'resume-bar', title: t('lib.resumeAt', { time: format.duration(clip.resume) }) },
        h('span', { style: { width: `${Math.min(100, (clip.resume / clip.duration) * 100)}%` } })),
      ready && h('button', {
        class: `heart ${clip.favorite ? 'on' : ''}`,
        title: t('lib.favorite'),
        tabindex: -1,
        onClick: (event) => {
          event.stopPropagation();
          this.app.actions.favorite([clip]);
        },
        onDblclick: (event) => event.stopPropagation(),
      }, icon(clip.favorite ? 'heartOn' : 'heart')));
    if (shown && video) this.keepPreview(clip, thumb);

    const el = h('article', {
      class: 'card',
      tabindex: 0,
      'data-id': clip.id,
      'aria-label': format.title(clip),
      ...this.clipHandlers(clip, ready),
      onPointerenter: () => shown && video && this.startPreview(clip, thumb),
      // A card that was rebuilt still gets this event, while its preview plays on in the new one.
      onPointerleave: (event) => event.currentTarget.isConnected && this.stopPreview(),
    },
    thumb,
    h('div', { class: 'label' },
      h('div', { class: 'card-title' }, h('b', {}, format.title(clip))),
      h('small', {},
        format.bytes(clip.size),
        clip.height && h('span', {}, video ? `${clip.height}p` : `${clip.width}×${clip.height}`),
        // A folder shows the files of its subfolders too: those say where they are.
        lower(clip.dir) !== lower(this.filter.folder || '')
          && h('span', { class: 'card-folder', title: clip.dir }, icon('folder'), nameOf(clip.dir))),
      (clip.category || clip.tags.length > 0) && this.labels(clip)));

    return el;
  }

  /** Clicks, menu and drag of a file, the same for a card and a row of the list. */
  clipHandlers(clip, shown) {
    return {
      onClick: (event) => (event.target.closest('.list-more') ? this.menu(clip, event) : this.click(clip, event)),
      onDblclick: (event) => !event.target.closest('.list-more') && this.open(clip.id),
      onFocus: () => { this.focused = clip.id; },
      onContextmenu: (event) => this.menu(clip, event),
      onPointerdown: (event) => {
        if (!shown || event.target.closest('button')) return;
        const ids = this.selected.has(clip.id) ? [...this.selected] : [clip.id];
        startDrag(event, {
          payload: ids,
          label: ids.length > 1 ? t('lib.fileCount', { count: ids.length }) : format.title(clip),
          symbol: kindIcon(clip),
          // In "Ordre perso", another file is a place to put them too.
          accepts: this.ordering ? `${CLIP_TARGETS}, .content .card[data-id], .content .list-row[data-id]` : CLIP_TARGETS,
          onDrop: (dragged, target, up) => (target.dataset.id ? this.placeFiles(dragged, target, up) : this.dropClips(dragged, target)),
          // Out of the window: a file drag, to drop the files into another program or the Explorer.
          onLeave: (dragged) => {
            this.stopPreview();
            window.bridge.drag(dragged);
          },
        });
      },
    };
  }

  /** A row of the list view. */
  rowFor(clip) {
    const row = listRow(this, clip, this.clipHandlers(clip, usable(clip)));
    this.cards.set(clip.id, row);
    return row;
  }

  /** The category and the tags of a card: a click filters on them. */
  labels(clip) {
    const more = clip.tags.slice(CARD_TAGS);
    return h('div', { class: 'card-labels' },
      clip.category && h('button', {
        class: 'card-category',
        style: { '--tint': `var(--${categoryColor(this.app.state, clip.category)})` },
        title: t('lib.see', { name: clip.category }),
        onClick: (event) => {
          event.stopPropagation();
          this.openCategory(clip.category, event);
        },
        onDblclick: (event) => event.stopPropagation(),
        tabindex: -1,
      }, icon(categoryIcon(this.app.state, clip.category)), h('span', {}, clip.category)),
      clip.tags.slice(0, CARD_TAGS).map((tag) => h('button', {
        class: 'card-tag',
        style: tagColor(this.app.state, tag) ? { '--tint': `var(--${tagColor(this.app.state, tag)})` } : {},
        title: t('lib.seeTag', { tag }),
        onClick: (event) => {
          event.stopPropagation();
          this.chooseTag(tag, event);
        },
        onDblclick: (event) => event.stopPropagation(),
        tabindex: -1,
      }, `#${tag}`)),
      more.length > 0 && h('span', { class: 'card-more', title: more.join(', ') }, `+${more.length}`));
  }

  open(id) {
    this.app.openClip(id, this.viewableIds());
  }

  /**
   * A random queue of the videos shown (the folder, category, search and filters chosen), in the
   * viewer: its arrows and the video that follows at the end go through it. It never starts with the
   * one picked last time, while there are others.
   */
  openRandomVideo() {
    const videos = this.visible.filter((clip) => clip.kind === 'video' && viewable(clip));
    const others = videos.length > 1 ? videos.filter((clip) => clip.id !== this.lastRandom) : videos;
    if (!others.length) {
      toast(t('lib.noVideoHere'));
      return;
    }
    const clip = others[Math.floor(Math.random() * others.length)];
    this.lastRandom = clip.id;
    this.app.openClip(clip.id, shuffled(videos.map((video) => video.id), clip.id), 0, { shuffled: true });
  }

  /** The editor, in place of the library; its arrows go through the videos shown. */
  edit(id) {
    this.app.editClip(id, this.visible.filter(editable).map((clip) => clip.id));
  }

  /** The files shown that the viewer can open, in their order: the arrows of the viewer follow it. */
  viewableIds() {
    return this.visible.filter(viewable).map((clip) => clip.id);
  }

  /** Back from the viewer: the card of the file seen last has the focus, in view. */
  focusCard(id) {
    const el = id && this.cards.get(id);
    if (!el) return;
    this.select([id]);
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
  }

  /** Files dropped on a folder, a category, a tag or the favourites. */
  async dropClips(ids, target) {
    const clips = ids.map((id) => this.app.clip(id)).filter(Boolean);
    if (!clips.length) return;
    const { category, tag, folder } = target.dataset;
    if (folder !== undefined) {
      await this.moveTo(clips, folder);
    } else if (category !== undefined) {
      await this.app.actions.setCategory(clips, category);
      toast(t('lib.filed', { count: clips.length, name: category }));
    } else if (tag !== undefined) {
      await call('update', ids, { addTags: [tag] });
      toast(t('lib.tagAdded', { tag, count: clips.length }));
    } else if (target.classList.contains('favorites')) {
      await call('update', ids, { favorite: true });
      toast(t('lib.favorited'));
    }
  }

  /** Moves files into a real folder on disk. */
  async moveTo(clips, dir) {
    const ids = clips.filter((clip) => lower(clip.dir) !== lower(dir)).map((clip) => clip.id);
    if (!ids.length) return;
    const { ok, value } = await call('moveFiles', ids, dir);
    if (!ok) return;
    if (value.moved) toast(t('folders.filesMoved', { count: value.moved, name: nameOf(dir) }));
    if (value.failed.length) toast(t('folders.notMoved', { count: value.failed.length, reason: value.failed[0].reason }), 'error');
  }

  /** "Déplacer vers…": the folders of the library in a menu, for the keyboard and for far folders. */
  moveMenu(clips, place) {
    const rows = flatten(this.app.state.tree || []);
    showMenu({
      ...place,
      title: t('folders.moveTo'),
      items: rows.map(({ node, depth }) => ({
        icon: depth ? 'folder' : 'drive',
        label: `${'  '.repeat(depth)}${node.name}`,
        detail: depth ? undefined : node.path,
        run: () => this.moveTo(clips, node.path),
      })),
    });
  }

  /** A tag dropped on a file: on it, or on every selected file when it is one of them. */
  async dropTag(tag, card) {
    const id = card.dataset.id;
    const ids = this.selected.has(id) ? [...this.selected] : [id];
    await call('update', ids, { addTags: [tag] });
    toast(t('lib.tagAdded', { tag, count: ids.length }));
  }

  click(clip, event) {
    if (event.shiftKey && this.anchor) {
      const order = this.visible.map((c) => c.id);
      const from = order.indexOf(this.anchor);
      const to = order.indexOf(clip.id);
      if (from >= 0) {
        this.select(order.slice(Math.min(from, to), Math.max(from, to) + 1));
        return;
      }
    }
    this.anchor = clip.id;
    if (event.ctrlKey) {
      const next = new Set(this.selected);
      if (next.has(clip.id)) next.delete(clip.id);
      else next.add(clip.id);
      this.select(next);
    } else {
      this.select([clip.id]);
    }
  }

  select(ids) {
    this.selected = new Set(ids);
    this.paintSelection();
  }

  selection() {
    return this.app.state.clips.filter((clip) => this.selected.has(clip.id));
  }

  /** The files shown and selected, in the status bar. */
  paintCounts() {
    const shown = t('lib.fileCount', { count: this.visible.length });
    const selected = this.visible.filter((clip) => this.selected.has(clip.id)).length;
    this.app.status?.set('counts', selected ? `${shown} · ${t('lib.selected', { count: selected })}` : shown);
  }

  paintSelection() {
    for (const [id, el] of this.cards) el.classList.toggle('selected', this.selected.has(id));
    const clips = this.selection();
    this.bar.hidden = !clips.length;
    this.paintCounts();
    this.renderInfo();
    if (!clips.length) return;

    const { actions } = this.app;
    const one = clips.length === 1;
    this.bar.replaceChildren(...[
      h('b', {}, t('lib.selected', { count: clips.length })),
      one && usable(clips[0]) && button({ icon: openIcon(clips[0]), label: t('lib.open'), class: 'primary', onClick: () => this.open(clips[0].id) }),
      button({
        icon: clips.every((c) => c.favorite) ? 'heartOn' : 'heart',
        title: t('lib.favorite'),
        class: `ghost ${clips.every((c) => c.favorite) ? 'loved' : ''}`,
        onClick: () => actions.favorite(clips),
      }),
      one && button({ icon: 'title', title: t('lib.nameKey'), class: 'ghost', onClick: () => actions.name(clips[0]) }),
      button({
        icon: 'folder',
        title: t('folders.moveTo'),
        class: 'ghost move-to',
        onClick: (event) => this.moveMenu(clips, { anchor: event.currentTarget, keyboard: event.detail === 0 }),
      }),
      button({
        icon: 'category',
        title: t('lib.categoryKey'),
        class: 'ghost pick-category',
        onClick: (event) => pickCategory(this.app, clips, { anchor: event.currentTarget, keyboard: event.detail === 0 }),
      }),
      button({ icon: 'tag', title: t('lib.tagsKey'), class: 'ghost', onClick: () => actions.tag(clips) }),
      button({ icon: 'trash', title: t('lib.trashKey'), class: 'ghost danger', onClick: () => actions.trash(clips) }),
      button({ icon: 'close', title: t('lib.deselect'), class: 'ghost', onClick: () => this.select([]) }),
    ].filter(Boolean));
  }

  menu(clip, event) {
    event.preventDefault();
    if (!this.selected.has(clip.id)) this.select([clip.id]);
    const clips = this.selection();
    const { actions } = this.app;
    const one = clips.length === 1;
    const place = { x: event.clientX, y: event.clientY };
    showMenu({
      ...place,
      title: one ? format.title(clip) : t('lib.fileCount', { count: clips.length }),
      items: [
        one && isText(clip) && { icon: 'fileText', label: t('files.editText'), hint: t('key.enter'), run: () => this.app.editText(clip) },
        one && isOffice(clip) && { icon: 'eye', label: t('office.show'), hint: t('key.enter'), run: () => this.app.viewOffice(clip) },
        one && isPdf(clip) && this.app.state.pageForge && {
          icon: 'filePdf', label: t('docs.openInPageForge'), hint: t('key.enter'), run: () => this.app.actions.openInPageForge(clip),
        },
        one && usable(clip) && {
          icon: openIcon(clip),
          label: clip.kind === 'file' ? t('lib.openWith') : t('lib.open'),
          hint: isText(clip) || isOffice(clip) || (isPdf(clip) && this.app.state.pageForge) ? undefined : t('key.enter'),
          run: () => (clip.kind === 'file' ? this.app.actions.openOutside(clip) : this.open(clip.id)),
        },
        one && editable(clip) && { icon: 'scissors', label: t('lib.edit'), hint: hintOf('edit'), run: () => this.edit(clip.id) },
        one && retouchable(clip) && { icon: 'magicWand', label: t('picture.edit'), hint: hintOf('edit'), run: () => this.app.editPicture(clip) },
        {
          icon: 'heart',
          tint: 'liked',
          hint: hintOf('favorite'),
          label: clips.every((c) => c.favorite) ? t('lib.unfavorite') : t('lib.addFavorite'),
          run: () => actions.favorite(clips),
        },
        '-',
        one && { icon: 'title', label: t('lib.name'), hint: hintOf('rename'), run: () => actions.name(clip) },
        { icon: 'folder', label: t('folders.moveTo'), run: () => this.moveMenu(clips, place) },
        {
          icon: 'category',
          label: t('lib.categoryMenu'),
          hint: hintOf('category'),
          run: () => pickCategory(this.app, clips, place),
        },
        { icon: 'tag', label: t('lib.tagsMenu'), hint: hintOf('tags'), run: () => actions.tag(clips) },
        ...(one ? clip.tags : []).map((tag) => ({
          icon: 'close',
          label: t('lib.untag', { tag }),
          run: () => actions.untag(clips, tag),
        })),
        '-',
        one && { icon: 'pencil', label: t('lib.renameFile'), run: () => actions.rename(clip) },
        one && { icon: 'folder', label: t('lib.reveal'), run: () => actions.reveal(clip) },
        one && { icon: 'copy', label: t('lib.copyPath'), run: () => actions.copyPath(clip) },
        clips.some(compressible) && {
          icon: 'compress',
          label: t('storage.compressMenu'),
          detail: t('storage.half'),
          run: () => openStorage(this.app, clips.map((c) => c.id)),
        },
        clips.some((c) => c.isNew) && {
          icon: 'check',
          label: t('lib.markSeen'),
          run: () => this.markSeen(clips),
        },
        '-',
        {
          icon: clips.every((c) => c.locked) ? 'lockOpen' : 'lock',
          label: clips.every((c) => c.locked) ? t('privacy.unlockItem') : t('privacy.lockItem'),
          run: () => lockFiles(this.app, clips, !clips.every((c) => c.locked)),
        },
        '-',
        { icon: 'trash', label: t('lib.trash'), hint: t('key.delete'), danger: true, run: () => actions.trash(clips) },
      ],
    });
  }

  startPreview(clip, thumb) {
    if (this.preview?.clip.id === clip.id && thumb.contains(this.preview.el)) return;
    this.stopPreview();
    this.previewTimer = setTimeout(() => {
      // The card may have been rebuilt, or hidden, meanwhile.
      const now = this.cards.get(clip.id)?.querySelector('.thumb');
      if (!now) return;
      this.preview = new Preview(this.app.clip(clip.id) || clip);
      this.preview.moveTo(now);
    }, PREVIEW_DELAY);
  }

  /** A card rebuilt under the pointer keeps its preview where it was. */
  keepPreview(clip, thumb) {
    if (this.preview?.clip.id === clip.id) this.preview.moveTo(thumb);
  }

  stopPreview() {
    clearTimeout(this.previewTimer);
    this.preview?.dispose();
    this.preview = null;
  }

  key(event) {
    const key = event.key.toLowerCase();
    if (event.ctrlKey && key === 'i') {
      event.preventDefault();
      this.toggleInfo();
      return;
    }
    if (event.ctrlKey && key === 'f') {
      event.preventDefault();
      this.search.select();
      return;
    }
    if (event.target.matches('input')) {
      if (key === 'escape') event.target.blur();
      return;
    }
    if (event.ctrlKey && key === 'a') {
      event.preventDefault();
      this.select(this.visible.map((clip) => clip.id));
      return;
    }
    const clips = this.selection();
    const action = actionOf(event, 'library');
    if (action === 'rename' && clips.length === 1) {
      event.preventDefault();
      this.app.actions.name(clips[0]);
    } else if (action === 'tags' && clips.length) {
      event.preventDefault();
      this.app.actions.tag(clips);
    } else if (action === 'category' && clips.length) {
      event.preventDefault();
      const place = this.pointer
        ? { ...this.pointer, keyboard: true }
        : { anchor: this.bar.querySelector('.pick-category'), keyboard: true };
      pickCategory(this.app, clips, place);
    } else if (action === 'edit' && clips.length === 1 && editable(clips[0])) {
      event.preventDefault();
      this.edit(clips[0].id);
    } else if (action === 'edit' && clips.length === 1 && retouchable(clips[0])) {
      event.preventDefault();
      this.app.editPicture(clips[0]);
    } else if (action === 'favorite' && clips.length) this.app.actions.favorite(clips);
    else if (key === 'escape') this.select([]);
    else if (key === 'enter' && event.target.matches('.card, .list-row')) this.open(this.focused);
    else if (key === 'delete' && clips.length) this.app.actions.trash(clips);
  }
}
