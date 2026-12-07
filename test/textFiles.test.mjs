import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { editable, syntaxOf } from '../src/shared/fileTypes.mjs';

const require = createRequire(import.meta.url);
const { Library } = require('../src/main/library');
const { Folders } = require('../src/main/folders');
const { TextFiles, decode, encode, lineEnds } = require('../src/main/textFiles');

const store = (data = {}) => ({ data, save() {} });
const OLD = new Date(Date.now() - 60000);
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.utimesSync(file, OLD, OLD);
};

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-text-'));
  const settings = { data: { folders: [root] } };
  const meta = store();
  const library = new Library({ settings, meta, index: store() });
  const folders = new Folders({ library, settings, trashItem: async () => {} });
  const texts = new TextFiles({ library, folders });
  return { root, meta, library, texts, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('the editor opens text and code files, and colours each by its language', () => {
  for (const ext of ['txt', 'properties', 'YML', 'json', 'log', 'cfg', 'csv', 'mcmeta']) assert.equal(editable(ext), true, ext);
  for (const ext of ['pdf', 'zip', 'exe', 'mp4', '']) assert.equal(editable(ext), false, ext);
  assert.equal(syntaxOf('properties'), 'ini');
  assert.equal(syntaxOf('yaml'), 'yaml');
  assert.equal(syntaxOf('mcmeta'), 'json');
  assert.equal(syntaxOf('py'), 'code');
  assert.equal(syntaxOf('txt'), 'plain');
});

test('encodings and line ends come back as they were', () => {
  assert.deepEqual(decode(Buffer.from('é\n')), { text: 'é\n', encoding: 'utf8' });
  assert.equal(decode(Buffer.from([0xef, 0xbb, 0xbf, 0x61])).encoding, 'utf8bom');
  assert.equal(decode(Buffer.from([0xff, 0xfe, 0x61, 0x00])).text, 'a');
  assert.deepEqual(decode(Buffer.from([0x63, 0x61, 0x66, 0xe9])), { text: 'café', encoding: 'latin1' });
  assert.throws(() => decode(Buffer.from([0x50, 0x4b, 0x00, 0x03])));
  for (const encoding of ['utf8', 'utf8bom', 'utf16le', 'latin1']) {
    assert.equal(decode(encode('Crème\n', encoding)).text, 'Crème\n', encoding);
  }
  // A character a code page cannot hold: the file becomes UTF-8 rather than lose it.
  assert.equal(decode(encode('10 €', 'latin1')).text, '10 €');
  assert.equal(lineEnds('a\r\nb\r\n'), 'crlf');
  assert.equal(lineEnds('a\nb\r\nc\n'), 'lf');
});

test('a saved text keeps its line ends and its tags, and a change made elsewhere is noticed', async () => {
  const { root, meta, library, texts, done } = await setup();
  try {
    const file = path.join(root, 'server.properties');
    write(file, 'pvp=true\r\nmotd=hi\r\n');
    await library.scan();
    let [clip] = library.list();
    meta.data[clip.key] = { tags: ['serveur'], favorite: true };
    const read = await texts.read(library.get(clip.id));
    assert.equal(read.text, 'pvp=true\nmotd=hi\n');
    assert.equal(read.eol, 'crlf');
    const saved = await texts.save(library.get(clip.id), `${read.text}max=20\n`, read);
    assert.equal(fs.readFileSync(file, 'utf8'), 'pvp=true\r\nmotd=hi\r\nmax=20\r\n');
    [clip] = library.list();
    assert.deepEqual(clip.tags, ['serveur']);
    assert.equal(clip.favorite, true);
    // Another program writes it: the old time no longer matches.
    fs.writeFileSync(file, 'pvp=false\r\n');
    fs.utimesSync(file, OLD, new Date(saved.mtime + 5000));
    assert.deepEqual(await texts.save(library.get(clip.id), 'x', { mtime: saved.mtime }), { conflict: true });
    assert.equal(fs.readFileSync(file, 'utf8'), 'pvp=false\r\n');
    await texts.save(library.get(clip.id), 'x', { mtime: saved.mtime, force: true });
    assert.equal(fs.readFileSync(file, 'utf8'), 'x');
    await assert.rejects(texts.read({ ...clip, ext: 'zip' }));
  } finally {
    done();
  }
});

test('a new empty file is ready at once and never keeps the scan going', async () => {
  const { root, library, texts, done } = await setup();
  try {
    const id = await texts.create(root, 'notes.txt');
    const clip = library.get(id);
    assert.equal(clip.busy, undefined);
    assert.ok(clip.key);
    await assert.rejects(texts.create(root, 'notes.txt'));
    await assert.rejects(texts.create(root, 'a/b.txt'));
    // Left alone, an empty file is not "being written": no new scan is planned for it.
    write(path.join(root, 'old empty.log'), '');
    await library.scan();
    assert.equal(library.timer, null);
    assert.ok(library.list().every((item) => !item.busy));
  } finally {
    library.stop();
    done();
  }
});

test('a file sent from a phone lands under a free name, whole', async () => {
  const { root, library, texts, done } = await setup();
  try {
    write(path.join(root, 'world.zip'), 'old');
    const name = await texts.receive(Readable.from([Buffer.from('new '), Buffer.from('world')]), root, 'world.zip');
    assert.equal(name, 'world (2).zip');
    assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), 'new world');
    assert.equal(fs.readFileSync(path.join(root, 'world.zip'), 'utf8'), 'old');
    assert.deepEqual(fs.readdirSync(root).filter((file) => file.endsWith('.part')), []);
    await assert.rejects(texts.receive(Readable.from([Buffer.from('x')]), root, '..'));
  } finally {
    library.stop();
    done();
  }
});
