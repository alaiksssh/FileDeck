// Locking, from the menus of files and folders and from the left column. Locked things need the PIN
// (main/privacy.js keeps it hashed and leaves them out of the state until it is typed). The first lock
// asks for a PIN; so does the first start after hidden things of 1.5.1 became locked (askOrphans).
import { h, button, toast } from './dom.js';
import { openDialog, dialogHead } from './dialogs.js';
import { t } from './i18n.js';
import { pinCells } from '/shared/pinCells.mjs';

const PIN = /^\d{4,8}$/;

/**
 * Asks for a PIN, once or several times (`fields`: one `{ label, length }` per field). Each is typed
 * as on a SIM card, a box per digit. `length` is the number of digits when it is known: the PIN in
 * use, or 'same' for the field that repeats the one before it. A field goes on to the next as soon as
 * it is full, and the last one sends the dialog, without Enter; a new PIN (4 to 8 digits, its length
 * not known) goes on with Enter. `submit(values)` gives an error text to show in the dialog, which
 * then stays open with its fields emptied, or nothing to close it. Resolves to whether it closed by
 * a success.
 */
export function askPin({ title, text, fields = [{ label: t('privacy.pin') }], action, submit }) {
  return new Promise((resolve) => {
    let done = false;
    const inputs = fields.map(() => h('input', { class: 'pin-field', type: 'password' }));
    const lengthOf = (i) => {
      const { length } = fields[i];
      if (length === 'same') return inputs[i - 1].value.length || null;
      return length || null;
    };
    const next = (input) => inputs[inputs.indexOf(input) + 1];
    const boxes = inputs.map((input, i) => pinCells(input, {
      lengthOf: () => lengthOf(i),
      onFull: (full) => {
        if (next(full)) next(full).focus();
        else send({ auto: true });
      },
    }));
    // The repeat field takes as many boxes as the new PIN has digits.
    inputs.forEach((input, i) => {
      if (fields[i + 1]?.length === 'same') input.addEventListener('input', () => boxes[i + 1].repaint());
    });
    const note = h('p', { class: 'pin-note', role: 'alert', hidden: true });
    const confirm = button({ label: action, class: 'primary', onClick: () => send() });
    const send = async ({ auto = false } = {}) => {
      // One answer at a time: an Enter typed while the PIN sent by itself is checked would count twice.
      if (confirm.disabled) return;
      confirm.disabled = true;
      const error = await submit(inputs.map((input) => input.value));
      confirm.disabled = false;
      if (!error) {
        done = true;
        dialog.close();
        if (auto) swallowEnter();
        return;
      }
      note.textContent = error;
      note.hidden = false;
      // As on a phone: the boxes empty for another try, from the first one.
      for (const input of inputs) input.value = '';
      boxes.forEach((box) => box.repaint());
      inputs[0].focus();
    };
    for (const input of inputs) {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        // Closing restores focus to the opener, which this Enter would otherwise click.
        event.preventDefault();
        event.stopPropagation();
        if (next(input)) next(input).focus();
        else send();
      });
    }
    const dialog = openDialog(
      dialogHead({ title, symbol: 'lock' }),
      text && h('p', {}, text),
      ...fields.map(({ label }, i) => h('label', { class: 'pin-row' }, h('span', {}, label), boxes[i])),
      note,
      h('div', { class: 'dialog-actions' },
        button({ label: t('common.cancel'), onClick: () => dialog.close() }),
        confirm),
    );
    inputs[0].focus();
    dialog.addEventListener('close', () => resolve(done));
  });
}

/**
 * After a PIN sent by itself, an Enter typed out of habit would reach the button the dialog gives
 * the focus back to: the padlock, which would lock everything again. It is dropped for a moment.
 */
