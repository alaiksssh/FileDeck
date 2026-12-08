// Pictures changed in FileDeck's picture editor (1.9.0): crop, turn, size, light and drawing are made
// by the page on a canvas, which gives the bytes of the new picture. They are written here, over the
// file or as a copy next to it.
//
// Over the file: the new picture is written next to the original under a hidden name and read back
// whole (this PC can flip bits in memory), then the original goes to the Recycle Bin and the new file
// takes its name. The tags, category and lock of the picture follow it to its new content.
// As a copy: "<name> (modifié).<ext>" in the same folder, never over another file, with the same tags.
const fs = require('node:fs/promises');
const path = require('node:path');
const { fingerprint, freeName } = require('./library');
const { checkUnchanged, whenUnlocked } = require('./versions');
const { t } = require('./i18n');

const PICTURE_LIMIT = 200 * 1024 * 1024; // Bytes; far above any photo, it only stops a runaway page.

// What a canvas can write, and how each such file starts. Other pictures (GIF, BMP, AVIF) are saved as
// a PNG copy: written back in their own format they would lose what made them that format.
const WRITABLE = {
  jpg: { type: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  jpeg: { type: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  png: { type: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  webp: { type: 'image/webp', magic: [0x52, 0x49, 0x46, 0x46] },
};

/** The format a picture of extension `ext` is saved in: its own when a canvas writes it, else PNG. */
function outputOf(ext) {
  const own = String(ext || '').toLowerCase();
  return WRITABLE[own] ? { ext: own, type: WRITABLE[own].type, same: true } : { ext: 'png', type: 'image/png', same: false };
}

/** Whether `bytes` really are a picture of extension `ext`. */
function looksLike(bytes, ext) {
  const format = WRITABLE[String(ext).toLowerCase()];
  if (!format || bytes.length < 16) return false;
  if (!format.magic.every((byte, i) => bytes[i] === byte)) return false;
  return ext !== 'webp' || bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

class Pictures {
  /** `trashItem(file)` sends a file to the Recycle Bin, never deleting it for good. */
  constructor({ library, trashItem }) {
    Object.assign(this, { library, trashItem });
  }

  /**
   * Writes the picture the editor made. `mode` 'over' replaces the file (only in its own format),
   * 'copy' writes "<name> (modifié)" next to it. Returns { path, name } of the file written.
   */
  async save(clip, data, { mode = 'copy' } = {}) {
    if (!clip || clip.kind !== 'image' || !clip.key) throw new Error(t('picture.notPicture'));
    const bytes = Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    if (!bytes.length || bytes.length > PICTURE_LIMIT) throw new Error(t('picture.badData'));
    const output = outputOf(clip.ext);
    if (!looksLike(bytes, output.ext)) throw new Error(t('picture.badData'));
    if (mode === 'over') {
      if (!output.same) throw new Error(t('picture.cannotOverwrite', { ext: clip.ext.toUpperCase() }));
      return this.overwrite(clip, bytes);
    }
    return this.copy(clip, bytes, output.ext);
  }

  async overwrite(clip, bytes) {
    await checkUnchanged(clip);
    const dir = path.dirname(clip.path);
    const part = path.join(dir, `.${path.basename(clip.path)}.filedeck-part`);
    let key;
    try {
      // Removed first: writing into a leftover link would write into the file it links to.
      await fs.rm(part, { force: true });
      await fs.writeFile(part, bytes, { flag: 'wx' });
      const back = await fs.readFile(part);
      if (!back.equals(bytes)) throw new Error(t('job.copyFailed'));
      key = await fingerprint(part, back.length);
      if (key === clip.key) throw new Error(t('job.nothingChanged'));
      // A photo keeps its place among the files by date.
      const { atime, mtime } = await fs.stat(clip.path);
      await fs.utimes(part, atime, new Date(mtime.getTime() + 10));
      await checkUnchanged(clip);
    } catch (error) {
      await fs.rm(part, { force: true }).catch(() => {});
      throw error;
    }
    // The details of the picture are given to its new content before the scan finds it.
    const { meta } = this.library;
    if (meta.data[clip.key]) {
      meta.data[key] = { ...meta.data[key], ...meta.data[clip.key], seen: true };
      meta.save();
    }
    // From here the new picture is whole and checked: the original goes to the Recycle Bin.
    await this.trashItem(clip.path);
    try {
      await whenUnlocked(() => fs.rename(part, clip.path));
    } catch {
      const kept = freeName(dir, `${clip.name} (${t('save.copySuffix')})`, path.extname(clip.path));
      await fs.rename(part, kept).catch(() => {});
      this.library.schedule(200);
      throw new Error(t('job.keptBeside', { name: path.basename(kept) }));
    }
    this.library.schedule(200);
    return { path: clip.path, name: path.basename(clip.path) };
  }

  async copy(clip, bytes, ext) {
    const target = freeName(path.dirname(clip.path), `${clip.name} (${t('save.copySuffix')})`, `.${ext}`);
    await fs.writeFile(target, bytes, { flag: 'wx' });
    const back = await fs.readFile(target);
    if (!back.equals(bytes)) {
      await fs.rm(target, { force: true });
      throw new Error(t('job.copyFailed'));
    }
    const { meta } = this.library;
    const key = await fingerprint(target, back.length);
    if (meta.data[clip.key]) {
      meta.data[key] = { ...meta.data[clip.key], favorite: false, seen: true };
      meta.save();
    }
    this.library.schedule(200);
    return { path: target, name: path.basename(target) };
  }
}

module.exports = { Pictures, outputOf, looksLike, WRITABLE };
