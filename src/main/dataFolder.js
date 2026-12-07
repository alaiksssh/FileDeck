// FileDeck was named MediaDeck from 1.3.0 to 1.5.1, and MediaShelf up to 1.2.0; each name kept its
// data in %APPDATA%\<name>. The first start under the new name moves the newest old folder whole, so
// the library, the settings, the PIN, the paired phones and the cache all come along. A rename on the
// same disk is instant and loses nothing.
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'FileDeck';
// The most recent first: a PC that went through every name has the true data in the last one.
const OLD_NAMES = ['MediaDeck', 'MediaShelf'];

/**
 * The data folder to use in `appData`. `moved` says an old folder was renamed now; `error` says it
 * could not be (a file held by another program): the old folder is then used as it is for this run,
 * and the next start tries again, so nothing is ever split between the two.
 */
function dataFolder(appData) {
  const dir = path.join(appData, NAME);
  const old = OLD_NAMES.map((name) => path.join(appData, name)).find((folder) => fs.existsSync(folder));
  if (fs.existsSync(dir) || !old) return { dir, moved: false };
  try {
    fs.renameSync(old, dir);
    return { dir, moved: true };
  } catch (error) {
    return { dir: old, moved: false, error };
  }
}

module.exports = { dataFolder, NAME, OLD_NAMES };
