// MediaDeck was named MediaShelf up to 1.2.0, and kept its data in %APPDATA%\MediaShelf. The first
// start under the new name moves that folder whole, so the library, the settings, the PIN, the
// paired phones and the cache all come along. A rename on the same disk is instant and loses nothing.
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'MediaDeck';
const OLD_NAME = 'MediaShelf';

/**
 * The data folder to use in `appData`. `moved` says the old folder was renamed now; `error` says it
 * could not be (a file held by another program): the old folder is then used as it is for this run,
 * and the next start tries again, so nothing is ever split between the two.
 */
function dataFolder(appData) {
  const dir = path.join(appData, NAME);
  const old = path.join(appData, OLD_NAME);
  if (fs.existsSync(dir) || !fs.existsSync(old)) return { dir, moved: false };
  try {
    fs.renameSync(old, dir);
    return { dir, moved: true };
  } catch (error) {
    return { dir: old, moved: false, error };
  }
}

module.exports = { dataFolder, NAME, OLD_NAME };
