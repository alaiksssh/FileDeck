import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { addNewDrives, localDrives } = require('../src/main/drives');
const { skippedDir, skippedChange, walk } = require('../src/main/library');

const settingsOf = (data) => ({ data, saved: 0, save() { this.saved += 1; } });

test('disks: each is added once, after the folders of the user; one already there or removed is not added again', async () => {
  const settings = settingsOf({ folders: ['G:\\Films', 'E:\\'] });
  const drives = async () => ['C:\\', 'E:\\', 'G:\\'];
  assert.deepEqual(await addNewDrives(settings, { drives }), ['C:\\', 'G:\\']);
  assert.deepEqual(settings.data.folders, ['G:\\Films', 'E:\\', 'C:\\', 'G:\\']);
  assert.deepEqual(settings.data.drivesSeen, ['C:\\', 'E:\\', 'G:\\']);
  // Removed by the user: stays out. A disk plugged in later comes in.
  settings.data.folders = settings.data.folders.filter((dir) => dir !== 'C:\\');
  const saves = settings.saved;
  assert.deepEqual(await addNewDrives(settings, { drives }), []);
  assert.equal(settings.saved, saves);
  assert.deepEqual(await addNewDrives(settings, { drives: async () => ['C:\\', 'E:\\', 'G:\\', 'K:\\'] }), ['K:\\']);
  assert.deepEqual(settings.data.folders, ['G:\\Films', 'E:\\', 'G:\\', 'K:\\']);
});

test('disks: only letters that can be read', async () => {
  const roots = await localDrives({ letters: async () => ['C', 'D', 'X'], readable: async (root) => root !== 'D:\\' });
  assert.deepEqual(roots, ['C:\\', 'X:\\']);
});

test('disks: the folders of Windows and the programs stay out, at the top of a disk only', () => {
  for (const name of ['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', '$WinREAgent', 'Recovery', 'PerfLogs']) {
    assert.equal(skippedDir('C:\\', name), true, name);
  }
  assert.equal(skippedDir('C:\\Users\\me\\Pictures', 'Windows'), false);
  assert.equal(skippedDir('C:\\Users\\me', 'AppData'), true);
  assert.equal(skippedDir('D:\\Projets', 'node_modules'), true);
  assert.equal(skippedDir('D:\\Projets', '.git'), true);
  assert.equal(skippedDir('C:\\', 'Users'), false);
  assert.equal(skippedDir('E:\\Films', 'Program Files'), false);
  // A watcher of C:\ ignores what Windows and the programs write.
  assert.equal(skippedChange('C:\\', 'Windows\\Temp\\x.log'), true);
  assert.equal(skippedChange('C:\\', 'Users\\me\\AppData\\Local\\a.tmp'), true);
  assert.equal(skippedChange('C:\\', 'Users\\me\\Videos\\clip.mp4'), false);
  assert.equal(skippedChange('C:\\', 'top.txt'), false);
});

test('disks: the walk leaves out those folders and hidden files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-walk-'));
  for (const sub of ['Films', 'Films/AppData', 'node_modules/x', '.git']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const file of ['Films/a.mp4', 'Films/AppData/b.mp4', 'node_modules/x/c.js', '.git/d', 'Films/.e', 'f.txt']) fs.writeFileSync(path.join(dir, file), 'x');
  const { files } = await walk(dir);
  assert.deepEqual(files.map((file) => path.relative(dir, file)).sort(), [path.join('Films', 'a.mp4'), 'f.txt']);
  fs.rmSync(dir, { recursive: true, force: true });
});
