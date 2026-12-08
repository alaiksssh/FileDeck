import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  fresh, changed, turnedSize, outputSize, drawMatrix, invert, apply, rotated, flipped, filterOf, clampRect, fitRatio, fitInside,
} from '../src/shared/pictureEdit.mjs';

const require = createRequire(import.meta.url);
const src = { w: 400, h: 300 };
const close = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 1e-9);

test('a picture with no change is not changed', () => {
  assert.equal(changed(fresh()), false);
  assert.equal(changed({ ...fresh(), scale: 0.5 }), true);
});

test('turning a quarter swaps the sides, four quarters come back', () => {
  let ops = rotated(src, fresh(), 1);
  assert.deepEqual(turnedSize(src, ops), { w: 300, h: 400 });
  for (let i = 0; i < 3; i += 1) ops = rotated(src, ops, 1);
  assert.equal(ops.rotate, 0);
  assert.equal(rotated(src, fresh(), -1).rotate, 270);
});

test('the corners of the original land on the corners of the turned picture', () => {
  const ops = rotated(src, fresh(), 1);
  const m = drawMatrix(src, ops, 1);
  // Turned right: the top left corner goes to the top right.
  assert.ok(close(apply(m, [0, 0]), [300, 0]));
  assert.ok(close(apply(m, [400, 300]), [0, 400]));
  assert.ok(close(apply(invert(m), apply(m, [123, 45])), [123, 45]));
});

test('a mirror then a turn looks as turned on the screen', () => {
  // Mirrored left to right, then turned right: the top left of the screen picture is the bottom left of the original... seen mirrored.
  const ops = rotated(src, flipped(src, fresh(), 'x'), 1);
  const m = drawMatrix(src, ops, 1);
  // What showed at the top right before the turn (the original's top left, mirrored) is now at the bottom right.
  assert.ok(close(apply(m, [0, 0]), [300, 400]));
});

test('a crop follows the turns and mirrors', () => {
  const ops = { ...fresh(), crop: { x: 10, y: 20, w: 100, h: 50 } };
  const right = rotated(src, ops, 1);
  assert.deepEqual(right.crop, { x: 300 - 20 - 50, y: 10, w: 50, h: 100 });
  assert.deepEqual(rotated(src, right, -1).crop, ops.crop);
  assert.deepEqual(flipped(src, ops, 'x').crop, { x: 400 - 10 - 100, y: 20, w: 100, h: 50 });
  assert.deepEqual(outputSize(src, { ...ops, scale: 0.5 }), { w: 50, h: 25 });
});

test('light, crops and fitting', () => {
  assert.equal(filterOf({ brightness: 0, contrast: 0, saturation: 0 }), 'none');
  assert.equal(filterOf({ brightness: 50, contrast: -100, saturation: 0 }), 'brightness(1.50) contrast(0.00) saturate(1.00)');
  assert.deepEqual(clampRect({ x: -5, y: 290, w: 50, h: 50 }, src), { x: 0, y: 250, w: 50, h: 50 });
  assert.deepEqual(fitRatio({ x: 0, y: 0, w: 400, h: 300 }, 1), { x: 50, y: 0, w: 300, h: 300 });
  assert.deepEqual(fitInside({ w: 4000, h: 3000 }, 1920), { w: 1920, h: 1440, ratio: 0.48 });
  assert.deepEqual(fitInside({ w: 400, h: 300 }, 1920), { w: 400, h: 300, ratio: 1 });
});

test('pictures: a copy never replaces a file, over the file sends the original to the bin', async () => {
  const { Pictures, outputOf, looksLike } = require('../src/main/pictures.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-pictures-'));
  const file = path.join(dir, 'Photo.jpg');
  const old = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(1)]);
  fs.writeFileSync(file, old);
  const stat = fs.statSync(file);
  const bin = [];
  const scheduled = [];
  const library = { meta: { data: { oldkey: { tags: ['mer'] } }, save() {} }, schedule: (ms) => scheduled.push(ms) };
  const pictures = new Pictures({ library, trashItem: async (f) => { bin.push(fs.readFileSync(f)); fs.rmSync(f); } });
  const clip = { kind: 'image', key: 'oldkey', ext: 'jpg', name: 'Photo', path: file, stamp: `${stat.size}:${stat.mtimeMs}` };
  const made = Buffer.from([0xff, 0xd8, 0xff, 0xdb, ...Array(60).fill(2)]);

  const copy = await pictures.save(clip, made, { mode: 'copy' });
  // The suffix is that of the language of the run ("edited" in the tests).
  assert.match(copy.name, /^Photo \([^)]+\)\.jpg$/);
  const second = await pictures.save(clip, made, { mode: 'copy' });
  assert.match(second.name, /^Photo \([^)]+\) \(2\)\.jpg$/);

  await assert.rejects(pictures.save(clip, Buffer.from('not a picture at all, really'), { mode: 'over' }));
  await pictures.save(clip, made, { mode: 'over' });
  assert.deepEqual(fs.readFileSync(file), made);
  assert.deepEqual(bin, [old]);
  assert.ok(Object.values(library.meta.data).filter((m) => m.tags?.includes('mer')).length >= 2);
  assert.ok(!fs.readdirSync(dir).some((name) => name.includes('part')));

  assert.deepEqual(outputOf('GIF'), { ext: 'png', type: 'image/png', same: false });
  await assert.rejects(pictures.save({ ...clip, ext: 'gif' }, made, { mode: 'over' }));
  assert.equal(looksLike(Buffer.from('RIFF....WEBPVP8 data'), 'webp'), true);
});
