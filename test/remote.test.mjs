import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Remote } = require('../src/main/remote');
const { Privacy } = require('../src/main/privacy');

const fakeStore = (data = {}) => ({ data, saves: 0, save() { this.saves += 1; } });

const PHONE = '0123456789abcdef';

/** A server on a free port of this PC, with a library of three files, one of them locked. */
async function setup({ links = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-remote-'));
  const root = path.join(dir, 'Médias');
  const secret = path.join(root, 'Secret');
  fs.mkdirSync(secret, { recursive: true });
  const write = (file, text) => {
    fs.writeFileSync(file, text);
    return file;
  };
  const clips = [
    { id: 'a1', key: 'ka', kind: 'image', name: 'Plage', ext: 'jpg', dir: root, path: write(path.join(root, 'Plage.jpg'), 'plage'), tags: [] },
    { id: 'b2', key: 'kb', kind: 'video', name: 'Film', ext: 'mp4', dir: root, path: write(path.join(root, 'Film.mp4'), '0123456789'), tags: [] },
    { id: 'c3', key: 'kc', kind: 'image', name: 'Privé', ext: 'jpg', dir: secret, path: write(path.join(secret, 'Privé.jpg'), 'privé'), tags: [] },
  ];
  const thumb = write(path.join(dir, 'thumb.jpg'), 'thumb');
  const settings = fakeStore({ folders: [root] });
  const meta = fakeStore({});
  const privacy = new Privacy({ settings, meta, t: (key) => key, delay: async () => {} });
  await privacy.setPin('2580');
  privacy.setFolder(secret, { locked: true });
  // The PC stays unlocked: a phone must not see through it.
  const library = {
    get(id) {
      const clip = clips.find((item) => item.id === id);
      if (!clip) throw new Error('clip.notFound');
      return clip;
    },
    knows: (other) => other === root || other === secret,
    thumbOf: () => null,
  };
  const tree = [{ path: root, name: 'Médias', children: [{ path: secret, name: 'Secret', children: [] }] }];
  const calls = [];
  const record = (name) => async (...args) => {
    calls.push([name, ...args]);
    return name === 'moveFiles' ? { moved: args[0].length, failed: [] } : null;
  };
  const actions = Object.fromEntries(['update', 'rename', 'trash', 'moveFiles', 'createFolder', 'renameFolder', 'addCategory',
    'renameCategory', 'removeCategory', 'addTag', 'renameTag', 'removeTag', 'changed', 'playable', 'cancelPlayable']
    .map((name) => [name, record(name)]));
  let now = 1e12;
  const remote = new Remote({
    settings,
    library,
    derived: { thumb: async () => thumb, readyCopy: async () => null },
    privacy,
    state: (unlocked) => ({ version: '9.9.9', scanned: true, theme: 'grey', accent: 'cyan', categories: [], tags: [], ...privacy.view(clips, tree, unlocked) }),
    actions,
    language: () => 'fr',
    t: (key) => key,
    version: '9.9.9',
    links,
    port: 0,
    now: () => now,
  });
  await remote.start();
  const base = `http://127.0.0.1:${remote.server.address().port}`;
  // What HubStation adds to every request of the phone: the key of this run and the phone's id.
  let hub = { 'x-hub-key': remote.key, 'x-hub-device': PHONE };
  const get = (url, headers = {}) => fetch(base + url, { headers: { ...hub, ...headers } });
  const post = (name, body, headers = { 'X-Shelf': '1' }) => fetch(`${base}/api/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...hub, ...headers }, body: JSON.stringify(body),
  });
  const as = (headers) => { hub = headers; };
  const done = async () => {
    await remote.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { remote, settings, privacy, clips, root, secret, calls, get, post, as, done, dir, tick: (ms) => { now += ms; } };
}

test('only HubStation, with the key of this run, gets anything: the page included', async () => {
  const { remote, get, as, done } = await setup();
  try {
    assert.equal(remote.server.address().address, '127.0.0.1', 'never on the network');
    for (const headers of [{}, { 'x-hub-key': 'x'.repeat(43), 'x-hub-device': PHONE }, { 'x-hub-key': remote.key }, { 'x-hub-key': remote.key, 'x-hub-device': 'phone' }]) {
      as(headers);
      for (const url of ['/', '/api/hello', '/api/state', '/media/a1', '/thumb/a1', '/ui/remote/phone.js']) {
        assert.equal((await get(url)).status, 403, `${url} with ${JSON.stringify(headers)}`);
      }
    }
    as({ 'x-hub-key': remote.key, 'x-hub-device': PHONE });
    assert.equal((await get('/api/state')).status, 200);
    assert.deepEqual((await (await get('/api/hello')).json()).value, { language: 'fr', paired: true });
  } finally {
    await done();
  }
});

test('the link for HubStation: written only when HubStation is on this PC, removed at the end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filedeck-link-'));
  const links = path.join(dir, 'HubStation', 'links');
  const absent = await setup({ links });
  try {
    assert.equal(fs.existsSync(links), false, 'no HubStation: nothing written');
    assert.equal(absent.remote.view().linked, false);
  } finally {
    await absent.done();
  }
  fs.mkdirSync(path.dirname(links), { recursive: true });
  const { remote, done } = await setup({ links });
  const file = path.join(links, 'filedeck.json');
  try {
    const link = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual([link.id, link.port, link.key, link.pid, link.version], ['filedeck', remote.server.address().port, remote.key, process.pid, '9.9.9']);
    assert.equal(remote.view().linked, true);
    assert.equal(JSON.stringify(remote.view()).includes(remote.key), false, 'the settings page never gets the key');
  } finally {
    await done();
  }
  assert.equal(fs.existsSync(file), false, 'removed when FileDeck stops');
  // Another run's link is left alone.
  fs.writeFileSync(file, JSON.stringify({ id: 'filedeck', pid: process.pid + 1 }));
  const other = await setup({ links });
  fs.writeFileSync(file, JSON.stringify({ id: 'filedeck', pid: process.pid + 1 }));
  await other.done();
  assert.equal(fs.existsSync(file), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a phone has its own lock: locked files stay out until the PIN is typed on it', async () => {
  const { get, post, tick, done } = await setup();
  try {
    const ids = async () => (await (await get('/api/state')).json()).value.clips.map((clip) => clip.id);
    assert.deepEqual(await ids(), ['a1', 'b2'], 'the PC is unlocked, the phone is not');
    assert.equal((await get('/thumb/c3')).status, 404);
    assert.equal((await get('/media/c3')).status, 404);
    assert.equal((await (await post('unlock', { pin: '0000' })).json()).error, 'privacy.wrongPin');
    assert.equal((await (await post('unlock', { pin: '2580' })).json()).value, true);
    assert.deepEqual(await ids(), ['a1', 'b2', 'c3']);
    assert.equal(await (await get('/media/c3')).text(), 'privé');
    // Left alone for a while, the phone locks itself.
    tick(16 * 60e3);
    assert.deepEqual(await ids(), ['a1', 'b2']);
  } finally {
    await done();
  }
});

test('locking on the PC locks the phones; each phone has its own lock', async () => {
  const { remote, get, post, as, done } = await setup();
  try {
    await post('unlock', { pin: '2580' });
    assert.equal((await get('/media/c3')).status, 200);
    as({ 'x-hub-key': remote.key, 'x-hub-device': 'fedcba9876543210' });
    assert.equal((await get('/media/c3')).status, 404, 'another phone stays locked');
    as({ 'x-hub-key': remote.key, 'x-hub-device': PHONE });
    remote.lockAll();
    assert.equal((await get('/media/c3')).status, 404);
  } finally {
    await done();
  }
});

test('files are served with ranges, thumbnails can be kept by the phone', async () => {
  const { get, done } = await setup();
  try {
    const part = await get('/media/b2', { range: 'bytes=2-5' });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), '2345');
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
    const thumb = await get('/thumb/a1?ka');
    assert.equal(await thumb.text(), 'thumb');
    assert.match(thumb.headers.get('cache-control'), /private/);
    assert.equal((await get('/play/b2')).status, 404, 'no copy for the player made yet');
    assert.equal((await get('/media/zz')).status, 404);
  } finally {
    await done();
  }
});

test('changes need the header no other site can send, and only allowed details of a file change', async () => {
  const { get, post, calls, secret, done } = await setup();
  try {
    assert.equal((await post('update', { ids: ['a1'], patch: { favorite: true } }, {})).status, 403);
    await post('update', { ids: ['a1'], patch: { favorite: true, edit: { pieces: [] }, thumb: 3, category: 'Été' } });
    assert.deepEqual(calls.at(-1), ['update', ['a1'], { favorite: true, category: 'Été' }]);
    // A locked file, a locked folder, a folder outside the library: refused while the phone is locked.
    assert.equal((await (await post('update', { ids: ['c3'], patch: { favorite: true } })).json()).error, 'clip.notFound');
    assert.equal((await (await post('moveFiles', { ids: ['a1'], dir: secret })).json()).error, 'folders.outside');
    assert.equal((await (await post('createFolder', { parent: 'C:\\Windows', name: 'x' })).json()).error, 'folders.outside');
    assert.equal((await (await post('update', { ids: ['a1'], patch: { locked: false } })).json()).error, 'privacy.locked');
    assert.equal((await (await post('format', {})).json()).error, 'main.denied');
    const before = calls.length;
    await post('unlock', { pin: '2580' });
    assert.deepEqual((await (await post('moveFiles', { ids: ['a1', 'c3'], dir: secret })).json()).value, { moved: 2, failed: [] });
    assert.equal(calls.length, before + 1);
    assert.equal((await get('/api/state')).status, 200);
  } finally {
    await done();
  }
});

test('the page and its modules are served, nothing else of the app or the disk', async () => {
  const { get, done } = await setup();
  try {
    const page = await get('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal((await get('/ui/remote/phone.js')).status, 200);
    assert.equal((await get('/shared/i18n.mjs')).status, 200);
    assert.equal((await get('/ui/js/icons.js')).status, 200);
    // Refused: not found, never the file.
    for (const url of ['/ui/js/library.js', '/main/main.js', '/ui/remote/../../main/main.js', '/ui/remote/..%2f..%2fmain%2fmain.js',
      '/ui/remote/..%5c..%5cmain%5cmain.js']) {
      const response = await get(url);
      assert.ok([401, 404].includes(response.status), url);
      assert.equal((await response.text()).includes('require('), false, url);
    }
  } finally {
    await done();
  }
});

test('stopped, the server closes and the phones lose their unlock', async () => {
  const { remote, post, done } = await setup();
  try {
    await post('unlock', { pin: '2580' });
    await remote.stop();
    assert.equal(remote.server, null);
    assert.equal(remote.view().running, false);
  } finally {
    await done();
  }
});

test('the page is quick to load again: modules listed, compressed, and kept by the phone for good', async () => {
  const { remote, get, done } = await setup();
  try {
    const html = await (await get('/')).text();
    const [, mark] = /src="v\/([0-9a-f]{12})\/ui\/remote\/phone\.js"/.exec(html);
    for (const name of ['ui/remote/viewer.js', 'shared/i18n.mjs', 'shared/locales/fr.mjs', 'ui/js/icons.js']) {
      assert.ok(html.includes(`<link rel="modulepreload" href="v/${mark}/${name}">`), name);
    }
    const kept = await get(`/v/${mark}/ui/remote/phone.js`, { 'accept-encoding': 'gzip' });
    assert.match(kept.headers.get('cache-control'), /immutable/);
    assert.equal(kept.headers.get('content-encoding'), 'gzip');
    assert.equal(await kept.text(), fs.readFileSync(new URL('../src/ui/remote/phone.js', import.meta.url), 'utf8'));
    const old = await get('/v/000000000000/ui/remote/phone.js', { 'accept-encoding': 'identity' });
    assert.deepEqual([old.status, old.headers.get('cache-control'), old.headers.get('content-encoding')], [200, 'no-cache', null]);
    for (const url of [`/v/${mark}/main/main.js`, `/v/${mark}/ui/remote/..%2f..%2fmain%2fmain.js`]) assert.equal((await get(url)).status, 404, url);

    // The stream says where the PC is, so that a phone only reads the state again after a change.
    const { revision } = (await (await get('/api/state')).json()).value;
    const hello = async () => {
      const response = await get('/api/events');
      const reader = response.body.getReader();
      const text = Buffer.from((await reader.read()).value).toString();
      await reader.cancel();
      return JSON.parse(/event: hello\ndata: (.*)/.exec(text)[1]).revision;
    };
    assert.equal(await hello(), revision);
    remote.changed();
    assert.notEqual(await hello(), revision);
  } finally {
    await done();
  }
});
