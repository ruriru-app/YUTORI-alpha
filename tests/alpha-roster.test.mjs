import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoster } from '../alpha-csv.mjs';
import { restoreBackup } from '../alpha-store.mjs';

import * as roster from '../alpha-roster.mjs';

test('reads UTF-8 CSV and pasted TSV headers in any recognized column order', () => {
  assert.deepEqual(parseRoster('\uFEFF"なまえ","所在","氏名","出席番号"\r\n"さとう そら","図書","佐藤 空","２"\r\n"おおの うみ","","大野 海","1"'), [
    { no: '1', name: '大野 海', nameKana: 'おおの うみ' },
    { no: '2', name: '佐藤 空', nameKana: 'さとう そら' },
  ]);
  assert.deepEqual(parseRoster('番号\t名前\tなまえ\n1\t青田 はな\tあおた　はな'), [
    { no: '1', name: '青田 はな', nameKana: 'あおた　はな' },
  ]);
});

test('accepts headerless readings and keeps genuine comma names and quoted values', () => {
  assert.deepEqual(parseRoster('2,Doe, Jane\n1,青田 花,アオタ ハナ\n3,"Doe, John",\n4,"Smith ""Junior""",\n5,佐々木\n6,“伊藤 花”,“イトウ ハナ”'), [
    { no: '1', name: '青田 花', nameKana: 'アオタ ハナ' },
    { no: '2', name: 'Doe, Jane' },
    { no: '3', name: 'Doe, John', nameKana: '' },
    { no: '4', name: 'Smith "Junior"', nameKana: '' },
    { no: '5', name: '佐々木' },
    { no: '6', name: '伊藤 花', nameKana: 'イトウ ハナ' },
  ]);
  assert.deepEqual(parseRoster('出席番号\tなまえ\n1\tおおの うみ'), [{ no: '1', name: 'おおの うみ' }]);
  assert.deepEqual(parseRoster('番号,氏名\n1,"東, アズマ"'), [{ no: '1', name: '東, アズマ' }]);
  assert.throws(() => parseRoster('なまえ,番号,氏名\nあ,1,青田\nい,１,伊藤'), /重複/);
});

test('roster editing round-trips commas, escaped quotes, and separate readings', () => {
  const rows = [{ no: '1', name: 'Blue, Jane "JJ"', nameKana: '' }, { no: '2', name: '青田 花', nameKana: 'あおた はな' }];
  assert.deepEqual(parseRoster(roster.formatRoster(rows)), rows);
});

test('recoverable combined names are separated when loading an older backup', () => {
  const legacy = [
    { id: 'a', no: '1', name: '高木 花\tたかぎ　はな' },
    { id: 'b', no: '2', name: '青田 花","アオタ ハナ' },
    { id: 'c', no: '3', name: '路川 光, みちかわ ひかる' },
    { id: 'd', no: '4', name: 'Doe, Jane' },
    { id: 'e', no: '5', name: '東, アズマ', nameKana: '' },
    { id: 'f', no: '6', name: '“百山 はな”,“ももやま はな”' },
  ];
  const rows = legacy.map(({ id, no, name }) => ({ studentId: id, no, name, pages: [] }));
  const old = { templates: [], classes: [{ id: 'c1', name: '1組', students: legacy }],
    sessions: [{ id: 's1', template: { pages: [], regions: [] }, cohorts: [{ classId: 'c1', rows }] }] };
  const restored = restoreBackup(JSON.stringify({ kind: 'yutori-alpha-backup', version: 1, state: old }));
  assert.deepEqual(restored.classes[0].students.map(({ name, nameKana }) => [name, nameKana]), [
    ['高木 花', 'たかぎ　はな'], ['青田 花', 'アオタ ハナ'], ['路川 光', 'みちかわ ひかる'], ['Doe, Jane', undefined], ['東, アズマ', ''], ['百山 はな', 'ももやま はな'],
  ]);
  assert.deepEqual([restored.sessions[0].cohorts[0].rows[0].name, restored.sessions[0].cohorts[0].rows[0].nameKana], ['高木 花', 'たかぎ　はな']);
});

test('replacing a class roster updates kana for matching assigned IDs only', () => {
  const q1 = { mark: 'ok' };
  const keep = { studentId: 'same', name: '青田 花', no: '1', grades: { q1 }, nameKana: '' };
  const unrelated = { studentId: 'different', name: '青田 花', no: '2', grades: { q1 } };
  const group = { classId: 'class', rows: [keep, unrelated] };
  const cohort = { ...group, classId: 'other' };
  const sessions = [{ id: 'session', cohorts: [group, cohort] }];
  const currentClass = { id: 'class', students: [{ id: 'same', no: '1', name: '青田 花', nameKana: 'あおた はな' }] };
  const updated = roster.updateRosterReadings(sessions, currentClass);
  assert.equal(updated[0].cohorts[0].rows[0].nameKana, 'あおた はな');
  assert.equal(updated[0].cohorts[0].rows[0].grades, keep.grades);
  assert.equal(updated[0].cohorts[0].rows[1], unrelated);
  assert.equal(updated[0].cohorts[1], cohort);
  assert.equal(keep.nameKana, '');
});


test('keeps an ordinary old two-column backup structurally unchanged', () => {
  const student = { id: 'a', no: '1', name: '結城 花' };
  const row = { studentId: 'a', no: '1', name: '結城 花', pages: [] };
  const old = { templates: [], classes: [{ id: 'c1', name: '1組', students: [student] }],
    sessions: [{ id: 's1', template: { pages: [], regions: [] }, cohorts: [{ classId: 'c1', rows: [row] }] }] };
  const restored = restoreBackup(JSON.stringify({ kind: 'yutori-alpha-backup', version: 1, state: old }));
  assert.deepEqual(restored, old);
  assert.deepEqual(parseRoster('No\t任意の見出し\n1\t結城 花'), [{ no: '1', name: '結城 花' }]);
});
