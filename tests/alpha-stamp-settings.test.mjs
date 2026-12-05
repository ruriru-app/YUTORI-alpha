import test from 'node:test';
import assert from 'node:assert/strict';

import { loadAnnotationStamps, saveAnnotationStamps } from '../alpha-stamp-settings.mjs';

function installStorage(t, storage) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
}

test('saves, edits, and removes Japanese stamps in order on this device', (t) => {
  const values = new Map([['yutori-alpha-palette-settings-v1', '{"size":"small"}']]);
  installStorage(t, { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) });
  assert.deepEqual(loadAnnotationStamps(), []);
  assert.equal(saveAnnotationStamps([' よくできました！ ', '見直しましょう']), true);
  assert.deepEqual(loadAnnotationStamps(), ['よくできました！', '見直しましょう']);
  const edited = loadAnnotationStamps();
  edited[0] = 'よい考え方です';
  edited.splice(1, 1);
  assert.equal(saveAnnotationStamps(edited), true);
  assert.deepEqual(loadAnnotationStamps(), ['よい考え方です']);
  assert.equal(saveAnnotationStamps([]), true);
  assert.deepEqual(loadAnnotationStamps(), []);
  assert.equal(values.get('yutori-alpha-palette-settings-v1'), '{"size":"small"}');
});

test('rejects blank and oversized stamp edits without replacing the saved list', (t) => {
  const values = new Map();
  installStorage(t, { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) });
  const stamp = '漢'.repeat(120);
  assert.equal(saveAnnotationStamps([stamp]), true);
  assert.equal(saveAnnotationStamps([' ']), false);
  assert.equal(saveAnnotationStamps(['🎉'.repeat(61)]), false);
  assert.deepEqual(loadAnnotationStamps(), [stamp]);
});

test('handles corrupted and unavailable device storage', (t) => {
  installStorage(t, { getItem: () => '{broken', setItem: () => { throw new Error('storage unavailable'); } });
  assert.deepEqual(loadAnnotationStamps(), []);
  assert.equal(saveAnnotationStamps(['合格']), false);
});
