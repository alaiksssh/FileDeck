// Saving what the editor made: over the file (the original goes to the Recycle Bin) or as a copy
// next to it. These are the only ways a montage leaves MediaDeck: there is no export.
import { h, icon, button, call } from './dom.js';
import { openDialog, dialogHead } from './dialogs.js';
import * as format from './format.js';
import { VIDEO, totalLength } from '/shared/pieces.mjs';
import { audibleTracks } from '/shared/edit.mjs';
import { t } from './i18n.js';

let reportProgress = null;
window.bridge.onProgress((value, phase) => reportProgress?.(value, phase));

/** What the dialog says before saving: the length, the tracks left out, and what becomes of the file. */
function summary(clip, edit, analysis, { overwrite }) {
  const audible = audibleTracks(edit.tracks);
  const count = audible.filter(Boolean).length;
  const nameOf = (i) => edit.tracks[i].name || analysis?.tracks[i]?.label || t('track.n', { n: i + 1 });
  const dropped = edit.tracks.flatMap((_, i) => (audible[i] ? [] : [nameOf(i)]));
  const length = totalLength(edit.pieces.filter((piece) => piece.lane === VIDEO || (audible[piece.lane] && !piece.muted)));
  const separate = h('input', { type: 'checkbox', checked: count > 1 });
  const body = h('div', {},
    h('p', {}, t(overwrite ? 'save.overwriteText' : 'save.copyText', { length: format.duration(length, 1) })),
    dropped.length > 0 && h('div', { class: 'notice warn' },
      icon('muted'),
      h('span', {}, h('b', {}, t('overwrite.dropped')), dropped.join(', '))),
    overwrite && h('div', { class: 'notice warn' },
      icon('trash'),
      h('span', {}, h('b', {}, t('save.toBin')), t('save.toBinText', { size: format.bytes(clip.size) }))),
    count > 1 && h('label', { class: 'switch' },
      h('span', {}, t('overwrite.separate'), h('small', {}, t('overwrite.separateText'))),
      separate));
  return { body, separate };
}

/**
 * The dialog of one way to save. `method` is the IPC call ('overwrite' or 'saveCopy'). It cannot be
 * closed while ffmpeg runs; Cancel stops the job.
 */
function openSave(method, clip, edit, analysis, { onRunning, onSaved }) {
  const overwrite = method === 'overwrite';
  const { body, separate } = summary(clip, edit, analysis, { overwrite });
  const actions = h('div', { class: 'dialog-actions' });
  const dialog = openDialog(dialogHead({ title: t(overwrite ? 'overwrite.title' : 'save.copyDialog'), symbol: overwrite ? 'save' : 'copy' }), body, actions);

  let running = false;
  dialog.addEventListener('cancel', (event) => {
    if (running) event.preventDefault();
  });

  const start = async () => {
    running = true;
    onRunning(true);
    const bar = h('progress', { max: 1, value: 0 });
    const status = h('p', {}, t('overwrite.saving'));
    reportProgress = (value, phase) => {
      bar.value = value;
      const percent = t('common.percent', { n: Math.round(value * 100) });
      if (phase === 'source') status.textContent = t('overwrite.checkSource', { percent });
      else if (phase === 'check') status.textContent = value < 1 ? t('overwrite.checkNew', { percent }) : t('overwrite.replacing');
      else status.textContent = value < 1 ? t('overwrite.progress', { percent }) : t('overwrite.checking');
    };
    const request = { separate: separate.checked, edit, labels: analysis?.tracks.map((track) => track.label) };
    body.replaceChildren(status, bar);
    actions.replaceChildren(button({ label: t('common.cancel'), onClick: () => call('cancelJob') }));

    const { ok, value, error } = await call(method, clip.id, request);
    running = false;
    reportProgress = null;
    onRunning(false);
    if (!ok) {
      body.replaceChildren(h('p', {}, error));
      actions.replaceChildren(button({ label: t('common.close'), onClick: () => dialog.close() }));
      return;
    }
    dialog.close();
    if (!value.canceled) await onSaved(value);
  };

  actions.append(
    button({ label: t('common.cancel'), autofocus: true, onClick: () => dialog.close() }),
    overwrite
      ? button({ icon: 'save', label: t('overwrite.go'), class: 'danger solid', onClick: start })
      : button({ icon: 'copy', label: t('save.copyGo'), class: 'primary', onClick: start }),
  );
}

export function openOverwrite(clip, edit, analysis, handlers) {
  openSave('overwrite', clip, edit, analysis, handlers);
}

export function openSaveCopy(clip, edit, analysis, handlers) {
  openSave('saveCopy', clip, edit, analysis, handlers);
}
