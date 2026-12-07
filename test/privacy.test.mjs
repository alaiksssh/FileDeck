import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Privacy } = require('../src/main/privacy');

const ROOT = path.resolve('/media');
const at = (...parts) => path.join(ROOT, ...parts);
const fakeStore = (data = {}) => ({ data, saves: 0, save() { this.saves += 1; } });

function setup() {
  const settings = fakeStore({ folders: [ROOT] });
  const meta = fakeStore({ a: {}, b: { favorite: true }, c: { locked: true }, d: {} });
  const waits = [];
  const privacy = new Privacy({ settings, meta, t: (key) => key, delay: async (ms) => { waits.push(ms); } });
  const clips = [
    { id: '1', key: 'a', dir: ROOT },
    { id: '2', key: 'b', dir: ROOT },
    { id: '3', key: 'c', dir: ROOT },
    { id: '4', key: 'd', dir: at('Secret', 'Deep') },
  ];
  const tree = [{ path: ROOT, name: 'media', children: [{ path: at('Secret'), name: 'Secret', children: [{ path: at('Secret', 'Deep'), name: 'Deep', children: [] }] }] }];
  return { settings, meta, privacy, clips, tree, waits };
}

test('a locked file stays out of the page until the PIN is typed', async () => {
  const { privacy, clips, tree } = setup();
  await privacy.setPin('1234');
  privacy.lock();
  let view = privacy.view(clips, tree);
  assert.deepEqual(view.clips.map((clip) => clip.id), ['1', '2', '4']);
  assert.equal('hidden' in view.clips[1], false);
  assert.equal(privacy.allows(clips[2]), false);
  await privacy.unlock('1234');
  view = privacy.view(clips, tree);
  assert.deepEqual(view.clips.map((clip) => clip.id), ['1', '2', '3', '4']);
  assert.equal(view.clips[2].locked, true);
  assert.deepEqual(view.privacy, { pin: true, pinLength: 4, unlocked: true, orphans: false });
});

test('a tag that only locked files carry leaves the list while they are locked', async () => {
  const { privacy, clips, tree } = setup();
  clips[2].tags = ['secret', 'both'];
  clips[0].tags = ['both'];
  await privacy.setPin('1234');
  privacy.lock();
  assert.deepEqual(privacy.view(clips, tree, false, ['secret', 'both', 'empty']).tags, ['both', 'empty']);
  assert.deepEqual(privacy.view(clips, tree, true, ['secret', 'both', 'empty']).tags, ['secret', 'both', 'empty']);
});

test('the length of the PIN is kept, and learnt for a PIN made before it was', async () => {
  const { privacy, settings, clips, tree } = setup();
  await privacy.setPin('123456');
  assert.equal(privacy.view(clips, tree).privacy.pinLength, 6);
  delete settings.data.pin.length;
  privacy.lock();
  assert.equal(privacy.view(clips, tree).privacy.pinLength, null);
  await assert.rejects(privacy.unlock('0000'), /privacy.wrongPin/);
  assert.equal(settings.data.pin.length, undefined); // A wrong PIN teaches nothing.
  await privacy.unlock('123456');
  assert.equal(privacy.view(clips, tree).privacy.pinLength, 6);
});

test('a locked folder takes its folders and files with it', async () => {
  const { privacy, clips, tree } = setup();
  await privacy.setPin('2468');
  privacy.setFolder(at('Secret'), { locked: true });
  privacy.lock();
  const view = privacy.view(clips, tree);
  assert.equal(view.tree[0].children.length, 0);
  assert.equal(view.clips.some((clip) => clip.id === '4'), false);
  assert.equal(privacy.allows(clips[3]), false);

  await privacy.unlock('2468');
  const shown = privacy.view(clips, tree);
  assert.equal(shown.tree[0].children[0].locked, true);
  assert.equal(shown.clips.find((clip) => clip.id === '4').inLocked, true);
});

