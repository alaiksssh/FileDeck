// The real folders of the library: made, renamed, moved and binned from the left column, and files
// moved into them by a drag. Only folders inside a root of the library are ever touched, and a
// root itself is never renamed, moved or binned: it is removed from the library in the settings.
const fs = require('node:fs');
const path = require('node:path');
const { validName } = require('./naming');
const { inside } = require('./library');
const { t } = require('./i18n');

const lower = (dir) => path.resolve(dir).toLowerCase();

class Folders {
  /** `journal(from, to)` writes each move down, so that a file can always be found again. */
  constructor({ library, settings, trashItem, journal = () => {} }) {
    Object.assign(this, { library, settings, trashItem, journal });
  }

  isRoot(dir) {
    return this.settings.data.folders.some((root) => lower(root) === lower(dir));
  }

  /** A folder of the library that exists, or an error. With `notRoot`, a root is refused. */
  check(dir, { notRoot = false } = {}) {
    if (!this.library.knows(dir)) throw new Error(t('folders.outside'));
    if (notRoot && this.isRoot(dir)) throw new Error(t('folders.isRoot'));
    if (!fs.existsSync(dir)) throw new Error(t('folders.gone'));
  }

  checkName(name) {
    const clean = String(name ?? '').trim();
    if (!validName(clean)) throw new Error(t('files.badName'));
    return clean;
  }

  async create(parent, name) {
    this.check(parent);
    const dir = path.join(parent, this.checkName(name));
    if (fs.existsSync(dir)) throw new Error(t('folders.taken'));
    await fs.promises.mkdir(dir);
    await this.library.scan();
    return dir;
  }

  async rename(dir, name) {
    this.check(dir, { notRoot: true });
    const target = path.join(path.dirname(dir), this.checkName(name));
    if (target === dir) return dir;
    if (lower(target) !== lower(dir) && fs.existsSync(target)) throw new Error(t('folders.taken'));
    await fs.promises.rename(dir, target);
    this.journal(dir, target);
    await this.library.scan();
    return target;
  }

  /** Into `parent`, on the same disk only: a folder is never copied file by file. */
  async move(dir, parent) {
    this.check(dir, { notRoot: true });
    this.check(parent);
    if (inside(parent, dir)) throw new Error(t('folders.intoItself'));
    if (lower(path.dirname(dir)) === lower(parent)) return dir;
    if (path.parse(path.resolve(dir)).root.toLowerCase() !== path.parse(path.resolve(parent)).root.toLowerCase()) {
      throw new Error(t('folders.otherDisk'));
    }
    const target = path.join(parent, path.basename(dir));
    if (fs.existsSync(target)) throw new Error(t('folders.taken'));
    await fs.promises.rename(dir, target);
    this.journal(dir, target);
    await this.library.scan();
    return target;
  }

  /** To the Recycle Bin, with everything in it. */
  async trash(dir) {
    this.check(dir, { notRoot: true });
    await this.trashItem(dir);
    await this.library.scan();
  }

  /**
   * Files dragged onto a folder. Each one moves or stays; a failure does not stop the others.
   * Returns { moved, failed: [{ name, reason }] }.
   */
  async moveFiles(ids, dir) {
    this.check(dir);
    let moved = 0;
    const failed = [];
    for (const id of ids) {
      let clip;
      try {
        clip = this.library.get(id);
      } catch {
        continue; // Deleted meanwhile.
      }
      try {
        const from = clip.path;
        const newId = await this.library.move(id, dir, { quiet: true });
        if (newId !== id || lower(from) !== lower(this.library.get(newId).path)) {
          moved += 1;
          this.journal(from, this.library.get(newId).path);
        }
      } catch (error) {
        failed.push({ name: clip.name, reason: error.message });
      }
    }
    this.library.emit('change');
    return { moved, failed };
  }
}

module.exports = { Folders };
