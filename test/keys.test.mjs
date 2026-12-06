import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, actionFor, cleanShortcuts, comboOf, conflictOf, displayCombo, withBinding } from '../src/shared/keys.mjs';

const press = (key, mods = {}) => ({ key, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test('a key event gives its combination', () => {
  assert.equal(comboOf(press('b')), 'B');
  assert.equal(comboOf(press('B', { shiftKey: true })), 'Shift+B');
  assert.equal(comboOf(press('e', { ctrlKey: true })), 'Ctrl+E');
  assert.equal(comboOf(press(' ')), 'Space');
  assert.equal(comboOf(press('F2')), 'F2');
  assert.equal(comboOf(press('é')), 'É');
  // Digits need Shift on AZERTY: it does not count for them.
  assert.equal(comboOf(press('0', { shiftKey: true })), '0');
  assert.equal(comboOf(press('Shift', { shiftKey: true })), '');
  assert.equal(comboOf(press('MediaPlayPause')), '');
});

test('the defaults run their actions, each in its own place', () => {
  assert.equal(actionFor({}, 'library', 'C'), 'category');
  assert.equal(actionFor({}, 'viewer', 'C'), null);
  assert.equal(actionFor({}, 'viewer', 'F'), 'favorite');
  assert.equal(actionFor({}, 'library', 'F2'), 'rename');
  const ids = ACTIONS.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length);
  // No default is taken twice in one place.
  for (const action of ACTIONS) assert.equal(conflictOf({}, action.id, action.combo), null, action.id);
});

test('a changed key moves the action, and refuses what is taken', () => {
  const custom = withBinding({}, 'tags', 'G');
  assert.equal(actionFor(custom, 'library', 'G'), 'tags');
  assert.equal(actionFor(custom, 'library', 'T'), null);
  assert.deepEqual(conflictOf(custom, 'category', 'G'), { other: 'tags' });
  assert.deepEqual(conflictOf({}, 'favorite', 'Escape'), { fixed: true });
  assert.deepEqual(conflictOf({}, 'favorite', 'M'), { fixed: true }, 'M mutes in the viewer');
  assert.deepEqual(withBinding(custom, 'tags', 'T'), {}, 'the default removes the change');
});

test('only known actions and typeable keys are kept', () => {
  assert.deepEqual(cleanShortcuts({ tags: 'G', category: 'Escape', nope: 'J', rename: 'F3', favorite: 'Ctrl+Banana' }),
    { tags: 'G', rename: 'F3' });
  assert.deepEqual(cleanShortcuts('x'), {});
});

test('a combination shows with the words of the interface', () => {
  assert.equal(displayCombo('Ctrl+Shift+K', { Shift: 'Maj' }), 'Ctrl + Maj + K');
  assert.equal(displayCombo('Space', { Space: 'Espace' }, '+'), 'Espace');
  assert.equal(displayCombo('Ctrl++', {}, '+'), 'Ctrl++');
});