test('a phone sees with its own lock: the PIN typed on the PC does not open it', async () => {
  const { privacy, clips, tree } = setup();
  await privacy.setPin('1234');
  privacy.setFolder(at('Secret'), { locked: true });
  assert.equal(privacy.unlocked, true); // The PC, just after making the PIN.
  const phone = privacy.view(clips, tree, false);
  assert.deepEqual(phone.clips.map((clip) => clip.id), ['1', '2']);
  assert.equal(phone.tree[0].children.length, 0);
  assert.deepEqual(phone.privacy, { pin: true, pinLength: 4, unlocked: false, orphans: false });
  assert.equal(privacy.allows(clips[2], false), false);
  assert.throws(() => privacy.mayLock(false, false), /privacy.locked/);
  assert.throws(() => privacy.setFolder(at('Secret'), { locked: false }, false), /privacy.locked/);
  privacy.lock();
  assert.equal(privacy.view(clips, tree, true).clips.length, 4);
  assert.equal(privacy.allows(clips[2], true), true);
});

test('locking needs a PIN, and taking a lock off needs it typed', async () => {
  const { privacy } = setup();
  assert.throws(() => privacy.setFolder(at('Secret'), { locked: true }), /privacy.noPin/);
  await privacy.setPin('1111');
  privacy.setFolder(at('Secret'), { locked: true });
  privacy.lock();
  assert.throws(() => privacy.setFolder(at('Secret'), { locked: false }), /privacy.locked/);
  await privacy.unlock('1111');
  privacy.setFolder(at('Secret'), { locked: false });
  assert.deepEqual(privacy.data.lockedFolders, []);
});

test('the PIN has 4 to 8 digits, is kept hashed, and the old one is needed to change it', async () => {
  const { privacy, settings } = setup();
  await assert.rejects(privacy.setPin('12a4'), /privacy.pinFormat/);
  await assert.rejects(privacy.setPin('123'), /privacy.pinFormat/);
  await privacy.setPin('123456');
  assert.equal(JSON.stringify(settings.data).includes('123456'), false);
  await assert.rejects(privacy.setPin('5555', '000000'), /privacy.wrongPin/);
  await privacy.setPin('5555', '123456');
  privacy.lock();
  await assert.rejects(privacy.unlock('123456'), /privacy.wrongPin/);
  await privacy.unlock('5555');
  assert.equal(privacy.unlocked, true);
});

test('wrong PINs make each next answer wait longer', async () => {
  const { privacy, waits } = setup();
  await privacy.setPin('9999');
  for (let i = 0; i < 6; i += 1) await privacy.check('0000');
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.equal(await privacy.check('9999'), true);
  assert.equal(privacy.failures, 0);
});

test('removing the PIN takes every lock off', async () => {
  const { privacy, meta, settings } = setup();
  await privacy.setPin('4321');
  privacy.setFolder(at('Secret'), { locked: true });
  await assert.rejects(privacy.removePin('0000'), /privacy.wrongPin/);
  await privacy.removePin('4321');
  assert.equal(privacy.hasPin(), false);
  assert.deepEqual(meta.data.c, {});
  assert.deepEqual(settings.data.lockedFolders, []);
  assert.equal(privacy.orphans(), false);
});

test('hidden things of 1.5.1 become locked, and ask for a PIN when there is none', async () => {
  const { privacy, meta, settings, clips, tree } = setup();
  meta.data.b = { hidden: true, favorite: true };
  settings.data.hiddenFolders = [at('Secret')];
  assert.equal(privacy.migrate(), 2);
  assert.deepEqual(meta.data.b, { favorite: true, locked: true });
  assert.deepEqual(settings.data.lockedFolders, [at('Secret')]);
  assert.equal('hiddenFolders' in settings.data, false);
  assert.equal(privacy.migrate(), 0);
  const view = privacy.view(clips, tree, false);
  assert.deepEqual(view.clips.map((clip) => clip.id), ['1']);
  assert.equal(view.privacy.orphans, true);
  await privacy.setPin('2580');
  assert.equal(privacy.view(clips, tree).privacy.orphans, false);
  assert.equal(privacy.view(clips, tree).clips.length, 4);
});

test('a locked folder renamed or moved keeps its lock, with the folders inside it', async () => {
  const { privacy, settings } = setup();
  await privacy.setPin('1357');
  privacy.setFolder(at('Secret', 'Deep'), { locked: true });
  privacy.moved(at('Secret'), at('Private'));
  assert.deepEqual(settings.data.lockedFolders, [at('Private', 'Deep')]);
  privacy.moved(at('Other'), at('Elsewhere'));
  assert.deepEqual(settings.data.lockedFolders, [at('Private', 'Deep')]);
});
