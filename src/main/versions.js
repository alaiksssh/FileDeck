// Saving a montage made in the editor: over the file, or as a copy next to it. There is no other
// export in MediaDeck.
//
// Over the file: the new file is written next to the original under a hidden name, read back whole,
// then the original goes to the Recycle Bin and the new file takes its name. Both files are decoded
// whole first, because this PC can flip bits in memory. Should the last rename fail, the new file
// stays next to it under a visible name, and the original can be taken back from the Recycle Bin.
// As a copy: a new file in the same folder, "<name> (modifié).mp4", with the details of the original.
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { exportClip } = require('./exporter');
const { probe, checkDecodes, Damaged } = require('./ffmpeg');
const { fingerprint, freeName } = require('./library');
const { t } = require('./i18n');

// What can be written back in the same format; any other file becomes an MP4 of the same name.
const FORMATS = { '.mp4': 'mp4', '.m4v': 'mp4', '.mov': 'mov', '.mkv': 'matroska' };
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRIES = 24; // Readers of our own, like a thumbnail being made, let go within seconds.
const RETRY_DELAY = 250;
const LENGTH_TOLERANCE = 1; // Seconds.

const keyOfFile = async (file) => fingerprint(file, (await fs.stat(file)).size);

async function whenUnlocked(task) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (!LOCKED.has(error.code)) throw error;
      if (attempt === RETRIES) throw new Error(t('job.locked'));
      await new Promise((resolve) => { setTimeout(resolve, RETRY_DELAY); });
    }
  }
}

async function checkUnchanged(clip) {
  const { size, mtimeMs } = await fs.stat(clip.path);
  if (`${size}:${mtimeMs}` !== clip.stamp) throw new Error(t('job.changed'));
}

class Versions {
  /** `trashItem(file)` sends a file to the Recycle Bin, never deleting it for good. */
  constructor({ library, trashItem }) {
    this.library = library;
    this.meta = library.meta;
    this.trashItem = trashItem;
  }

  /** The details of the original, carried to the file a montage of it becomes. */
  async detailsAfter(clip, pieces) {
    const from = this.meta.data[clip.key] || {};
    return {
      ...from,
      edit: null,
      moments: await this.library.momentsAfter(clip.key, pieces),
      thumb: await this.library.thumbAfter(clip.key, pieces),
      // The montage is another video: the place it was stopped at means nothing in it.
      resume: undefined,
      seen: true,
    };
  }

  async overwrite(clip, request, { signal, onProgress }) {
    if (clip.busy || clip.broken || !clip.key) throw new Error(t('job.cannotNow'));
    await checkUnchanged(clip);
    const extension = path.extname(clip.path);
    const format = FORMATS[extension.toLowerCase()];
    const target = format ? clip.path : path.join(path.dirname(clip.path), `${clip.name}.mp4`);
    if (!format && existsSync(target)) throw new Error(t('job.nameTaken', { name: path.basename(target) }));

    // The original goes to the Recycle Bin: it must read back whole first, or it would be the only
    // good copy that is thrown away.
    try {
      await checkDecodes(clip.path, { signal, duration: clip.duration, onProgress: (value) => onProgress(value, 'source') });
    } catch (error) {
      if (error instanceof Damaged) throw new Error(t('job.sourceDamaged'));
      throw error;
    }
    return exportClip(clip, { ...request, mode: 'auto' }, {
      format: format || 'mp4',
      signal,
      onProgress,
      save: (out, options) => this.replace(clip, { out, options, target, signal, onProgress }),
    });
  }

  /** Checks the new file where it will stay, then puts it in the place of the original. */
  async replace(clip, { out, options, target, signal, onProgress = () => {} }) {
    const info = await probe(out);
    if (Math.abs(info.duration - options.length) > LENGTH_TOLERANCE || info.audio.length !== options.groups.length) {
      throw new Error(t('job.incomplete'));
    }
    const key = await keyOfFile(out);
    if (key === clip.key) throw new Error(t('job.nothingChanged'));

    const dir = path.dirname(clip.path);
    const next = path.join(dir, `.${key}.mediadeck-part`);
    const before = this.meta.data[key];
    try {
      // Removed first: writing into a leftover link would write into the file it links to.
      await fs.rm(next, { force: true });
      // Moved when on the same disk, so that the file never needs twice its size.
      await fs.rename(out, next).catch(() => fs.copyFile(out, next));
      const { atime, mtime } = await fs.stat(clip.path);
      // Keeps its place among the files by date, yet differs from the original for the index.
      await fs.utimes(next, atime, new Date(mtime.getTime() + 10));
      if (await keyOfFile(next) !== key) throw new Error(t('job.copyFailed'));
      await checkDecodes(next, { signal, duration: options.length, onProgress: (value) => onProgress(value, 'check') })
        .catch((error) => {
          if (!(error instanceof Damaged)) throw error;
          throw new Error(t('job.newDamaged'));
        });
      this.meta.data[key] = await this.detailsAfter(clip, options.pieces);
      this.meta.save();
      signal?.throwIfAborted();
      await checkUnchanged(clip);
    } catch (error) {
      await fs.rm(next, { force: true }).catch(() => {});
      if (before) this.meta.data[key] = before;
      else delete this.meta.data[key];
      this.meta.save();
      throw error;
    }

    // From here the new file is whole and checked: the original goes to the Recycle Bin.
    await this.trashItem(clip.path);
    try {
      await whenUnlocked(() => fs.rename(next, target));
    } catch {
      // The original is in the Recycle Bin and the new file has no hidden name to lose.
      const kept = freeName(dir, `${clip.name} (${t('save.copySuffix')})`, path.extname(target));
      await fs.rename(next, kept).catch(() => {});
      throw new Error(t('job.keptBeside', { name: path.basename(kept) }));
    }
    const id = await this.library.adopt(target, info, key);
    return { id, path: target, size: (await fs.stat(target)).size };
  }

  /** A new file next to the original, which stays as it was. */
  async saveCopy(clip, request, { signal, onProgress }) {
    if (clip.busy || clip.broken || !clip.key) throw new Error(t('job.cannotNow'));
    const dir = path.dirname(clip.path);
    return exportClip(clip, { ...request, mode: 'auto' }, {
      signal,
      onProgress,
      save: async (out, options) => {
        const target = freeName(dir, `${clip.name} (${t('save.copySuffix')})`, '.mp4');
        // On the same disk a rename; elsewhere a copy that must not land on a name taken meanwhile.
        await fs.rename(out, target).catch(() => fs.copyFile(out, target, fs.constants.COPYFILE_EXCL));
        const key = await keyOfFile(target);
        this.meta.data[key] = { ...(await this.detailsAfter(clip, options.pieces)), favorite: false };
        this.meta.save();
        const id = await this.library.adopt(target, await probe(target), key);
        return { id, path: target, size: (await fs.stat(target)).size };
      },
    });
  }
}

module.exports = { Versions, FORMATS, checkUnchanged, keyOfFile, whenUnlocked };
