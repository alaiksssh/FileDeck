// The status bar at the bottom of the window: what runs in the background (reading the folders, the
// job of the moment with its bar), the hint of the editor tool, an update (offered, its download, then
// a link to install it), the files shown and selected, and the free space of the disks that hold the
// library. Progress only moves its bar.
import { h, icon, call } from './dom.js';
import { t, bytes, decimal } from './i18n.js';
import { openUpdate, installFromStatus, onUpdateShare, updateShare } from './update.js';

export function createStatus(app, el) {
  const texts = { hint: '', counts: '' };
  let job = null;
  let shown = '';

  const bar = h('i');
  const percent = h('span', { class: 'status-percent' });
  const cancel = h('button', { class: 'status-link', onClick: () => call('cancelJob') }, t('common.cancel'));
  const updateBar = h('i');
  const updatePercent = h('span', { class: 'status-percent' });
  const showUpdateShare = (share) => {
    updateBar.style.width = `${Math.round(share * 100)}%`;
    updatePercent.textContent = t('common.percent', { n: Math.round(share * 100) });
  };
  onUpdateShare(showUpdateShare);

  const busy = (text) => h('span', { class: 'status-item' }, h('i', { class: 'status-spin', 'aria-hidden': 'true' }), text);
  const openButton = (text) => h('button', { class: 'status-open', title: t('update.openTitle'), onClick: () => openUpdate(app) },
    icon('refresh'), text);

  function render() {
    const { scanned, scan, disks = [], update } = app.state;
    const key = JSON.stringify([scanned, scan, disks, job?.label, texts, update]);
    if (key === shown) return;
    shown = key;
    el.replaceChildren(...[
      // A scan after the first one shows too: adding a whole disk takes a long time to read.
      scan?.root ? busy(t('lib.readingFolder', { folder: scan.root }))
        : scan?.total ? busy(t('lib.readingFiles', { done: decimal(scan.done, 0), total: decimal(scan.total, 0) }))
          : !scanned && busy(t('lib.reading')),
      job && h('span', { class: 'status-item status-job' },
        h('span', { class: 'status-name' }, job.label), h('span', { class: 'status-bar' }, bar), percent, cancel),
      h('span', { class: 'grow' }),
      texts.hint && h('span', { class: 'status-item status-hint' }, texts.hint),
      update?.ready && h('span', { class: 'status-item status-update' },
        openButton(t('update.ready', { version: update.version })),
        h('button', { class: 'status-link', title: t('update.restartTitle'), onClick: () => installFromStatus() }, t('update.restart'))),
      update?.offered && h('span', { class: 'status-item status-update' }, openButton(t('update.available', { version: update.version }))),
      update && !update.ready && !update.offered && !update.failed && h('span', { class: 'status-item status-update' },
        openButton(t(update.waiting ? 'update.statusWaiting' : 'update.statusDownloading', { version: update.version })),
        h('span', { class: 'status-bar' }, updateBar), updatePercent),
      texts.counts && h('span', { class: 'status-item' }, texts.counts),
      ...disks.map((disk) => h('span', { class: `status-item ${disk.low ? 'low' : ''}`, title: disk.root },
        icon('drive'), t('status.free', { drive: disk.root.replace(/\$/, ''), size: bytes(disk.free) }))),
    ].filter(Boolean));
    progress(job?.value || 0);
    if (update && !update.ready) showUpdateShare(updateShare(update));
  }

  function progress(value) {
    bar.style.width = `${Math.round(value * 100)}%`;
    percent.textContent = t('common.percent', { n: Math.round(value * 100) });
  }

  window.bridge.onJob((value) => {
    job = value && { label: value.label || t('status.working'), value: 0 };
    render();
  });
  window.bridge.onProgress((value) => {
    if (!job) return;
    job.value = Math.min(1, Math.max(0, value));
    progress(job.value);
  });
  app.subscribe(render);
  render();

  return {
    /** `hint` (the editor tool) or `counts` (the files shown and selected). */
    set(name, text) {
      if (texts[name] === text) return;
      texts[name] = text;
      render();
    },
  };
}
