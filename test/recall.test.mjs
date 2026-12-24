import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Library } = require('../src/main/library');
const { Store } = require('../src/main/store');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-recall-'));
  const root = path.join(dir, 'Files');
  fs.mkdirSync(path.join(root, 'Sub'), { recursive: true });
  const old = new Date(Date.now() - 1e8);
  for (const name of ['a.txt', 'Sub/b.txt']) {
    fs.writeFileSync(path.join(root, name), name);
    fs.utimesSync(path.join(root, name), old, old);
  }
  const settings = { data: { folders: [root] }, save() {} };
  const stores = [];
  const store = (name) => {
    stores.push(new Store(path.join(dir, name)));
    return stores.at(-1);
  };
  // Saves still to come are done first: a store whose folder is gone tries again for ever.
  const done = () => {
    for (const one of stores) one.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const make = () => {
    const index = store('index.json');
    const last = store('library.json');
    return { index, last, library: new Library({ settings, meta: store('media.json'), index, last }) };
  };
  return { dir, root, settings, make, done };
}

test('the library of the last scan is shown before the next one ends', async () => {
  const { root, settings, make, done } = setup();
  try {
    const first = make();
    first.library.recall();
    assert.equal(first.library.list().length, 0);
    await first.library.scan();
    first.last.flush();
    first.index.flush();

    const second = make();
    second.library.recall();
    assert.deepEqual(second.library.list().map((file) => file.name).sort(), ['a', 'b']);
    assert.deepEqual(second.library.tree()[0].children.map((child) => child.name), ['Sub']);
    // What the scan finds replaces it.
    fs.rmSync(path.join(root, 'a.txt'));
    await second.library.scan();
    assert.deepEqual(second.library.list().map((file) => file.name), ['b']);
    second.last.flush();

    // A folder taken out of the library is not shown again.
    settings.data.folders = [];
    const third = make();
    third.library.recall();
    assert.equal(third.library.list().length, 0);
  } finally {
    done();
  }
});

test('index entries of disks taken out go to an archive, and come back with the disk', async () => {
  const { dir, root, settings, make, done } = setup();
  try {
    const { library, index } = make();
    const gone = path.join(dir, 'Gone');
    fs.mkdirSync(gone);
    const files = Array.from({ length: 600 }, (_, i) => path.join(gone, `f${i}.txt`));
    const old = new Date(Date.now() - 1e8);
    for (const file of files) {
      fs.writeFileSync(file, file);
      fs.utimesSync(file, old, old);
    }
    settings.data.folders = [root, gone];
    await library.scan();
    for (let i = 0; i < 6000; i += 1) index.data[`old${i}`] = { stamp: 'x', key: `k${i}` };
    const known = { ...index.data[library.idOf(files[0])] };

    // A folder that does not answer (a disk unplugged): nothing leaves the index.
    settings.data.folders = [root, path.join(dir, 'Unplugged')];
    await library.scan();
    assert.equal(Object.keys(index.data).length, 6602);

    settings.data.folders = [root];
    await library.scan();
    assert.equal(Object.keys(index.data).length, 2);
    const archive = JSON.parse(fs.readFileSync(path.join(dir, 'index-archive.json'), 'utf8'));
    assert.equal(Object.keys(archive).length, 6600);

    // The disk comes back: its files are taken from the archive, not read again.
    archive[library.idOf(files[0])].key = 'from-the-archive';
    fs.writeFileSync(path.join(dir, 'index-archive.json'), JSON.stringify(archive));
    settings.data.folders = [root, gone];
    await library.scan();
    assert.deepEqual(index.data[library.idOf(files[0])], { ...known, key: 'from-the-archive' });
    assert.equal(Object.keys(index.data).length, 602);
  } finally {
    done();
  }
});
