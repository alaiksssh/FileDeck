import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { libraryHeaders } = require('../src/main/protocol');

test('a file of the library never runs as a page: sandboxed, and other files as text, sound or bytes', () => {
  const video = libraryHeaders({ kind: 'video', path: 'C:\\Films\\a.mp4' });
  assert.match(video['Content-Security-Policy'], /^sandbox/);
  assert.equal(video['Content-Type'], undefined); // Its own type, for the player.
  assert.equal(libraryHeaders({ kind: 'file', path: 'C:\\Docs\\notes.TXT' })['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(libraryHeaders({ kind: 'file', path: 'C:\\Docs\\song.mp3' })['Content-Type'], undefined);
  for (const name of ['page.html', 'logo.svg', 'tool.js', 'report.pdf']) {
    const headers = libraryHeaders({ kind: 'file', path: `C:\\Docs\\${name}` });
    assert.equal(headers['Content-Type'], 'application/octet-stream', name);
    assert.match(headers['Content-Disposition'], /^attachment/, name);
    assert.match(headers['Content-Security-Policy'], /^sandbox/, name);
  }
});
