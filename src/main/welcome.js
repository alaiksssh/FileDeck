// The welcome screen shows at a start while its file is missing from the app data. Deleting the
// file shows it again at the next start.
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'welcome-done.txt';

class Welcome {
  constructor(dataDir) {
    this.file = path.join(dataDir, FILE);
    // Read once: a file deleted while the app runs shows the screen at the next start.
    this.needed = !fs.existsSync(this.file);
  }

  /** `text` tells whoever opens the file what it is for, in the language of the app. */
  done(text) {
    fs.writeFileSync(this.file, `${text}\r\n`);
    this.needed = false;
  }
}

module.exports = { Welcome, FILE };
