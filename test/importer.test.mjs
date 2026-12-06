import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { mainRoot, mediaIn, cleanPatch, importFiles, mostCommon } = require('../src/main/importer');
const { fingerprint } = require('../src/main/library');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mediadeck-import-'));
const there = () => true;

test('the folder named most often wins, whatever its case', () => {
  assert.equal(mostCommon(['C:\\A', 'c:\\b', 'C:\\B']), 'c:\\b');
  assert.equal(mostCommon([]), null);
});

test('the main root is the one holding most files, else the first one that is there', () => {
  const clips = [{ root: 'I:\\Media' }, { root: 'D:\\Old' }, { root: 'i:\\media' }];
  assert.equal(mainRoot(clips, { folders: ['D:\\Old', 'I:\\Media'], exists: there }), 'I:\\Media');
  // A root that is not there is skipped, even when it holds most files.
  assert.equal(mainRoot(clips, { folders: ['D:\\Old', 'I:\\Media'], exists: (dir) => dir !== 'I:\\Media' }), 'D:\\Old');
  assert.equal(mainRoot([], { folders: ['D:\\Old', 'I:\\Media'], exists: (dir) => dir !== 'D:\\Old' }), 'I:\\Media');
  assert.equal(mainRoot([], { folders: [], exists: there }), null);
});

test('only the details a drop may give are kept', () => {
  assert.deepEqual(cleanPatch({ category: 'Films', addTags: ['xd', 3], favorite: true, title: 'no', dir: 'C:\\' }),
    { category: 'Films', addTags: ['xd'], favorite: true });
  assert.deepEqual(cleanPatch({ favorite: 'yes' }), {});
  assert.deepEqual(cleanPatch(), {});
});

test('dropped folders give their videos and pictures, once each', async () => {
  const dir = temp();
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    for (const name of ['a.mp4', 'sub/b.MKV', 'sub/c.JPG', 'notes.txt']) fs.writeFileSync(path.join(dir, name), 'x');
    const found = await mediaIn([dir, path.join(dir, 'a.mp4'), path.join(dir, 'notes.txt'), path.join(dir, 'gone.mp4')]);
    assert.deepEqual(found.map((file) => path.relative(dir, file)).sort(),
      ['a.mp4', path.join('sub', 'b.MKV'), path.join('sub', 'c.JPG')]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a dropped file is copied whole with its time, and known ones only take the details', async () => {
  const dir = temp();
  try {
    const outside = path.join(dir, 'Downloads');
    const root = path.join(dir, 'Media');
    const films = path.join(root, 'Films');
    fs.mkdirSync(outside);
    fs.mkdirSync(films, { recursive: true });
    const fresh = path.join(outside, 'movie.mp4');
    fs.writeFileSync(fresh, Buffer.alloc(300000, 7));
    const old = new Date('2026-11-03T10:00:00Z');
    fs.utimesSync(fresh, old, old);
    // Already in a folder of the library: not copied.
    const inside = path.join(films, 'old.mp4');
    fs.writeFileSync(inside, Buffer.alloc(1000, 1));
    // The same content as a file of the library, somewhere else: not copied either.
    const twin = path.join(outside, 'twin.png');
    fs.writeFileSync(twin, Buffer.alloc(2000, 2));
    const twinKey = await fingerprint(twin, 2000);
    // Taken name in the target folder: the copy gets a free one.
    fs.writeFileSync(path.join(films, 'movie.mp4'), 'other');

    const updates = [];
    let scans = 0;
    const library = {
      list: () => [{ root, path: path.join(films, 'x.png'), key: twinKey }],
      knows: (folder) => path.resolve(folder).toLowerCase() === films.toLowerCase(),
      updateKeys: (keys, patch) => updates.push({ keys, patch }),
      scan: async () => { scans += 1; },
    };
    const settings = { data: { folders: [root] } };
    const shares = [];
    const result = await importFiles([fresh, inside, twin], {
      library, settings, dir: films, patch: { category: 'Films', title: 'ignored' }, onProgress: (share) => shares.push(share),
    });
    assert.deepEqual(result, { copied: 1, known: 2, failed: [], dir: films });
    const copy = path.join(films, 'movie (2).mp4');
    assert.deepEqual(fs.readFileSync(copy), fs.readFileSync(fresh));
    assert.equal(fs.statSync(copy).mtimeMs, old.getTime());
    assert.ok(fs.existsSync(fresh), 'the original stays');
    assert.deepEqual(fs.readdirSync(films).filter((name) => name.endsWith('.part')), []);
    assert.equal(shares.at(-1), 1);
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].patch, { category: 'Films' });
    assert.equal(updates[0].keys.length, 3);
    assert.ok(updates[0].keys.includes(await fingerprint(fresh, 300000)));
    assert.equal(scans, 1);

    // A folder the library does not know: the copy goes to the main root.
    const other = path.join(outside, 'photo.webp');
    fs.writeFileSync(other, Buffer.alloc(500, 3));
    const second = await importFiles([other], { library, settings, dir: outside });
    assert.equal(second.dir, root);
    assert.ok(fs.existsSync(path.join(root, 'photo.webp')));

    await assert.rejects(importFiles([path.join(outside, 'none.txt')], { library, settings }));
    await assert.rejects(importFiles([fresh], { library, settings: { data: { folders: [] } } }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
