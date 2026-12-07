import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { dataFolder } = require('../src/main/dataFolder');

const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('the MediaShelf folder becomes the FileDeck folder, with everything in it', (t) => {
  const appData = temp(t);
  fs.mkdirSync(path.join(appData, 'MediaShelf', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(appData, 'MediaShelf', 'settings.json'), '{"pin":"x"}');
  const result = dataFolder(appData);
  assert.deepEqual(result, { dir: path.join(appData, 'FileDeck'), moved: true });
  assert.equal(fs.readFileSync(path.join(appData, 'FileDeck', 'settings.json'), 'utf8'), '{"pin":"x"}');
  assert.ok(fs.existsSync(path.join(appData, 'FileDeck', 'logs')));
  assert.equal(fs.existsSync(path.join(appData, 'MediaShelf')), false);
  assert.equal(dataFolder(appData).moved, false);
});

test('a FileDeck folder already there wins, and the old one is left alone', (t) => {
  const appData = temp(t);
  fs.mkdirSync(path.join(appData, 'FileDeck'));
  fs.mkdirSync(path.join(appData, 'MediaShelf'));
  assert.deepEqual(dataFolder(appData), { dir: path.join(appData, 'FileDeck'), moved: false });
  assert.ok(fs.existsSync(path.join(appData, 'MediaShelf')));
});

test('a first install gets the new folder, made later by the app', (t) => {
  const appData = temp(t);
  assert.deepEqual(dataFolder(appData), { dir: path.join(appData, 'FileDeck'), moved: false });
  assert.equal(fs.existsSync(path.join(appData, 'FileDeck')), false);
});

test('a folder that cannot be renamed is used where it is, and tried again next time', (t) => {
  const appData = temp(t);
  fs.mkdirSync(path.join(appData, 'MediaShelf'));
  const rename = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  t.after(() => { fs.renameSync = rename; });
  const result = dataFolder(appData);
  assert.equal(result.dir, path.join(appData, 'MediaShelf'));
  assert.equal(result.error.code, 'EBUSY');
  fs.renameSync = rename;
  assert.equal(dataFolder(appData).moved, true);
});

test('the MediaDeck folder becomes the FileDeck folder, and wins over an older MediaShelf one', (t) => {
  const appData = temp(t);
  fs.mkdirSync(path.join(appData, 'MediaDeck'));
  fs.writeFileSync(path.join(appData, 'MediaDeck', 'settings.json'), '{"new":true}');
  fs.mkdirSync(path.join(appData, 'MediaShelf'));
  assert.deepEqual(dataFolder(appData), { dir: path.join(appData, 'FileDeck'), moved: true });
  assert.equal(fs.readFileSync(path.join(appData, 'FileDeck', 'settings.json'), 'utf8'), '{"new":true}');
  assert.equal(fs.existsSync(path.join(appData, 'MediaDeck')), false);
  assert.ok(fs.existsSync(path.join(appData, 'MediaShelf')));
});
