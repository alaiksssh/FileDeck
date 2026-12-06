import { t } from './i18n.js';
import { keyOf } from './keys.js';

const both = (a, b) => `${keyOf(a)} / ${keyOf(b)}`;

// Every shortcut of the app, grouped as on screen. Keys without words, such as "F", show as they are.
export const shortcutList = () => [
  [t('sc.library'), [
    [t('key.dblclick'), t('sc.open')],
    [t('key.enter'), t('sc.open')],
    ['Ctrl + K', t('palette.title')],
    ['Ctrl + F', t('lib.find')],
    ['Ctrl + I', t('info.title')],
    ['Ctrl + A', t('sc.selectAll')],
    [t('key.ctrlClick'), t('sc.several')],
    [t('key.shiftClick'), t('sc.range')],
    [keyOf('rename'), t('actions.nameTitle')],
    [keyOf('tags'), t('lib.tags')],
    [keyOf('category'), t('sc.category')],
    [keyOf('favorite'), t('sc.favorite')],
    [t('key.delete'), t('sc.trash')],
  ]],
  [t('sc.sorting'), [
    [t('sc.dragFileKey'), t('sc.dragFile')],
    [t('sc.dragFolderKey'), t('sc.dragFolder')],
    [t('sc.dragTagKey'), t('sc.dragTag')],
    [t('sc.dropExplorerKey'), t('sc.dropExplorer')],
    [t('sc.dragOutKey'), t('sc.dragOut')],
    [t('sc.tagClickKey'), t('sc.tagClick')],
  ]],
  [t('sc.viewer'), [
    [`${t('key.space')} / K`, t('sc.playPause')],
    ['← →', t('sc.skip')],
    ['J / L', t('sc.longSkip')],
    ['Shift + ← →', t('sc.otherFile')],
    [t('key.pages'), t('sc.otherFile')],
    [t('key.homeEnd'), t('sc.ends')],
    ['↑ ↓', t('viewer.volume')],
    ['M', t('sc.muteAll')],
    ['< >', t('viewer.speed')],
    [keyOf('favorite'), t('sc.favorite')],
    ['Ctrl + I', t('viewer.details')],
    [`${t('key.dblclick')} / F11`, t('sc.window')],
    ['P', t('viewer.pip')],
    [t('key.escape'), t('viewer.close')],
  ]],
  // The editor, opened with E on a video.
  [t('sc.editorGroup'), [
    [keyOf('edit'), t('sc.edit')],
    [keyOf('playPause'), t('sc.playPause')],
    ['← →', t('sc.frames')],
    ['Ctrl + ← →', t('sc.skip')],
    [keyOf('mark'), t('sc.mark')],
    [`${keyOf('toolSelect')} / ${keyOf('toolRazor')} / ${keyOf('toolRange')}`, t('sc.tools')],
    [keyOf('split'), t('sc.split')],
    [both('zoneStart', 'zoneEnd'), t('sc.zone')],
    [t('sc.dragEndKey'), t('sc.dragEnd')],
    [t('key.drag'), t('sc.move')],
    [keyOf('mute'), t('sc.mute')],
    [keyOf('transition'), t('sc.transition')],
    [t('key.delete'), t('sc.delete')],
    ['Ctrl + C / V / D', t('sc.clipboard')],
    [both('undo', 'redo'), t('sc.undo')],
    [keyOf('overwrite'), t('sc.overwrite')],
    [keyOf('saveCopy'), t('save.copy')],
    [`F11 / Alt + ${t('key.enter')}`, t('sc.videoFull')],
    [t('key.ctrlWheel'), t('sc.zoomTimeline')],
  ]],
];
