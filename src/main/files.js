// Safe replacement of a file by another, used by the compression of videos. The replacement is a
// single rename, so there is no moment without a complete file at the path of the video, and a
// failure leaves the original as it was.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { fingerprint } = require('./library');
const { t } = require('./i18n');

const FORMATS = { '.mp4': 'mp4', '.m4v': 'mp4', '.mov': 'mov', '.mkv': 'matroska' };
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRIES = 24; // Readers of our own, like a thumbnail being made, let go within seconds.
const RETRY_DELAY = 250;
const keyOfFile = async (file) => fingerprint(file, (await fs.stat(file)).size);

async function linkOrCopy(from, to) {
  try {
    await fs.link(from, to);
  } catch (error) {
    if (error.code === 'EEXIST') throw error;
    await fs.copyFile(from, to, constants.COPYFILE_EXCL); // No hard links on this disk.
  }
}

async function whenUnlocked(task) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (!LOCKED.has(error.code)) throw error;
      if (attempt === RETRIES) {
        throw new Error(t('job.locked'));
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
    }
  }
}

/** Puts `next` at `target`, in place of `current`. Either all of it happens or none. */
async function swap(next, current, target) {
  if (target.toLowerCase() === current.toLowerCase()) {
    await whenUnlocked(() => fs.rename(next, target));
    return;
  }
  // Another extension: the new file has to exist before the old one goes.
  try {
    await linkOrCopy(next, target);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(t('job.nameTaken', { name: path.basename(target) }));
    throw error;
  }
  try {
    await whenUnlocked(() => fs.unlink(current));
  } catch (error) {
    await fs.rm(target, { force: true }).catch(() => {});
    throw error;
  }
  await fs.rm(next, { force: true }).catch(() => {});
}

async function checkUnchanged(clip) {
  const { size, mtimeMs } = await fs.stat(clip.path);
  if (`${size}:${mtimeMs}` !== clip.stamp) {
    throw new Error(t('job.changed'));
  }
}


module.exports = { FORMATS, linkOrCopy, swap, checkUnchanged, keyOfFile, whenUnlocked, LOCKED };
