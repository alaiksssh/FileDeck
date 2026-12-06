// The command palette (Ctrl+K): a few letters find a command, a file, a folder, a category or a tag.
// Its items are built when it opens and nothing runs while it is closed.
import { h, icon, call } from './dom.js';
import { t, language } from './i18n.js';
import * as format from './format.js';
import { rankItems } from '/shared/palette.mjs';
import { LANGUAGES } from '/shared/i18n.mjs';
import { THEME_BASES, THEME_ACCENTS } from './themes.js';
import { openSettings } from './dialogs.js';
import { openStorage } from './storage.js';

function itemsOf(app) {
  const { library, viewer } = app;
  const { clips, categories = [], tags = [], tree = [] } = app.state;
  // Lists and filters belong to the library: the viewer closes first.
  const inLibrary = (run) => () => {
    if (viewer.on) viewer.close();
    run();
  };
  const command = (symbol, label, run, hint = '') => ({ icon: symbol, label, run, hint, weight: 0 });
  const folders = [];
  const walk = (nodes, trail) => {
    for (const node of nodes) {
      folders.push({ node, trail });
      walk(node.children, [...trail, node.name]);
    }
  };
  walk(tree, []);
  const tagNames = [...new Set([...tags, ...clips.flatMap((clip) => clip.tags)])];
  return [
    command('grid', t('lib.allMedia'), inLibrary(() => library.clearFilters())),
    command('heart', t('lib.favorites'), inLibrary(() => library.showView('favorites'))),
    command('list', t('lib.listView'), inLibrary(() => library.setLayout('list'))),
    command('grid', t('lib.gridView'), inLibrary(() => library.setLayout('grid'))),
    command('info', t('info.title'), inLibrary(() => library.toggleInfo()), 'Ctrl+I'),
    command('gear', t('settings.title'), () => openSettings(app)),
    command('drive', t('storage.title'), () => openStorage(app)),
    command('plus', t('settings.addFolder'), () => library.addRoot()),
    command('keyboard', t('settings.showShortcuts'), () => call('showShortcuts')),
    command('refresh', t('lib.refresh'), () => call('rescan')),
    ...THEME_BASES.map((theme) => ({ ...command('image', t('palette.theme', { name: theme.name }), () => call('setTheme', theme.id)), weight: 1 })),
    ...THEME_ACCENTS.map((accent) => ({ ...command('image', t('palette.accent', { name: accent.name }), () => call('setAccent', accent.id)), weight: 1 })),
    ...LANGUAGES.filter(({ id }) => id !== language)
      .map(({ id, name }) => ({ ...command('title', name, () => call('setLanguage', id)), detail: t('settings.language'), weight: 1 })),
    ...folders.map(({ node, trail }) => ({
      icon: trail.length ? 'folder' : 'drive',
      label: node.name,
      detail: trail.join(' › ') || t('palette.folder'),
      weight: 1,
      run: inLibrary(() => library.openDir(node.path)),
    })),
    ...categories.map((name) => ({ icon: 'category', label: name, detail: t('palette.category'), weight: 1, run: inLibrary(() => library.openCategory(name)) })),
    ...tagNames.map((name) => ({ icon: 'tag', label: `#${name}`, detail: t('palette.tag'), weight: 1, run: inLibrary(() => library.chooseTag(name)) })),
    ...clips.filter((clip) => !clip.broken || clip.kind === 'image').map((clip) => ({
      icon: clip.kind === 'image' ? 'image' : 'film',
      label: format.title(clip),
      detail: [clip.dir.split(/[\\/]/).at(-1), clip.kind === 'video' && format.duration(clip.duration)].filter(Boolean).join(' · '),
      keywords: [clip.name, clip.category, ...clip.tags.map((tag) => `#${tag}`)].join(' '),
      weight: 2,
      needsQuery: true,
      run: () => app.openClip(clip.id),
    })),
  ];
}

export function openPalette(app) {
  if (document.querySelector('dialog[open]')) return;
  const items = itemsOf(app);
  let shown = [];
  let active = 0;

  const list = h('div', { class: 'palette-list', role: 'listbox' });
  const input = h('input', {
    class: 'field palette-input',
    placeholder: t('palette.placeholder'),
    'aria-label': t('palette.title'),
    spellcheck: 'false',
    onInput: () => {
      active = 0;
      render();
    },
    onKeydown: (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!shown.length) return;
        active = (active + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
        paint();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        run(shown[active]);
      }
    },
  });
  const dialog = h('dialog', { class: 'palette' }, input, list,
    h('div', { class: 'palette-keys' }, t('palette.keys')));
  dialog.addEventListener('close', () => dialog.remove());
  // A click outside the box closes it, as in other apps.
  dialog.addEventListener('pointerdown', (event) => {
    if (event.target === dialog) dialog.close();
  });
  document.body.append(dialog);
  dialog.showModal();
  input.focus();

  function run(item) {
    if (!item) return;
    dialog.close();
    item.run();
  }

  function render() {
    shown = rankItems(items, input.value);
    list.replaceChildren(...(shown.length ? shown.map((item, i) => h('button', {
      class: 'palette-item',
      role: 'option',
      tabindex: -1,
      onPointermove: () => {
        if (active === i) return;
        active = i;
        paint();
      },
      onClick: () => run(item),
    }, icon(item.icon), h('span', { class: 'palette-label' }, item.label),
    item.detail && h('small', {}, item.detail),
    item.hint && h('kbd', {}, item.hint))) : [h('p', { class: 'palette-empty' }, t('palette.nothing'))]));
    paint();
  }

  function paint() {
    [...list.children].forEach((el, i) => el.setAttribute('aria-selected', String(i === active)));
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }

  render();
}
