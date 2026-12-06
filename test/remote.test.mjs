import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Remote, isPrivate, deviceKind, addresses } = require('../src/main/remote');
const { Privacy } = require('../src/main/privacy');

const fakeStore = (data = {}) => ({ data, saves: 0, save() { this.saves += 1; } });

/** A server on a free port of this PC, with a library of three files, one of them locked. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediadeck-remote-'));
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
  const settings = fakeStore({ folders: [root], remote: { on: true, port: 0 } });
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
    // Only this PC, so that the tests never open a port to the network.
    listen: (server) => new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); }),
    now: () => now,
  });
  await remote.start();
  const base = `http://127.0.0.1:${remote.server.address().port}`;
  let cookie = '';
  const get = (url, headers = {}) => fetch(base + url, { headers: { cookie, ...headers } });
  const post = (name, body, headers = { 'X-Shelf': '1' }) => fetch(`${base}/api/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: JSON.stringify(body),
  });
  const pair = async () => {
    const response = await post('pair', { code: remote.code });
    cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  };
  const done = async () => {
    await remote.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { remote, settings, privacy, clips, root, secret, calls, get, post, pair, done, tick: (ms) => { now += ms; } };
}

test('only private networks are answered: home, link, loopback and Tailscale', () => {
  for (const ip of ['192.168.1.20', '::ffff:192.168.1.20', '10.0.0.5', '172.16.3.4', '172.31.255.1', '100.101.102.103',
    '127.0.0.1', '::1', 'fe80::1', 'fd7a:115c:a1e0::1', '169.254.3.3']) assert.equal(isPrivate(ip), true, ip);
  for (const ip of ['8.8.8.8', '::ffff:93.184.216.34', '172.32.0.1', '100.128.0.1', '2a01:cb00::1', '', undefined]) {
    assert.equal(isPrivate(ip), false, String(ip));
  }
});

test('the addresses to type list the home network first, Tailscale after, and nothing public', () => {
  const list = addresses(47811, {
    Tailscale: [{ family: 'IPv4', address: '100.88.1.2', internal: false }],
    'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.20', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
    Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    Box: [{ family: 'IPv4', address: '86.1.2.3', internal: false }],
  });
  assert.deepEqual(list.map((item) => item.url), ['http://192.168.1.20:47811', 'http://100.88.1.2:47811']);
  assert.equal(list[1].tailscale, true);
  assert.equal(deviceKind('Mozilla/5.0 (Linux; Android 14; K) Chrome/131'), 'android');
  assert.equal(deviceKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)'), 'iphone');
});

test('nothing of the library without pairing; a wrong code five times gives a new one', async () => {
  const { remote, get, post, done } = await setup();
  try {
    assert.equal((await get('/api/state')).status, 401);
    assert.equal((await get('/media/a1')).status, 401);
    assert.equal((await get('/thumb/a1')).status, 401);
    const hello = await (await get('/api/hello')).json();
    assert.deepEqual(hello.value, { language: 'fr', paired: false });
    const code = remote.code;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1) assert.equal((await (await post('pair', { code: wrong })).json()).error, 'remote.wrongCode');
    assert.equal(remote.code, code);
    await post('pair', { code: wrong });
    assert.notEqual(remote.code, code, 'the code changed after five wrong ones');
    assert.equal((await (await post('pair', { code })).json()).error, 'remote.wrongCode', 'the old code no longer works');
  } finally {
    await done();
  }
});

test('a paired phone keeps a token the PC only knows hashed, and the code serves once', async () => {
  const { remote, settings, get, pair, done } = await setup();
  try {
    const code = remote.code;
    const response = await pair();
    assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    const token = response.headers.get('set-cookie').split(';')[0].split('=')[1];
    assert.equal(JSON.stringify(settings.data).includes(token), false);
    assert.equal(settings.data.remote.devices.length, 1);
    assert.notEqual(remote.code, code);
    assert.equal((await get('/api/state')).status, 200);
    assert.equal((await (await get('/api/hello')).json()).value.paired, true);
    assert.equal(JSON.stringify(remote.view()).includes(settings.data.remote.devices[0].hash), false, 'the settings page never gets the hash');
  } finally {
    await done();
  }
});

test('a phone has its own lock: locked files stay out until the PIN is typed on it', async () => {
  const { get, post, pair, tick, done } = await setup();
  try {
    await pair();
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

test('locking on the PC locks the phones, and an unpaired phone no longer gets in', async () => {
  const { remote, get, post, pair, done } = await setup();
  try {
    await pair();
    await post('unlock', { pin: '2580' });
    remote.lockAll();
    assert.equal((await get('/media/c3')).status, 404);
    const [device] = remote.data.devices;
    remote.forget(device.id);
    assert.equal((await get('/api/state')).status, 401);
  } finally {
    await done();
  }
});

test('files are served with ranges, thumbnails can be kept by the phone', async () => {
  const { get, pair, done } = await setup();
  try {
    await pair();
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
  const { get, post, pair, calls, secret, done } = await setup();
  try {
    await pair();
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
    // Refused: not found, or not paired, never the file.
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

test('turned off, the server stops and the phones lose their unlock', async () => {
  const { remote, pair, post, done } = await setup();
  try {
    await pair();
    await post('unlock', { pin: '2580' });
    await remote.setOn(false);
    assert.equal(remote.server, null);
    assert.equal(remote.sessions.size, 0);
    assert.equal(remote.view().running, false);
  } finally {
    await done();
  }
});
