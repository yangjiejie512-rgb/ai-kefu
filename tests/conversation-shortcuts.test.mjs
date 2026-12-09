import test from 'node:test';
import assert from 'node:assert/strict';
import {isConversationModeShortcut} from '../src/conversation-shortcuts.mjs';

const shortcut = { type: 'keydown', ctrlKey: true, code: 'KeyE', key: 'e' };

test('Ctrl+E recognizes the physical key during IME composition and on keyboard repeat', () => {
  assert.equal(isConversationModeShortcut(shortcut), true);
  assert.equal(isConversationModeShortcut({
    ...shortcut, key: 'Process', isComposing: true, keyCode: 229,
  }), true);
  assert.equal(isConversationModeShortcut({ ...shortcut, repeat: true }), true);
});

test('the shortcut only falls back to the reported letter when the physical key is unavailable', () => {
  for (const code of [undefined, '', 'Unidentified']) {
    assert.equal(isConversationModeShortcut({ ...shortcut, code, key: 'E' }), true);
  }
  assert.equal(isConversationModeShortcut({ ...shortcut, code: 'KeyR' }), false);
  assert.equal(isConversationModeShortcut({ ...shortcut, code: '', key: 'Process' }), false);
});

test('typing, releasing the key and adding other modifiers do not match', () => {
  for (const change of [
    { ctrlKey: false, isComposing: true },
    { shiftKey: true }, { altKey: true }, { metaKey: true },
    { key: 'Enter', code: 'Enter' }, { type: 'keyup' },
  ]) {
    assert.equal(isConversationModeShortcut({ ...shortcut, ...change }), false);
  }
});
