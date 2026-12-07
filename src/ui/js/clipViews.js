// The list view of the library (one row per file, columns that sort) and the info panel of the
// selected files. Rows take the same clicks, menus and drags as cards; they play no preview.
import { h, icon, call } from './dom.js';
import * as format from './format.js';
import { t, decimal } from './i18n.js';
import { fileType } from '/shared/fileTypes.mjs';

/** Columns of the list: [class, heading, sort when clicked, sort when clicked again]. */
const COLUMNS = [
  ['title', t('list.title'), 'name', 'name'],
  ['folder', t('list.folder'), 'folder', 'folder'],
  ['duration', t('list.duration'), 'longest', 'shortest'],
  ['size', t('list.size'), 'largest', 'largest'],
  ['quality', t('list.quality'), null, null],
  ['date', t('list.date'), 'newest', 'oldest'],
];

const quality = (clip) => (clip.height ? `${clip.width}×${clip.height}` : '');
const folderName = (clip) => clip.dir?.split(/[\\/]/).filter(Boolean).at(-1) || '';
export const thumbSrc = (clip) => `/thumb/${clip.id}?${clip.key}${clip.thumb === null ? '' : `-${clip.thumb}`}`;
/** Whether the file can be shown: a video still being written or unreadable cannot. */
export const viewable = (clip) => clip.kind !== 'file' && !clip.busy && Boolean(clip.key) && (!clip.broken || clip.kind === 'image');
/** Whether the file can be opened: in the viewer, or for any other file, in its Windows program. */
export const usable = (clip) => viewable(clip) || (clip.kind === 'file' && !clip.busy && Boolean(clip.key));

/** The name of what a file is: video, picture, or the type of any other file (PDF, archive...). */
export function kindName(clip) {
  if (clip.kind === 'video') return t('info.video');
  if (clip.kind === 'image') return t('info.image');
  return t(`fileType.${fileType(clip.ext).type}`);
}

/** The icon of a file: a film, a picture, or that of its type. */
export function kindIcon(clip) {
  if (clip.kind === 'video') return 'film';
  if (clip.kind === 'image') return 'image';
  return fileType(clip.ext).icon;
}

export function listHead(library) {
  return h('div', { class: 'list-head', role: 'row' }, h('span', { class: 'list-thumb' }),
    ...COLUMNS.map(([name, label, first, second]) => {
      const on = Boolean(first) && (library.sort === first || library.sort === second);
      const reversed = on && library.sort === second && second !== first;
      return h(first ? 'button' : 'span', {
        class: `list-col list-${name} ${on ? 'sorted' : ''} ${reversed ? 'reversed' : ''}`,
        onClick: first ? () => library.setSort(library.sort === first && second !== first ? second : first) : undefined,
      }, label, on && icon('down'));
    }),
    h('span', { class: 'list-col list-tags' }, t('lib.tags')),
    h('span', { class: 'list-more' }));
}

/** The button at the end of a row: the menu of the file or folder, as a right click opens it. */
const moreButton = () => h('button', { class: 'btn ghost icon-only list-more', title: t('lib.more'), tabindex: -1 }, icon('more'));

/**
 * A folder in the list of a folder (the list is then a file explorer): a click opens it. `up` is the
 * line that goes back to the parent. `count` is how many files it holds, its folders included.
 */
export function folderRow({ dir, name, count, up = false, onOpen, onMenu }) {
  return h('div', {
    class: `list-row dir-row ${up ? 'up' : ''}`,
    role: 'row',
    tabindex: 0,
    'data-folder': dir,
    title: dir,
    onClick: (event) => (event.target.closest('.list-more') ? onMenu(event) : onOpen()),
    onKeydown: (event) => {
      if (event.key === 'Enter') onOpen();
    },
    onContextmenu: (event) => (up ? event.preventDefault() : onMenu(event)),
  },
  h('span', { class: 'list-thumb file-thumb folder-thumb' }, icon(up ? 'back' : 'folder')),
  h('span', { class: 'list-col list-title' }, h('b', {}, up ? '..' : name)),
  h('span', { class: 'list-col list-folder' }),
  h('span', { class: 'list-col list-duration' }),
  h('span', { class: 'list-col list-size' }, up ? '' : t('lib.fileCount', { count })),
  h('span', { class: 'list-col list-quality' }),
  h('span', { class: 'list-col list-date' }),
  h('span', { class: 'list-col list-tags' }),
  up ? h('span', { class: 'list-more' }) : moreButton());
}

