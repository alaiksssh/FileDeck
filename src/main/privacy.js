// Hidden and locked files and folders. A hidden one only leaves the page until the user asks to see
// hidden things again. A locked one needs the PIN: until it is typed, the page never receives it,
// nor anything inside a locked folder, and the protocol refuses its files and thumbnails. Typing
// the PIN unlocks them until the user locks again or the app closes.
// This only hides things inside MediaDeck: the files stay where they are, readable in the Explorer.
// Files keep their flags by content key (in clips.json, so that they survive a move or a rename);
// folders by path, in the settings, updated when a folder is renamed or moved.
const path = require('node:path');
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const PIN = /^\d{4,8}$/;
// After a few wrong PINs, each answer waits longer: guessing 10,000 codes would take days.
const FREE_TRIES = 3;
const MAX_WAIT = 30000;

const lower = (dir) => path.resolve(dir).toLowerCase();
const inside = (file, dir) => lower(file) === lower(dir) || lower(file).startsWith(`${lower(dir).replace(/\\$/, '')}${path.sep}`);
const hashOf = (pin, salt) => scryptSync(String(pin), Buffer.from(salt, 'hex'), 32).toString('hex');
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

class Privacy {
  /** `t` gives the texts of errors; `delay` is replaced by the tests, which do not wait. */
  constructor({ settings, meta, t, delay = wait }) {
    Object.assign(this, { settings, meta, t, delay });
    this.unlocked = false;
    this.failures = 0;
  }

  get data() {
    const { data } = this.settings;
    data.hiddenFolders ||= [];
    data.lockedFolders ||= [];
    return data;
  }

  hasPin() {
    return Boolean(this.data.pin?.hash && this.data.pin?.salt);
  }

  matches(pin) {
    if (!this.hasPin()) return false;
    const { salt, hash } = this.data.pin;
    const given = Buffer.from(hashOf(pin, salt), 'hex');
    const kept = Buffer.from(hash, 'hex');
    return given.length === kept.length && timingSafeEqual(given, kept);
  }

  /** Checks a PIN typed by the user, more slowly after each wrong one. */
  async check(pin) {
    if (this.failures >= FREE_TRIES) await this.delay(Math.min(MAX_WAIT, 1000 * 2 ** (this.failures - FREE_TRIES)));
    if (this.matches(pin)) {
      this.failures = 0;
      // PINs set before 1.1.1 did not keep their length: it is learnt the first time one is typed.
      if (!this.data.pin.length) {
        this.data.pin.length = String(pin).length;
        this.settings.save();
      }
      return true;
    }
    this.failures += 1;
    return false;
  }

  /** The first PIN, or a new one: the current one is needed to change it. Unlocks. */
  async setPin(next, current) {
    if (!PIN.test(String(next))) throw new Error(this.t('privacy.pinFormat'));
    if (this.hasPin() && !(await this.check(current))) throw new Error(this.t('privacy.wrongPin'));
    const salt = randomBytes(16).toString('hex');
    // The length lets the PIN dialogs check the code as soon as its last digit is typed, without Enter.
    this.data.pin = { salt, hash: hashOf(next, salt), length: String(next).length };
    this.unlocked = true;
    this.settings.save();
  }

  /** No more PIN: what was locked stays out of sight, hidden, rather than showing to anyone. */
  async removePin(current) {
    if (!this.hasPin()) return;
    if (!(await this.check(current))) throw new Error(this.t('privacy.wrongPin'));
    const { data } = this;
    data.hiddenFolders = [...new Set([...data.hiddenFolders, ...data.lockedFolders])];
    data.lockedFolders = [];
    for (const meta of Object.values(this.meta.data)) {
      if (!meta.locked) continue;
      meta.hidden = true;
      delete meta.locked;
    }
    delete data.pin;
    this.unlocked = false;
    this.meta.save();
    this.settings.save();
  }

  async unlock(pin) {
    if (!(await this.check(pin))) throw new Error(this.t('privacy.wrongPin'));
    this.unlocked = true;
  }

  lock() {
    this.unlocked = false;
  }

  /**
   * Hides or shows a folder, locks or unlocks it. Locking needs a PIN; unlocking needs it typed.
   * `unlocked` is that of whoever asks: the window, or a phone with its own (remote.js).
   */
  setFolder(dir, { hidden, locked }, unlocked = this.unlocked) {
    const { data } = this;
    const toggle = (list, on) => {
      const others = data[list].filter((known) => lower(known) !== lower(dir));
      data[list] = on ? [...others, dir] : others;
    };
    if (typeof hidden === 'boolean') toggle('hiddenFolders', hidden);
    if (typeof locked === 'boolean') {
      this.mayLock(locked, unlocked);
      toggle('lockedFolders', locked);
    }
    this.settings.save();
  }

  /** Locking needs a PIN to unlock with; taking a lock off needs the things unlocked first. */
  mayLock(locked, unlocked = this.unlocked) {
    if (locked && !this.hasPin()) throw new Error(this.t('privacy.noPin'));
    if (!locked && !unlocked) throw new Error(this.t('privacy.locked'));
  }

  /** A folder renamed or moved keeps its flags, and so do the folders inside it. */
  moved(from, to) {
    const { data } = this;
    let changed = false;
    for (const list of ['hiddenFolders', 'lockedFolders']) {
      data[list] = data[list].map((dir) => {
        if (!inside(dir, from)) return dir;
        changed = true;
        return path.join(to, path.relative(from, dir));
      });
    }
    if (changed) this.settings.save();
  }

  folderLocked(dir) {
    return this.data.lockedFolders.some((locked) => inside(dir, locked));
  }

  folderHidden(dir) {
    return this.data.hiddenFolders.some((hidden) => inside(dir, hidden));
  }

  /**
   * Whether the page may see a file now: not locked, or unlocked. A phone passes its own
   * `unlocked`: typing the PIN on the PC does not open the phone, nor the other way round.
   */
  allows(clip, unlocked = this.unlocked) {
    if (unlocked) return true;
    return !this.meta.data[clip.key]?.locked && !this.folderLocked(clip.dir);
  }

  /**
   * What the page receives: locked things are left out until unlocked, and each file says whether
   * it is hidden or locked, by itself or by a folder it is in. Folders of the tree say the same of
   * themselves; the page leaves hidden ones out unless the user asks to see them.
   */
  view(clips, tree, unlocked = this.unlocked) {
    const shownClips = [];
    for (const clip of clips) {
      const meta = this.meta.data[clip.key] || {};
      const locked = Boolean(meta.locked) || this.folderLocked(clip.dir);
      if (locked && !unlocked) continue;
      // Its own flags, which its menu turns on and off, and those it gets from a folder.
      shownClips.push({
        ...clip,
        hidden: Boolean(meta.hidden),
        inHidden: this.folderHidden(clip.dir),
        locked: Boolean(meta.locked),
        inLocked: this.folderLocked(clip.dir),
      });
    }
    const mark = (node) => {
      const locked = this.data.lockedFolders.some((dir) => lower(dir) === lower(node.path));
      if (locked && !unlocked) return null;
      const hidden = this.data.hiddenFolders.some((dir) => lower(dir) === lower(node.path));
      return { ...node, hidden, locked, children: node.children.map(mark).filter(Boolean) };
    };
    return {
      clips: shownClips,
      tree: tree.map(mark).filter(Boolean),
      privacy: { pin: this.hasPin(), pinLength: this.data.pin?.length || null, unlocked },
    };
  }
}

module.exports = { Privacy, PIN };
