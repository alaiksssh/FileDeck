import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Library, fingerprint } = require('../src/main/library');
const { Folders } = require('../src/main/folders');
const { Organizer } = require('../src/main/organizer');

const store = (data = {}) => ({ data, save() {} });
// Files written a minute ago: a file that changed in the last seconds is taken as still being written.
const OLD = new Date(Date.now() - 60000);
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.utimesSync(file, OLD, OLD);
};

/** A library over a temporary folder holding a few files; `done()` removes it all. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-folders-'));
  const root = path.join(dir, 'Media');
  write(path.join(root, 'loose.png'), Buffer.alloc(3000, 1));
  write(path.join(root, 'Films', 'movie.mp4'), Buffer.alloc(5000, 2));
  write(path.join(root, 'Films', 'Old', 'older.mkv'), Buffer.alloc(4000, 3));
  write(path.join(root, 'Photos', 'beach.jpg'), Buffer.alloc(2000, 4));
  write(path.join(root, 'Photos', 'notes.txt'), 'not a media file');
  write(path.join(root, 'Photos', 'desktop.ini'), '[.ShellClassInfo]');
  write(path.join(root, 'Photos', '~$report.docx'), 'lock of Word');
  fs.mkdirSync(path.join(root, 'Empty'));
  fs.mkdirSync(path.join(root, '.hidden'));
  const settings = store({ folders: [root], categories: [], tags: [] });
  const trashed = [];
  const trashItem = async (file) => {
    trashed.push(file);
    await fs.promises.rm(file, { recursive: true, force: true });
  };
  const library = new Library({ settings, meta: store(), index: store(), trashItem });
  const moves = [];
  const folders = new Folders({ library, settings, trashItem, journal: (from, to) => moves.push([from, to]) });
  await library.scan();
  const byName = (name) => library.list().find((clip) => clip.name === name);
  const done = () => {
    library.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, root, settings, library, folders, trashed, moves, byName, done };
}

const names = (node) => node.children.map((child) => [child.name, names(child)]);

test('the scan finds every file, and every folder as a tree', async () => {
  const { root, library, byName, done } = await setup();
  try {
    // Files of Windows and Office (desktop.ini, ~$ locks) are left out.
    assert.deepEqual(library.list().map((clip) => clip.name).sort(), ['beach', 'loose', 'movie', 'notes', 'older']);
    assert.equal(byName('beach').kind, 'image');
    assert.equal(byName('movie').kind, 'video');
    assert.equal(byName('notes').kind, 'file');
    assert.equal(byName('notes').ext, 'txt');
    assert.ok(byName('notes').key && !byName('notes').broken, 'a file is weighed, not probed');
    assert.equal(byName('older').dir, path.join(root, 'Films', 'Old'));
    const [tree] = library.tree();
    assert.equal(tree.path, root);
    assert.equal(tree.online, true);
    // Empty folders are there too; hidden ones are not.
    assert.deepEqual(names(tree), [['Empty', []], ['Films', [['Old', []]]], ['Photos', []]]);
    assert.ok(library.knows(path.join(root, 'Films', 'Old')));
    assert.ok(!library.knows(path.dirname(root)));
    assert.ok(!library.knows('Films'));
  } finally {
    done();
  }
});

test('folders are made, renamed, moved and binned, and a root is never touched', async () => {
  const { root, library, folders, trashed, moves, byName, done } = await setup();
  try {
    const made = await folders.create(root, '  Séries ');
    assert.equal(made, path.join(root, 'Séries'));
    assert.ok(fs.statSync(made).isDirectory());
    await assert.rejects(folders.create(root, 'Séries'));
    await assert.rejects(folders.create(root, 'bad:name'));
    await assert.rejects(folders.create(path.dirname(root), 'outside'));

    const renamed = await folders.rename(path.join(root, 'Films'), 'Movies');
    assert.equal(renamed, path.join(root, 'Movies'));
    assert.equal(byName('older').path, path.join(root, 'Movies', 'Old', 'older.mkv'));
    await assert.rejects(folders.rename(root, 'Other'));
    await assert.rejects(folders.rename(path.join(root, 'Movies'), 'Photos'));

    const moved = await folders.move(path.join(root, 'Movies', 'Old'), made);
    assert.equal(moved, path.join(made, 'Old'));
    assert.equal(byName('older').path, path.join(made, 'Old', 'older.mkv'));
    await assert.rejects(folders.move(made, path.join(made, 'Old')), /itself|même/i);
    await assert.rejects(folders.move(root, made));
    assert.deepEqual(moves, [[path.join(root, 'Films'), renamed], [path.join(root, 'Movies', 'Old'), moved]]);

    await folders.trash(path.join(root, 'Photos'));
    assert.deepEqual(trashed, [path.join(root, 'Photos')]);
    assert.equal(byName('beach'), undefined);
    await assert.rejects(folders.trash(root));
    assert.ok(fs.existsSync(root));
    assert.equal(library.list().length, 3);
  } finally {
    done();
  }
});

test('files dragged onto a folder move there, under a free name, and keep their details', async () => {
  const { root, library, folders, moves, byName, done } = await setup();
  try {
    const movie = byName('movie');
    library.update([movie.id], { favorite: true, category: 'Films', addTags: ['vacances'] });
    write(path.join(root, 'Photos', 'movie.mp4'), Buffer.alloc(100, 9)); // A name already taken there.
    const photos = path.join(root, 'Photos');
    const result = await folders.moveFiles([movie.id, byName('loose').id, 'gone'], photos);
    assert.deepEqual(result, { moved: 2, failed: [] });
    assert.equal(byName('movie (2)').path, path.join(photos, 'movie (2).mp4'));
    assert.equal(byName('movie (2)').favorite, true);
    assert.deepEqual(byName('movie (2)').tags, ['vacances']);
    assert.equal(byName('loose').dir, photos);
    assert.equal(moves.length, 2);
    // An old id still finds the file it was given to.
    assert.equal(library.get(movie.id).path, path.join(photos, 'movie (2).mp4'));
    // Already there: nothing moves.
    assert.deepEqual(await folders.moveFiles([byName('loose').id], photos), { moved: 0, failed: [] });
    await assert.rejects(folders.moveFiles([byName('loose').id], os.tmpdir()));
  } finally {
    done();
  }
});

test('a file moved to another disk is copied, checked, and its original goes to the Recycle Bin', async () => {
  const { root, library, folders, trashed, byName, done } = await setup();
  try {
    const movie = byName('movie');
    const before = await fingerprint(movie.path, movie.size);
    // The rename fails as it does between two disks.
    library.relocate = async () => {
      const error = new Error('cross-device link not permitted');
      error.code = 'EXDEV';
      throw error;
    };
    const photos = path.join(root, 'Photos');
    assert.deepEqual(await folders.moveFiles([movie.id], photos), { moved: 1, failed: [] });
    const copy = path.join(photos, 'movie.mp4');
    assert.equal(await fingerprint(copy, movie.size), before);
    assert.equal(fs.statSync(copy).mtimeMs, OLD.getTime());
    assert.deepEqual(trashed, [movie.path]);
    assert.ok(!fs.existsSync(movie.path));
    assert.deepEqual(fs.readdirSync(photos).filter((name) => name.endsWith('.part')), []);
  } finally {
    done();
  }
});

test('categories and tags sort files without moving them', async () => {
  const { settings, library, byName, done } = await setup();
  try {
    const organizer = new Organizer({ library, settings });
    assert.equal(organizer.addCategory('  Films  '), 'Films');
    assert.equal(organizer.addCategory('films'), 'Films');
    assert.throws(() => organizer.addCategory('   '));
    organizer.addCategory('Vacances');
    library.update([byName('movie').id, byName('older').id], { category: 'Films', addTag: '#Famille' });
    library.update([byName('beach').id], { category: 'Vacances', addTags: ['été', 'famille'] });
    assert.deepEqual(byName('beach').tags, ['été', 'famille']);

    // Renamed onto another one, two categories become one.
    assert.equal(organizer.renameCategory('Vacances', 'FILMS'), 'Films');
    assert.equal(byName('beach').category, 'Films');
    assert.deepEqual(organizer.categories(), ['Films']);
    organizer.addCategory('Photos');
    organizer.orderCategories(['Photos', 'nope']);
    assert.deepEqual(organizer.categories(), ['Photos', 'Films']);
    organizer.setCategoryLook('Photos', { color: 'violet' });
    organizer.removeCategory('Films');
    assert.equal(byName('movie').category, '');

    organizer.setTagColor('famille', 'violet');
    assert.throws(() => organizer.setTagColor('famille', 'nope'));
    assert.equal(organizer.renameTag('famille', 'Family'), 'family');
    assert.deepEqual(byName('beach').tags, ['été', 'family']);
    assert.deepEqual(organizer.tagColors(), { family: 'violet' });
    organizer.removeTag('été');
    assert.deepEqual(byName('beach').tags, ['family']);
    library.update([byName('beach').id], { removeTag: 'family' });
    assert.deepEqual(byName('beach').tags, []);
    // Nothing moved on disk.
    assert.equal(byName('beach').path.endsWith(path.join('Photos', 'beach.jpg')), true);
  } finally {
    done();
  }
});

test('a file is new until it is opened, when it came after the first start', async () => {
  const { settings, library, byName, done } = await setup();
  try {
    assert.equal(byName('movie').isNew, false);
    settings.data.newSince = OLD.getTime() - 1000;
    assert.equal(byName('movie').isNew, true);
    library.update([byName('movie').id], { seen: true });
    assert.equal(byName('movie').isNew, false);
    library.update([byName('movie').id], { title: '  Mon   film  ' });
    assert.equal(byName('movie').title, 'Mon film');
  } finally {
    done();
  }
});