export function listRow(library, clip, handlers) {
  return h('div', {
    class: 'list-row',
    role: 'row',
    tabindex: 0,
    'data-id': clip.id,
    'aria-label': format.title(clip),
    ...handlers,
  },
  h('span', { class: `list-thumb ${clip.kind === 'file' ? 'file-thumb' : ''}` }, clip.kind === 'file' && icon(kindIcon(clip)), viewable(clip) && h('img', {
    src: thumbSrc(clip),
    loading: 'lazy',
    draggable: 'false',
    alt: '',
    onError: (event) => event.target.remove(),
  })),
  // Any other file shows its extension, as an explorer does: server.properties is not server.json.
  h('span', { class: 'list-col list-title' }, clip.favorite && icon('heartOn'), h('b', {}, format.title(clip),
    clip.kind === 'file' && !clip.title && clip.ext && h('span', { class: 'list-ext' }, `.${clip.ext}`))),
  h('span', { class: 'list-col list-folder', title: clip.dir }, folderName(clip)),
  h('span', { class: 'list-col list-duration' }, clip.kind === 'video' ? format.duration(clip.duration) : icon(kindIcon(clip))),
  h('span', { class: 'list-col list-size' }, format.bytes(clip.size)),
  h('span', { class: 'list-col list-quality' }, quality(clip)),
  h('span', { class: 'list-col list-date' }, format.when(clip.date)),
  h('span', { class: 'list-col list-tags' }, clip.tags.map((tag) => `#${tag}`).join(' ')),
  moreButton());
}

const row = (label, value) => value !== '' && value !== null && value !== undefined
  && [h('dt', {}, label), h('dd', {}, value)];

/** What the info panel shows: one file in detail, or the sum of several. */
export function infoPanel(app, clips) {
  if (!clips.length) return [h('p', { class: 'info-empty' }, icon('info'), t('info.none'))];
  if (clips.length > 1) {
    const duration = clips.reduce((sum, clip) => sum + clip.duration, 0);
    const size = clips.reduce((sum, clip) => sum + clip.size, 0);
    return [
      h('h2', {}, t('lib.selected', { count: clips.length })),
      h('dl', {}, ...[duration > 0 && row(t('list.duration'), format.duration(duration)), row(t('list.size'), format.bytes(size))].flat().filter(Boolean)),
    ];
  }
  const [clip] = clips;
  const video = clip.kind === 'video';
  // Under 1 Mbit/s, kbit/s: a small video would read "0 Mbit/s".
  const bits = video && clip.duration > 0 ? (clip.size * 8) / clip.duration : 0;
  const bitrate = !bits ? '' : bits >= 1e6 ? `${Math.round(bits / 1e6)} Mbit/s` : `${Math.round(bits / 1e3)} kbit/s`;
  const fps = video && clip.fps ? `, ${t('info.fps', { fps: decimal(clip.fps, Number.isInteger(Math.round(clip.fps * 100) / 100) ? 0 : 2) })}` : '';
  const tracks = (clip.audio || []).map((track, i) => track.name || track.codec?.toUpperCase() || t('info.track', { n: i + 1 }));
  return [
    viewable(clip) && h('img', { class: 'info-thumb', src: thumbSrc(clip), alt: '' }),
    h('h2', {}, format.title(clip)),
    h('p', { class: 'info-file' }, `${clip.name}.${clip.ext}`),
    h('dl', {}, ...[
      row(t('info.kind'), kindName(clip)),
      row(t('list.folder'), folderName(clip)),
      row(t('list.date'), format.when(clip.date)),
      video && row(t('list.duration'), format.duration(clip.duration, 1)),
      row(t('list.size'), format.bytes(clip.size)),
      row(t('info.picture'), clip.width ? `${clip.width}×${clip.height}${fps}` : ''),
      video && row(t('info.codec'), [clip.codec?.toUpperCase(), bitrate].filter(Boolean).join(', ')),
      video && row(t('info.tracks'), tracks.length ? tracks.join(', ') : t('info.noTrack')),
      row(t('info.category'), clip.category || ''),
      row(t('lib.tags'), clip.tags.map((tag) => `#${tag}`).join(' ')),
    ].flat().filter(Boolean)),
    h('p', { class: 'info-path' }, clip.path),
    h('div', { class: 'info-actions' },
      h('button', { class: 'btn ghost', onClick: () => call('copyPath', clip.id) }, icon('copy'), t('lib.copyPath')),
      h('button', { class: 'btn ghost', onClick: () => call('reveal', clip.id) }, icon('folder'), t('lib.reveal'))),
  ];
}
