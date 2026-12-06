import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resumeAt, filmFrames, stripIndex, shuffled, nextVideo } from '../src/shared/playback.mjs';

test('a video takes up again where it stopped, unless near its start or its end', () => {
  assert.equal(resumeAt(42.37, 600), 42.4);
  assert.equal(resumeAt(2, 600), null, 'just started');
  assert.equal(resumeAt(580, 600), null, 'the last 5 % count as watched');
  assert.equal(resumeAt(4, 8), 4, 'short videos too');
  assert.equal(resumeAt(5.5, 8), null, 'the last 3 s at least');
  assert.equal(resumeAt(NaN, 8), null);
  assert.equal(resumeAt(4, 0), null);
});

test('the picture over the bar is the one of the film strip at that time', () => {
  assert.equal(filmFrames(8), 14);
  assert.equal(filmFrames(600), 80);
  assert.equal(stripIndex(0, 8), 0);
  assert.equal(stripIndex(8, 8), 13, 'the end is the last picture');
  assert.equal(stripIndex(4, 8), 7);
  assert.equal(stripIndex(3, 0), 0);
  // main/derived.js counts them with the same rule: a change there must come here too.
  const derived = fs.readFileSync(new URL('../src/main/derived.js', import.meta.url), 'utf8');
  assert.match(derived, /Math\.round\(Math\.min\(80, Math\.max\(14, duration \/ 3\)\)\)/);
});

test('a random queue holds every file once, the one picked first', () => {
  const ids = [1, 2, 3, 4, 5, 6];
  const queue = shuffled(ids, 4);
  assert.equal(queue[0], 4);
  assert.deepEqual([...queue].sort(), ids);
  assert.deepEqual(shuffled(ids, null, () => 0.999).sort(), ids);
  assert.deepEqual(shuffled([], 1), []);
});

test('the next video skips what cannot be played', () => {
  const kinds = { a: 'video', b: 'image', c: 'video' };
  const playable = (id) => kinds[id] === 'video';
  assert.equal(nextVideo(['a', 'b', 'c'], 0, playable), 'c');
  assert.equal(nextVideo(['a', 'b', 'c'], 2, playable), null);
});
