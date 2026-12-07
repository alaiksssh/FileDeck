// The disks of this PC, for the library (since 1.8.0): every disk is added once, the first time
// FileDeck sees it, after the folders the user added. A disk the user removes from the library is not
// added again. The scan leaves out the folders of Windows and the programs (library.js skippedDir).
const fs = require('node:fs');
const { execFile } = require('node:child_process');

/**
 * The letters Windows ever gave a disk of this PC (plugged in or not). Network drives are never listed
 * there, and they are left out on purpose: Windows waits about 20 seconds on one that cannot be reached.
 */
function mountedLetters() {
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKLM\\SYSTEM\\MountedDevices'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, out) => {
      const letters = error ? [] : [...String(out).matchAll(/^\s*\\DosDevices\\([A-Z]):/gim)].map((match) => match[1].toUpperCase());
      resolve([...new Set(letters)].sort());
    });
  });
}

/** The roots ("D:\") of the disks that are there now and can be read: a disk without a file system is not. */
async function localDrives({ letters = mountedLetters, readable = (root) => fs.promises.readdir(root).then(() => true, () => false) } = {}) {
  const roots = (await letters()).map((letter) => `${letter}:\\`);
  const ok = await Promise.all(roots.map((root) => readable(root)));
  return roots.filter((root, i) => ok[i]);
}

/**
 * Adds to `settings.data.folders` the disks never seen before (kept in `settings.data.drivesSeen`).
 * A disk already in the library as it is counts as seen. Returns the disks added.
 */
async function addNewDrives(settings, { drives = localDrives } = {}) {
  const found = await drives();
  const seen = new Set((settings.data.drivesSeen || []).map((root) => root.toUpperCase()));
  const folders = settings.data.folders || [];
  const listed = new Set(folders.map((dir) => dir.toUpperCase().replace(/[\\/]+$/, '')));
  const added = [];
  for (const root of found) {
    const key = root.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (listed.has(key.replace(/[\\/]+$/, ''))) continue;
    added.push(root);
  }
  const changed = added.length > 0 || seen.size !== (settings.data.drivesSeen || []).length;
  if (changed) {
    settings.data.folders = [...folders, ...added];
    settings.data.drivesSeen = [...seen].sort();
    settings.save();
  }
  return added;
}

module.exports = { mountedLetters, localDrives, addNewDrives };