function swallowEnter() {
  const drop = (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('keydown', drop, true);
  setTimeout(() => window.removeEventListener('keydown', drop, true), 1500);
}

/** A new PIN typed twice; `current`, the length of the one in use, asks for it first, to change it. */
function newPinFields(current) {
  return [
    ...(current !== false ? [{ label: t('privacy.currentPin'), length: current }] : []),
    { label: t('privacy.newPin') },
    { label: t('privacy.repeatPin'), length: 'same' },
  ];
}

/** The length of the PIN in use, when it is known. */
const pinLength = (app) => app?.rawState.privacy?.pinLength || null;

function checkNew(next, again) {
  if (!PIN.test(next)) return t('privacy.pinFormat');
  if (next !== again) return t('privacy.pinsDiffer');
  return null;
}

/** The PIN to lock with: made now if there is none yet. Resolves to whether there is one. */
export async function ensurePin(app) {
  if (app.rawState.privacy?.pin) return true;
  return askPin({
    title: t('privacy.createTitle'),
    text: t('privacy.createText'),
    fields: newPinFields(false),
    action: t('privacy.create'),
    submit: async ([next, again]) => checkNew(next, again) || (await window.bridge.setPin(next)).error,
  });
}

export async function changePin(app) {
  const current = Boolean(app.rawState.privacy?.pin);
  const changed = await askPin({
    title: current ? t('privacy.changeTitle') : t('privacy.createTitle'),
    text: current ? '' : t('privacy.createText'),
    fields: newPinFields(current ? pinLength(app) : false),
    action: current ? t('privacy.change') : t('privacy.create'),
    submit: async (values) => {
      const [old, next, again] = current ? values : [undefined, ...values];
      return checkNew(next, again) || (await window.bridge.setPin(next, old)).error;
    },
  });
  if (changed) toast(t('privacy.pinSaved'));
}

/** No more PIN: every lock is taken off, and what was locked shows again. */
export async function removePin(app) {
  const removed = await askPin({
    title: t('privacy.removeTitle'),
    text: t('privacy.removeText'),
    fields: [{ label: t('privacy.pin'), length: pinLength(app) }],
    action: t('privacy.remove'),
    submit: async ([pin]) => (await window.bridge.removePin(pin)).error,
  });
  if (removed) toast(t('privacy.pinRemoved'));
}

export function unlock(app) {
  return askPin({
    title: t('privacy.unlockTitle'),
    text: t('privacy.unlockText'),
    action: t('privacy.unlock'),
    fields: [{ label: t('privacy.pin'), length: pinLength(app) }],
    submit: async ([pin]) => (await window.bridge.unlock(pin)).error,
  });
}

export function lockAgain() {
  window.bridge.lock();
  toast(t('privacy.lockedAgain'));
}

/** Locks files (a PIN is made first if needed), or takes their lock off. */
export async function lockFiles(app, clips, locked) {
  if (locked && !(await ensurePin(app))) return;
  const { error } = await window.bridge.update(clips.map((clip) => clip.id), { locked });
  if (error) toast(error, 'error');
  else if (locked) lockedNow(t('privacy.lockedToast', { count: clips.length }));
}

/** What was just locked goes out of sight at once, with everything else locked. */
function lockedNow(text) {
  window.bridge.lock();
  toast(text);
}

export async function setFolder(app, dir, change) {
  if (change.locked && !(await ensurePin(app))) return;
  const { error } = await window.bridge.setFolderPrivacy(dir, change);
  if (error) toast(error, 'error');
  else if (change.locked) lockedNow(t('privacy.folderLocked'));
}

/**
 * Things hidden before 1.6.0 are locked now, and no PIN opens them yet: the user makes one, once,
 * at the start. Cancelled, they stay out of sight, and the dialog comes back at the next start.
 */
let orphansAsked = false;
export async function askOrphans(app) {
  if (orphansAsked || !app.rawState.privacy?.orphans) return;
  orphansAsked = true;
  const made = await askPin({
    title: t('privacy.orphansTitle'),
    text: t('privacy.orphansText'),
    fields: newPinFields(false),
    action: t('privacy.create'),
    submit: async ([next, again]) => checkNew(next, again) || (await window.bridge.setPin(next)).error,
  });
  if (made) toast(t('privacy.pinSaved'));
}
