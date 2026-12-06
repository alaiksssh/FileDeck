import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { searcher } from '../src/shared/search.mjs';
import { byFolder, compressible } from '../src/shared/storage.mjs';

const require = createRequire(import.meta.url);
const { guessDate, validName } = require('../src/main/naming');
const { parseRange } = require('../src/main/protocol');
const { playMode } = require('../src/main/derived');
const { kindOf } = require('../src/main/library');

test('dates from file names: recorders, then phones and cameras', () => {
  assert.equal(guessDate('C:\\v\\2024-03-01 21-14-05.mp4', 7), new Date(2024, 2, 1, 21, 14, 5).getTime());
  assert.equal(guessDate('C:\\p\\IMG_20240301_211405.jpg', 7), new Date(2024, 2, 1, 21, 14, 5).getTime());
  assert.equal(guessDate('C:\\p\\PXL_20231224_080000123.jpg', 7), 7, 'no date where the digits run on');
  assert.equal(guessDate('C:\\p\\VID_20241399_211405.mp4', 7), 7, 'month 13 is no date');
  assert.equal(guessDate('C:\\v\\Film (1999).mkv', 7), 7);
});

test('file names are validated', () => {
  assert.ok(validName('Vacances été 2024'));
  for (const name of ['', ' a', 'a.', 'a/b', 'a:b', 'CON', 'lpt1.txt', 'x'.repeat(200)]) assert.ok(!validName(name), name);
});

test('HTTP ranges', () => {
  assert.deepEqual(parseRange('bytes=0-99', 1000), [0, 99]);
  assert.deepEqual(parseRange('bytes=900-', 1000), [900, 999]);
  assert.deepEqual(parseRange('bytes=-100', 1000), [900, 999]);
  assert.equal(parseRange('items=1-2', 1000), null);
});

test('videos and pictures are told apart by their extension', () => {
  assert.equal(kindOf('a.MP4'), 'video');
  assert.equal(kindOf('a.mkv'), 'video');
  assert.equal(kindOf('a.JPEG'), 'image');
  assert.equal(kindOf('a.webp'), 'image');
});

test('the player reads what it can, a copy is made of the rest', () => {
  const video = (ext, codec, audio = 'aac') => ({ ext, codec, audio: audio ? [{ codec: audio }] : [] });
  assert.equal(playMode(video('mp4', 'h264')), 'direct');
  assert.equal(playMode(video('mkv', 'hevc', 'opus')), 'direct');
  assert.equal(playMode(video('webm', 'vp9', null)), 'direct');
  assert.equal(playMode(video('mkv', 'h264', 'ac3')), 'remux', 'films with AC3 sound would play silent');
  assert.equal(playMode(video('avi', 'h264', 'mp3')), 'remux');
  assert.equal(playMode(video('avi', 'mpeg4', 'mp3')), 'encode');
  assert.equal(playMode(video('wmv', 'wmv3', 'wmav2')), 'encode');
});

test('the search reads names, folders, categories and tags', () => {
  const clip = { name: 'IMG_0042', title: 'Plage', ext: 'jpg', dir: 'D:\\Photos\\Été 2024', category: 'Vacances', tags: ['mer', 'famille'] };
  const finds = (query) => searcher(query)(clip);
  assert.ok(finds('plage'));
  assert.ok(finds('ete'), 'accents do not count');
  assert.ok(finds('vacances #mer'));
  assert.ok(finds('jpg'));
  assert.ok(!finds('#vacances'), 'a # looks only at tags');
  assert.ok(!finds('montagne'));
});

test('sizes by folder under each root, and only videos are compressed', () => {
  const file = (sub, size, extra = {}) => ({ root: 'D:\\Media', path: `D:\\Media\\${sub}`, size, kind: 'video', codec: 'h264', ...extra });
  const rows = byFolder([file('Films\\a.mkv', 50), file('Films\\Saga\\b.mkv', 30), file('c.mp4', 5), file('Clips\\d.mp4', 10)]);
  assert.deepEqual(rows.map((row) => [row.dir, row.size, row.count]), [
    ['D:\\Media\\Films', 80, 2], ['D:\\Media\\Clips', 10, 1], ['D:\\Media', 5, 1]]);
  assert.ok(compressible(file('a.mp4', 10)));
  assert.ok(!compressible(file('a.mp4', 10, { codec: 'hevc' })));
  assert.ok(!compressible(file('a.jpg', 10, { kind: 'image', codec: 'mjpeg' })));
});
