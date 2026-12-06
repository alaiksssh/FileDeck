import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Welcome, FILE } = require('../src/main/welcome');

test('the screen shows until its file is written, and again once the file is deleted', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediadeck-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const welcome = new Welcome(dir);
  assert.equal(welcome.needed, true);
  welcome.done('Seen.');
  assert.equal(welcome.needed, false);
  assert.match(fs.readFileSync(path.join(dir, FILE), 'utf8'), /^Seen\.\r\n$/);
  assert.equal(new Welcome(dir).needed, false);
  fs.rmSync(path.join(dir, FILE));
  assert.equal(new Welcome(dir).needed, true);
});
