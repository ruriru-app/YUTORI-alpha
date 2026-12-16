import assert from 'node:assert/strict';
import test from 'node:test';
import * as flow from '../alpha-import.mjs';
import { reprojectPoint } from '../alpha-media.mjs';

import {
  createCohort, createSession, exchangeScanPages, groupScanPages, moveTemplatePage,
  rectBetween, reassignPaper, renderAssignments, renderNewSession, renderTemplate, rotateTemplatePage, setRowAbsence,
} from '../alpha-import.mjs';

const paper = (...ids) => ids.map((id) => id == null ? null : { id });
const pageIds = (pages) => pages.map((page) => page?.id ?? null);
const roster = (numbers) => numbers.map((no) => ({ id: `student-${no}`, no, name: `児童${no}` }));
const schoolClass = (numbers) => ({
  id: 'class-1', school: '小学校', name: '1組', grade: '5年', students: roster(numbers),
});

test('groups scans in order and leaves an explicit slot for a missing final page', () => {
  const scans = paper('a', 'b', 'c', 'd', 'e');
  assert.deepEqual(groupScanPages(scans, 2).map(pageIds), [['a', 'b'], ['c', 'd'], ['e', null]]);
  assert.deepEqual(groupScanPages([], 2), []);
  assert.throws(() => groupScanPages(scans, 0), RangeError);
});

test('assigns papers in roster number order and keeps surplus and partial papers available', () => {
  const cohort = createCohort(schoolClass(['12', '2', '1']), [
    ...groupScanPages(paper('a', 'b', 'c', 'd', 'e', 'f', 'g'), 2),
  ], 2);
  assert.deepEqual(cohort.rows.map((row) => row.no), ['1', '2', '12']);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [['a', 'b'], ['c', 'd'], ['e', 'f']]);
  assert.deepEqual(cohort.rows.map((row) => row.confirmed), [false, false, false]);
  assert.deepEqual(cohort.unassigned.map(pageIds), [['g', null]]);
});

test('shifts unconfirmed papers after an absence and keeps already confirmed papers in place', () => {
  const cohort = createCohort(schoolClass([1, 2, 3, 4]), groupScanPages(paper('a', 'b', 'c', 'd'), 1), 1);
  cohort.rows[2].confirmed = true;
  assert.equal(setRowAbsence(cohort, 0, true), true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [[null], ['a'], ['c'], ['b']]);
  assert.deepEqual(cohort.unassigned.map(pageIds), [['d']]);
  assert.equal(setRowAbsence(cohort, 0, false), true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [['a'], ['b'], ['c'], ['d']]);
  assert.equal(cohort.rows[2].confirmed, true);
});

test('does not move a graded paper during automatic absence shifts', () => {
  const cohort = createCohort(schoolClass([1, 2, 3]), groupScanPages(paper('a', 'b', 'c'), 1), 1);
  cohort.rows[1].grades.answer = { mark: 'ok', points: 2 };
  setRowAbsence(cohort, 0, true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [[null], ['b'], ['a']]);
  assert.equal(setRowAbsence(cohort, 1, true), false);
  assert.equal(cohort.rows[1].absent, false);
});

test('swaps papers and grading records together and resets assignment confirmation', () => {
  const cohort = createCohort(schoolClass([1, 2]), groupScanPages(paper('a', 'b'), 1), 1);
  cohort.rows[0].confirmed = true;
  cohort.rows[0].grades = { q: { status: 'correct', score: 2 } };
  const result = reassignPaper(cohort, { row: 0 }, { row: 1 });
  assert.equal(result, true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [['b'], ['a']]);
  assert.deepEqual(cohort.rows.map((row) => row.grades), [{}, { q: { status: 'correct', score: 2 } }]);
  assert.equal(cohort.rows[0].confirmed, false);
});

test('sets moved papers aside and allows assigning them back into an empty row', () => {
  const cohort = createCohort(schoolClass([1, 2]), groupScanPages(paper('a'), 2), 2);
  assert.equal(reassignPaper(cohort, { row: 0 }, {}), true);
  assert.deepEqual(cohort.unassigned.map(pageIds), [['a', null]]);
  assert.equal(reassignPaper(cohort, { pool: 0 }, { row: 1 }), true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [[null, null], ['a', null]]);
  assert.deepEqual(cohort.unassigned, []);
});

test('keeps paper grades when an assigned paper goes through the unassigned queue', () => {
  const cohort = createCohort(schoolClass([1, 2]), groupScanPages(paper('a'), 1), 1);
  cohort.rows[0].grades = { q: { status: 'correct', score: 2 } };
  reassignPaper(cohort, { row: 0 }, {});
  reassignPaper(cohort, { pool: 0 }, { row: 1 });
  assert.deepEqual(cohort.rows[1].grades, { q: { status: 'correct', score: 2 } });
});

test('exchanges individual pages across papers and only clears grades for affected questions', () => {
  const cohort = createCohort(schoolClass([1, 2]), groupScanPages(paper('a', 'b', 'c'), 2), 2);
  cohort.rows[0].grades = { q1: 'one', q2: 'two' };
  cohort.rows[0].confirmed = true;
  const regions = [{ id: 'q1', kind: 'answer', page: 0 }, { id: 'q2', kind: 'answer', page: 1 }];
  assert.equal(exchangeScanPages(cohort, { row: 0, slot: 1 }, { row: 1, slot: 1 }, regions), true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [['a', null], ['c', 'b']]);
  assert.deepEqual(cohort.rows[0].grades, { q1: 'one' });
  assert.equal(cohort.rows[0].confirmed, false);
});

test('updates annotation page and score scope indexes when original pages are reordered', () => {
  const template = {
    pages: paper('a', 'b', 'c'),
    regions: [{ id: 'r1', page: 0, scope: 2 }, { id: 'r2', page: 1, scope: '' }, { id: 'r3', page: 2, scope: 0 }],
  };
  assert.equal(moveTemplatePage(template, 0, 2), true);
  assert.deepEqual(pageIds(template.pages), ['b', 'c', 'a']);
  assert.deepEqual(template.regions.map(({ page, scope }) => [page, scope]), [[2, 1], [0, ''], [1, 2]]);
});

test('rotating the original remaps its boxes and retains source-oriented physical dimensions', () => {
  const template = {
    pages: [{ id: 'a', mmWidth: 210, mmHeight: 297 }],
    regions: [{ id: 'q1', page: 0, x: 0.125, y: 0.25, w: 0.25, h: 0.125 }],
  };
  rotateTemplatePage(template, 0, 90);
  assert.deepEqual(template.pages[0], { id: 'a', mmWidth: 210, mmHeight: 297, rotation: 90 });
  assert.deepEqual(template.regions[0], { id: 'q1', page: 0, x: 0.625, y: 0.125, w: 0.125, h: 0.25 });
  rotateTemplatePage(template, 0, -90);
  assert.deepEqual(template.regions[0], { id: 'q1', page: 0, x: 0.125, y: 0.25, w: 0.25, h: 0.125 });
});

test('a drag from lower right to beyond the page clamps and normalizes the region', () => {
  assert.deepEqual(rectBetween({ x: 0.75, y: 0.75 }, { x: -0.5, y: 0.25 }), {
    x: 0, y: 0.25, w: 0.75, h: 0.5,
  });
});

test('an assessment preserves its template snapshot when the source is edited', () => {
  const template = { id: 'template-1', name: 'テスト', subject: '国語', grade: '5年', pages: paper('a'), regions: [] };
  const context = { year: '2026', term: '1学期', subject: '国語', grade: '5年' };
  const session = createSession('session-1', template, context, [], '2026-12-02T00:00:00.000Z');
  template.name = '別の名前';
  template.pages[0].id = 'changed';
  assert.equal(session.name, 'テスト');
  assert.equal(session.template.name, 'テスト');
  assert.equal(session.template.pages[0].id, 'a');
  assert.equal(session.year, '2026');
});

class ViewNode {
  constructor(tag, attrs, children) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = children.flat(Infinity).filter((child) => child != null && child !== false);
    this.handlers = {};
    this.style = {};
    this.value = attrs.value ?? '';
    this.isConnected = true;
  }

  get lastElementChild() {
    return this.children.filter((child) => child instanceof ViewNode).at(-1);
  }

  get textContent() {
    return this.children.map((child) => child instanceof ViewNode ? child.textContent : String(child)).join('');
  }

  set textContent(text) {
    this.children = [text];
  }

  addEventListener(name, handler) {
    this.handlers[name] = handler;
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = children;
  }

  remove() {
    this.isConnected = false;
  }

  setAttribute(key, value) {
    this.attrs[key] = value;
  }

  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children.filter((node) => node instanceof ViewNode)) {
      const match = child.find(predicate);
      if (match) return match;
    }
    return null;
  }

  async fire(name, args = {}) {
    return await (this.handlers[name] ?? this.attrs['on' + name])?.({ preventDefault() {}, ...args });
  }
}

function viewContext(state) {
  let next = 0;
  const context = {
    state,
    root: new ViewNode('main', {}, []),
    el: (tag, attrs, ...children) => new ViewNode(tag, attrs, children),
    message() {},
    uid: () => String(++next),
    save: async () => { context.saved = true; },
    go: (view, args) => { context.destination = { view, args }; },
    media: {
      readPdf: async (file) => file.pages,
      pageSize: (page) => ({ width: page.width, height: page.height }),
      canvas: async () => new ViewNode('canvas', {}, []),
    },
  };
  return context;
}

const control = (context, tag, text) => context.root.find((node) => node.tag === tag && node.textContent === text);
const fieldInput = (context, label) => context.root.find((node) =>
  node.tag === 'label' && node.textContent.startsWith(label))?.find((node) => node.tag === 'input');
const openModelRegistration = (context) => control(context, 'button', '＋模範解答登録(任意)').fire('click');
async function openQuestionRegistration(context) {
  const panel = control(context, 'button', '問題登録');
  if (panel && panel.attrs['aria-selected'] !== 'true') await panel.fire('click');
}
const fileInput = (context) => context.root.find((node) => node.tag === 'input' && node.attrs.type === 'file');
const exactField = (context, label) => context.root.find((node) =>
  node.tag === 'label' && node.children[0]?.textContent === label)?.find((node) => node.tag === 'input');

async function drawOnOriginal(context) {
  const stage = context.root.find((node) => node.attrs.class?.includes('alpha-import-original-preview'));
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  stage.setPointerCapture = () => {};
  const pointer = { pointerId: 1, button: 0, target: { closest: () => null } };
  await stage.fire('pointerdown', { ...pointer, clientX: 20, clientY: 25 });
  await stage.fire('pointerup', { ...pointer, clientX: 45, clientY: 50 });
}

const originalPage = { id: 'page', width: 840, height: 1188, mmWidth: 210, mmHeight: 297, dataUrl: 'data:image/png;base64,AA==' };

test('switches the editing page from the placement heading and stores each score area on that page', async () => {
  const criterion = '観点１';
  const front = { id: 'front-score', kind: 'score', label: '表の得点', page: 0, scope: '', criterion,
    x: .1, y: .2, w: .1, h: .1 };
  const template = { id: 'test', name: '両面テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }], regions: [front] };
  const context = viewContext({ templates: [template] });
  renderTemplate(context, 'test');

  const pageButton = (index) => context.root.find((node) => node.attrs['data-alpha-placement-page'] === String(index));
  const scoreButton = () => context.root.find((node) => node.attrs['data-alpha-basic-criterion'] === criterion);
  const choose = (label) => context.root.find((node) =>
    node.tag === 'label' && node.children[0]?.textContent === label)?.find((node) => node.tag === 'select');
  assert.equal(choose('編集中のページ'), undefined);
  assert.equal(pageButton(0)?.textContent, '1/2');
  assert.equal(pageButton(1).textContent, '2/2');
  assert.equal(pageButton(0).attrs['aria-pressed'], 'true');
  assert.equal(scoreButton().attrs['data-registered'], 'true');

  await pageButton(1).fire('click');
  assert.equal(pageButton(1).attrs['aria-pressed'], 'true');
  assert.ok(control(context, 'h2', '原本 2 / 2 ページ'));
  assert.equal(scoreButton().attrs['data-registered'], 'false');

  await scoreButton().fire('click');
  await drawOnOriginal(context);
  const scope = choose('集計するページ');
  assert.equal(scope.value, '1');
  assert.equal(scoreButton().attrs['data-registered'], 'true');

  await openQuestionRegistration(context);
  const editingPage = choose('編集中のページ');
  assert.equal(editingPage.value, '1');
  editingPage.value = '0';
  await editingPage.fire('change');
  await control(context, 'button', '基本登録').fire('click');
  assert.equal(pageButton(0).attrs['aria-pressed'], 'true');
  assert.ok(control(context, 'h2', '原本 1 / 2 ページ'));
  await control(context, 'button', '原本を保存').fire('click');
  assert.deepEqual(context.state.templates[0].regions[0], front);
  const { page, scope: backScope, x, y, w, h } = context.state.templates[0].regions[1];
  assert.deepEqual({ page, backScope, x, y, w, h }, { page: 1, backScope: 1, x: .2, y: .25, w: .25, h: .25 });
});

test('bulk points reach both sides and ordinary answer regions and allow a later override', async () => {
  const bounds = { x: .1, y: .2, w: .1, h: .1 };
  const slot = { id: 'small-front', label: '小問1', points: 2 };
  const backSlot = { id: 'small-back', label: '小問1', points: 4, criterion: '観点２' };
  const frontAnswer = { id: 'answer-front', ...bounds, kind: 'answer', page: 0, points: 2, criterion: '観点１',
    redoProblemId: 'front', redoSubquestionId: slot.id };
  const standalone = { id: 'standalone', ...bounds, kind: 'answer', page: 0, points: 9, criterion: '観点１' };
  const template = { id: 'test', name: '架空テスト', subject: '', grade: '', criteria: ['観点１', '観点２'],
    pages: [originalPage, { ...originalPage, id: 'back' }], regions: [frontAnswer, standalone],
    redoProblems: [
      { id: 'front', label: '表の問1', page: 0, subquestions: [slot] },
      { id: 'back', label: '裏の問1', page: 1, subquestions: [backSlot] },
    ] };
  const context = viewContext({ templates: [template] });
  renderTemplate(context, 'test');
  await openQuestionRegistration(context);
  const bulk = context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-bulk-points'));
  const apply = context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-apply-bulk-points'));
  bulk.valueAsNumber = -1;
  await apply.fire('click');
  await control(context, 'button', '原本を保存').fire('click');
  assert.equal(context.state.templates[0].regions[0].points, 2);
  bulk.valueAsNumber = 6.5;
  await apply.fire('click');
  const backTarget = context.root.find((node) =>
    node.attrs['data-alpha-redo-subquestion'] === backSlot.id && node.attrs['data-alpha-redo-target'] === 'answer');
  await backTarget.fire('click');
  await drawOnOriginal(context);
  await control(context, 'button', '原本を保存').fire('click');
  const saved = context.state.templates[0];
  assert.equal(saved.redoProblems[0].subquestions[0].points, 6.5);
  assert.equal(saved.redoProblems[1].subquestions[0].points, 6.5);
  assert.equal(saved.regions.find(({ id }) => id === frontAnswer.id).points, 6.5);
  assert.equal(saved.regions.find(({ redoSubquestionId }) => redoSubquestionId === backSlot.id).points, 6.5);
  assert.deepEqual(saved.regions.find(({ id }) => id === standalone.id), { ...standalone, points: 6.5 });

  const override = context.root.find((node) => node.attrs['data-alpha-redo-minor-points'] === backSlot.id);
  override.valueAsNumber = 3.25;
  await override.fire('input');
  await control(context, 'button', '原本を保存').fire('click');
  const graded = context.state.templates[0].regions.filter(({ redoSubquestionId }) => redoSubquestionId);
  assert.deepEqual(graded.map(({ points, criterion }) => [points, criterion]), [[6.5, '観点１'], [3.25, '観点２']]);
});

test('focusing a front or back count preserves the fields and zoom and draws relative to the preview sheet', async () => {
  const template = { id: 'test', name: '架空テスト', subject: '', grade: '', criteria: [], regions: [],
    pages: [originalPage, { ...originalPage, id: 'back' }],
    redoProblems: [{ id: 'front', label: '表の問1', page: 0 }, { id: 'back-problem', label: '裏の問1', page: 1 }] };
  const context = viewContext({ templates: [template] });
  const find = (attribute) => context.root.find((node) => Object.hasOwn(node.attrs, attribute));
  renderTemplate(context, 'test');
  await openQuestionRegistration(context);
  await control(context, 'button', '小問数を設定').fire('click');
  const zoom = find('data-alpha-preview-zoom');
  zoom.value = '175';
  await zoom.fire('input');
  assert.equal(find('data-alpha-preview-zoom-value').textContent, '175%');
  const zoomViewport = () => context.root.find((node) => node.attrs.class === 'alpha-import-zoom-viewport');
  zoomViewport().scrollLeft = 32;
  zoomViewport().scrollTop = 76;
  const front = fieldInput(context, '表の大問1の小問数');
  const back = fieldInput(context, '裏の大問2の小問数');
  front.valueAsNumber = 2;
  await front.fire('input');
  await back.fire('focus');
  assert.ok(control(context, 'h2', '原本 2 / 2 ページ'));
  assert.equal(fieldInput(context, '裏の大問2の小問数'), back);
  assert.equal(find('data-alpha-preview-zoom').value, 175);
  await front.fire('focus');
  assert.ok(control(context, 'h2', '原本 1 / 2 ページ'));
  assert.equal(fieldInput(context, '表の大問1の小問数'), front);
  assert.equal(front.valueAsNumber, 2);
  assert.equal(zoomViewport().scrollLeft, 32);
  assert.equal(zoomViewport().scrollTop, 76);
  await control(context, 'button', '小問数を反映').fire('click');

  const backTarget = context.root.find((node) =>
    node.attrs['data-alpha-redo-problem'] === 'back-problem' && node.attrs['data-alpha-redo-target'] === 'answer');
  await backTarget.fire('click');
  assert.equal(find('data-alpha-preview-zoom').value, 175);
  const stage = context.root.find((node) => node.attrs.class?.includes('alpha-import-original-preview'));
  stage.getBoundingClientRect = () => ({ left: -100, top: 40, width: 200, height: 300 });
  stage.setPointerCapture = () => {};
  const first = { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, target: { closest: () => null } };
  const second = { ...first, pointerId: 2, isPrimary: false };
  await stage.fire('pointerdown', { ...first, clientX: 0, clientY: 100 });
  await stage.fire('pointerdown', { ...second, clientX: 5, clientY: 103 });
  await stage.fire('pointerup', { ...first, clientX: 50, clientY: 190 });
  await stage.fire('pointerup', { ...second, clientX: 55, clientY: 196 });
  assert.equal(backTarget.attrs['data-registered'], 'false');

  const pan = find('data-alpha-preview-pan');
  await pan.fire('click');
  assert.equal(pan.attrs['aria-pressed'], 'true');
  assert.ok(context.root.find((node) => node.attrs.class === 'alpha-import-zoom-viewport is-panning'));
  await stage.fire('pointerdown', { ...first, clientX: 1, clientY: 106 });
  await stage.fire('pointerup', { ...first, clientX: 40, clientY: 160 });
  await pan.fire('click');
  assert.equal(pan.attrs['aria-pressed'], 'false');
  assert.ok(zoomViewport());

  const mouse = { ...first, pointerType: 'mouse' };
  await stage.fire('pointerdown', { ...mouse, clientX: 0, clientY: 100 });
  await stage.fire('pointerup', { ...mouse, clientX: 50, clientY: 190 });
  await control(context, 'button', '原本を保存').fire('click');
  const saved = context.state.templates[0];
  assert.equal(saved.redoProblems[0].subquestions.length, 2);
  assert.equal(saved.regions.length, 1);
  const { page, x, y, w, h } = saved.regions[0];
  assert.deepEqual({ page, x, y, w, h }, { page: 1, x: .5, y: .2, w: .25, h: .3 });
});

test('clears only the selected basic placement and lets the same field be registered again', async () => {
  const bounds = { x: .1, y: .2, w: .1, h: .1 };
  const criterion = '観点１';
  const front = { id: 'front-score', label: '表の得点', kind: 'score', page: 0, scope: 0, criterion, ...bounds };
  const back = { ...front, id: 'rear-score', label: '裏の得点', page: 1, scope: 1 };
  const identity = { id: 'identity', label: '記名欄', kind: 'identity', page: 0, ...bounds };
  const template = { id: 'test', name: '両面テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }], regions: [front, back, identity] };
  const context = viewContext({ templates: [template] });
  const scoreButton = () => context.root.find((node) => node.attrs['data-alpha-basic-criterion'] === criterion);
  const clearButton = () => context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-clear-placement'));
  const save = () => control(context, 'button', '原本を保存').fire('click');
  renderTemplate(context, 'test');

  await scoreButton().fire('click');
  assert.equal(clearButton()?.textContent, '範囲の登録を解除');
  await clearButton().fire('click');
  assert.equal(scoreButton().attrs['data-registered'], 'false');
  assert.equal(clearButton(), null);
  await save();
  assert.deepEqual(context.state.templates[0].regions, [back, identity]);

  renderTemplate(context, 'test');
  await scoreButton().fire('click');
  await drawOnOriginal(context);
  assert.equal(scoreButton().attrs['data-registered'], 'true');
  await save();
  const saved = context.state.templates[0].regions;
  assert.deepEqual(saved.slice(0, 2), [back, identity]);
  assert.equal(saved[2].page, 0);
  assert.equal(saved[2].criterion, criterion);

  renderTemplate(context, 'test');
  await control(context, 'button', '観点１の得点 · 得点欄').fire('click');
  await clearButton().fire('click');
  await save();
  assert.deepEqual(context.state.templates[0].regions, [back, identity]);
});

test('registers an original PDF under the entered template name', async () => {
  const context = viewContext({ templates: [], classes: [], sessions: [] });
  renderTemplate(context, null);
  const name = fieldInput(context, 'テスト名');
  name.value = '単元テスト';
  await name.fire('input');
  const file = fileInput(context);
  file.files = [{ name: '原本.pdf', pages: [originalPage] }];
  await file.fire('change');
  await control(context, 'button', '原本を保存').fire('click');
  assert.equal(context.state.templates[0].name, '単元テスト');
  assert.equal(context.state.templates[0].pages[0].mmHeight, 297);
  assert.equal(context.saved, true);
});

test('duplicates a template with independent original and model PDFs and the same registered layout', async () => {
  const first = { ...originalPage, id: 'old-front', rotation: 90 };
  const second = { ...originalPage, id: 'old-back' };
  const problem = { id: 'major', label: '裏の大問1', page: 1, x: .1, y: .12, w: .7, h: .6,
    subquestions: [{ id: 'small', label: '小問1', x: .15, y: .15, w: .4, h: .22, points: 7, criterion: '知識' }] };
  const answer = { id: 'q', kind: 'answer', label: '小問1', page: 1, x: .2, y: .3, w: .3, h: .12,
    points: 7, criterion: '知識', answer: '春', redoProblemId: 'major', redoSubquestionId: 'small',
    practiceModelRegion: { page: 0, x: .2, y: .35, w: .25, h: .1 } };
  const score = { id: 'score', kind: 'score', label: '表の合計', page: 0,
    x: .7, y: .1, w: .12, h: .1, scope: 0, criterion: '' };
  const source = { id: 'source', name: '漢字テスト', subject: '国語', grade: '5', term: '2学期',
    criteria: ['知識'], pages: [first, second], regions: [answer, score], redoProblems: [problem],
    practiceModelPages: [{ ...originalPage, id: 'old-model' }] };
  const snapshot = structuredClone(source);
  const sessions = [{ id: 'old-session', template: structuredClone(source), cohorts: [] }];
  const copy = flow.duplicateTemplate(source, 'copy');
  const context = viewContext({ templates: [source, copy], classes: [], sessions });
  const notices = [];
  context.message = (text, error) => notices.push([text, error]);
  const openCopy = () => renderTemplate(context, copy.id);
  const replacement = () => context.root.find((node) => 'data-alpha-replace-original-pdf' in node.attrs);
  const upload = async (control, pages) => {
    control.files = [{ name: '架空の差し替え.pdf', pages }];
    await control.fire('change');
  };

  openCopy();
  assert.ok(control(context, 'h1', '原本を編集'));
  assert.equal(exactField(context, 'テスト名').value, '漢字テスト（複製）');
  await control(context, 'button', '原本一覧に戻る').fire('click');
  assert.deepEqual(context.state.templates, [snapshot, copy]);
  assert.equal(context.saved, undefined);
  openCopy();
  const newPages = [{ ...originalPage, id: 'new-front', width: 620 }, { ...originalPage, id: 'new-back' }];
  await upload(replacement(), [newPages[0]]);
  assert.match(notices.at(-1)[0], /同じ2ページ/);
  assert.equal(notices.at(-1)[1], true);
  assert.ok(control(context, 'h2', '原本 1 / 2 ページ'));
  const name = exactField(context, 'テスト名');
  name.value = '6年の漢字テスト';
  await name.fire('input');
  const grade = exactField(context, '学年');
  grade.value = '6';
  await grade.fire('input');
  await upload(replacement(), newPages);
  await openModelRegistration(context);
  const modelInput = context.root.find((node) => 'data-alpha-practice-model-pdf' in node.attrs);
  const newModel = { ...originalPage, id: 'new-model' };
  await upload(modelInput, [newModel]);
  await control(context, 'button', '原本を保存').fire('click');

  const [original, copied] = context.state.templates;
  assert.deepEqual(original, snapshot);
  assert.equal(context.state.sessions, sessions);
  assert.deepEqual(sessions[0].template, snapshot);
  assert.notEqual(copied.id, source.id);
  assert.deepEqual([copied.name, copied.subject, copied.grade, copied.term], ['6年の漢字テスト', '国語', '6', '2学期']);
  assert.deepEqual(copied.pages, [
    { ...newPages[0], scoreScopePageId: first.id },
    { ...newPages[1], scoreScopePageId: second.id },
  ]);
  assert.deepEqual(copied.redoProblems, snapshot.redoProblems);
  assert.deepEqual(copied.regions, snapshot.regions);
  assert.deepEqual(copied.practiceModelPages, [newModel]);
});

test('imports a class PDF and sends tentative roster assignments to review', async () => {
  const template = { id: 'template-1', name: '単元テスト', subject: '国語', grade: '5年', criteria: [], regions: [], pages: [originalPage] };
  const context = viewContext({ templates: [template], classes: [schoolClass([2, 1])], sessions: [] });
  renderNewSession(context, 'template-1');
  const file = fileInput(context);
  const load = control(context, 'button', '答案PDFを読み込む');
  const form = context.root.find((node) => node.tag === 'fieldset' && node.find((child) => child === file));
  assert.equal(form.lastElementChild.find((node) => node === load), load);
  file.files = [{ name: '答案.pdf', pages: [originalPage] }];
  await file.fire('change');
  await load.fire('click');
  const [session] = context.state.sessions;
  assert.equal(session.grade, '5年');
  assert.deepEqual(session.cohorts[0].rows.map(({ no, pages, confirmed }) => [no, pages[0]?.sourcePage ?? null, confirmed]), [
    [1, 1, false], [2, null, false],
  ]);
  assert.deepEqual(context.destination, { view: 'assign', args: { sessionId: session.id, classId: 'class-1' } });
});

function lateAnswerFixture() {
  const template = { name: '両面のテスト', regions: [], pages: [originalPage, { ...originalPage, id: 'back' }] };
  const cohort = createCohort(schoolClass([1, 2, 3, 4, 5, 6]), [
    paper('front-1', 'back-1'), [null, null], paper('front-3', 'back-3'),
  ], 2);
  cohort.rows[0].confirmed = true;
  cohort.rows[0].grades = { q: { mark: 'partial', points: 2, notes: [{ x: .2, y: .3 }] } };
  cohort.rows[1].absent = true;
  cohort.rows[3].absent = true;
  cohort.rows[3].pages = paper('existing-front', null);
  cohort.rows[4].absent = true;
  cohort.rows[4].grades = { q: { mark: 'ng' } };
  cohort.rows[5].absent = true;
  cohort.unassigned = [paper('unassigned-front', 'unassigned-back')];
  const otherClass = createCohort({ ...schoolClass([1]), id: 'class-2' }, [paper('other-front', 'other-back')], 2);
  const session = createSession('late', template, {}, [cohort, otherClass]);
  session.finished = true;
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  context.messages = [];
  context.message = (...args) => context.messages.push(args);
  context.commitSessionChange = async (current, next) => {
    assert.equal(context.state.sessions[0], current);
    context.state.sessions[0] = next;
    context.saved = true;
  };
  return { context, session, cohort, otherClass };
}

test('adds one complete late PDF to the selected absent pupil without shifting the roster or its grades', async () => {
  const { context, session, cohort, otherClass } = lateAnswerFixture();
  flow.renderLateAnswers(context, session.id, cohort.classId);
  const student = context.root.find((node) => node.tag === 'select' && Object.hasOwn(node.attrs, 'data-alpha-late-student'));
  const file = fileInput(context);
  const submit = control(context, 'button', '答案を追加');
  assert.deepEqual(student.children.map(({ value }) => value), ['', 'student-2', 'student-6']);
  assert.ok(submit.disabled);
  student.value = 'student-2';
  await student.fire('change');
  file.files = [{ name: '追加答案.pdf', pages: paper('late-front', 'late-back') }];
  await file.fire('change');
  await submit.fire('click');

  const saved = context.state.sessions[0];
  const savedCohort = saved.cohorts[0];
  const row = savedCohort.rows[1];
  assert.deepEqual(row.pages.map(({ id, sourceFile, sourcePage }) => [id, sourceFile, sourcePage]), [
    ['late-front', '追加答案.pdf', 1], ['late-back', '追加答案.pdf', 2],
  ]);
  assert.equal(row.absent, false);
  assert.equal(row.confirmed, false);
  assert.equal(saved.finished, false);
  assert.equal(session.finished, true);
  assert.equal(cohort.rows[1].absent, true);
  assert.deepEqual(savedCohort.rows.filter((_, index) => index !== 1), cohort.rows.filter((_, index) => index !== 1));
  assert.deepEqual(savedCohort.unassigned, cohort.unassigned);
  assert.equal(saved.cohorts[1], otherClass);
  assert.deepEqual(context.destination, { view: 'assign', args: { sessionId: session.id, classId: 'class-1', studentId: 'student-2' } });
});

test('rejects invalid or partial late PDFs and remains retryable after a failed save', async () => {
  const { context, session, cohort } = lateAnswerFixture();
  const before = structuredClone(session);
  flow.renderLateAnswers(context, session.id, cohort.classId);
  const student = context.root.find((node) => node.tag === 'select');
  const file = fileInput(context);
  const submit = control(context, 'button', '答案を追加');
  student.value = 'student-2';
  await student.fire('change');
  async function attempt(pages) {
    file.files = [{ name: '遅れて届いた答案.pdf', pages }];
    await file.fire('change');
    await submit.fire('click');
  }
  for (const pages of [paper('one'), paper('one', 'two', 'three'), paper('one', null)]) {
    await attempt(pages);
    assert.deepEqual(context.state.sessions, [before]);
    assert.match(context.messages.at(-1)[0], /2ページ/);
    assert.equal(context.saved, undefined);
  }
  const readPdf = context.media.readPdf;
  context.media.readPdf = async () => { throw new Error('PDFを開けませんでした。'); };
  await attempt([]);
  assert.equal(context.messages.at(-1)[0], 'PDFを開けませんでした。');
  assert.deepEqual(context.state.sessions, [before]);
  context.media.readPdf = readPdf;

  const persist = context.commitSessionChange;
  context.commitSessionChange = async () => { throw new Error('保存失敗'); };
  await attempt(paper('front', 'back'));
  assert.equal(context.messages.at(-1)[0], '保存失敗');
  assert.deepEqual(context.state.sessions, [before]);
  assert.equal(context.destination, undefined);
  assert.equal(submit.disabled, false);
  context.commitSessionChange = persist;
  await submit.fire('click');
  assert.equal(context.saved, true);
  assert.equal(context.state.sessions[0].cohorts[0].rows[1].absent, false);
});

test('confirms a one-page roster assignment from the review screen', async () => {
  const cohort = createCohort(schoolClass([1]), [[originalPage]], 1);
  const session = createSession('session', { name: '単元テスト', regions: [], pages: [originalPage] }, {}, [cohort]);
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  renderAssignments(context, 'session', 'class-1');
  await control(context, 'button', '確定').fire('click');
  assert.equal(cohort.rows[0].confirmed, true);
  assert.equal(context.saved, true);
});

test('confirms all complete assignments in the current class with one save', async () => {
  const back = { ...originalPage, id: 'back' };
  const cohort = createCohort(schoolClass([1, 2, 3, 4, 5, 6]), [
    [originalPage, back], [originalPage, back], [originalPage, back], [originalPage, null],
  ], 2);
  cohort.rows[2].confirmed = true;
  cohort.rows[5].absent = true;
  cohort.rows[5].pages = [originalPage, back];
  const other = createCohort({ ...schoolClass([1]), id: 'class-2', name: '2組' }, [[originalPage, back]], 2);
  const session = createSession('session', { name: '単元テスト', regions: [], pages: [originalPage, back] }, {}, [cohort, other]);
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  let saves = 0;
  context.save = async () => { saves += 1; };
  renderAssignments(context, 'session', 'class-1');

  const confirmAll = () => control(context, 'button', '全員分を確定');
  assert.equal(confirmAll()?.disabled, false);
  await confirmAll().fire('click');
  assert.deepEqual(cohort.rows.map(({ confirmed }) => confirmed), [true, true, true, false, false, false]);
  assert.equal(other.rows[0].confirmed, false);
  assert.equal(saves, 1);
  assert.equal(confirmAll().disabled, true);
  assert.equal(control(context, 'button', '採点に進む').disabled, false);
});

test('restores unconfirmed assignments when saving a bulk confirmation fails', async () => {
  const cohort = createCohort(schoolClass([1, 2]), [[originalPage], [originalPage]], 1);
  const session = createSession('session', { name: '単元テスト', regions: [], pages: [originalPage] }, {}, [cohort]);
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  context.save = async () => { throw new Error('保存失敗'); };
  renderAssignments(context, 'session', 'class-1');

  await control(context, 'button', '全員分を確定').fire('click');
  assert.deepEqual(cohort.rows.map(({ confirmed }) => confirmed), [false, false]);
  assert.equal(control(context, 'button', '全員分を確定').disabled, false);
});

test('removing an assignment confirmation reopens a finished assessment', async () => {
  const cohort = createCohort(schoolClass([1]), [[originalPage]], 1);
  cohort.rows[0].confirmed = true;
  const session = createSession('session', { name: '単元テスト', regions: [], pages: [originalPage] }, {}, [cohort]);
  session.finished = true;
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  renderAssignments(context, 'session', 'class-1');
  await control(context, 'button', '確定を解除').fire('click');
  assert.equal(cohort.rows[0].confirmed, false);
  assert.equal(session.finished, false);
});

test('adding a class to a finished assessment uses the original test and reopens grading', async () => {
  const cohort = createCohort(schoolClass([1]), [[originalPage]], 1);
  const snapshot = { name: '単元テスト', pages: [originalPage], regions: [] };
  const session = createSession('session', snapshot, { grade: '5年', year: '2026', term: '1学期' }, [cohort]);
  session.finished = true;
  const nextClass = { ...schoolClass([2]), id: 'class-2', name: '2組' };
  const context = viewContext({ templates: [], classes: [schoolClass([1]), nextClass], sessions: [session] });
  renderNewSession(context, undefined, session.id);
  const file = fileInput(context);
  file.files = [{ name: '2組.pdf', pages: [originalPage] }];
  await file.fire('change');
  await control(context, 'button', '答案PDFを読み込む').fire('click');
  assert.deepEqual(session.cohorts.map(({ classId }) => classId), ['class-1', 'class-2']);
  assert.equal(session.year, '2026');
  assert.equal(session.finished, false);
});


test('cannot discard an assigned page by exchanging it with an unspecified source', () => {
  const cohort = createCohort(schoolClass([1]), groupScanPages(paper('a'), 1), 1);
  assert.equal(exchangeScanPages(cohort, { slot: 0 }, { row: 0, slot: 0 }, []), false);
  assert.deepEqual(pageIds(cohort.rows[0].pages), ['a']);
});


test('empty grading records leave roster rows available for an absence shift', () => {
  const cohort = createCohort(schoolClass([1, 2]), groupScanPages(paper('a', 'b'), 1), 1);
  cohort.rows[1].grades.q = { points: 0, notes: [] };
  assert.equal(setRowAbsence(cohort, 0, true), true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [[null], ['a']]);
});

test('notes without a mark still protect a paper during an absence shift', () => {
  const cohort = createCohort(schoolClass([1, 2]), groupScanPages(paper('a', 'b'), 1), 1);
  cohort.rows[1].grades.q = { points: 0, notes: [{ kind: 'text', text: '確認', x: .4, y: .5 }] };
  assert.equal(setRowAbsence(cohort, 0, true), true);
  assert.deepEqual(cohort.rows.map((row) => pageIds(row.pages)), [[null], ['b']]);
});

function unclassifiedTemplate(criterion) {
  return {
    id: 'test', name: 'テスト', subject: '国語', grade: '5年', pages: [originalPage],
    criteria: ['知識'], regions: [{ id: 'q', kind: 'answer', page: 0, criterion }],
  };
}

test('keeps the existing template when a grading question lacks a registered criterion', async () => {
  const template = unclassifiedTemplate('');
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  context.message = (text, isError) => { context.error = isError ? text : undefined; };
  renderTemplate(context, template.id);
  await control(context, 'button', '原本を保存').fire('click');
  assert.equal(context.state.templates[0], template);
  assert.equal(context.saved, undefined);
  assert.match(context.error, /観点/);
});

test('does not start a new assessment from a saved template with an outdated criterion', async () => {
  const template = unclassifiedTemplate('旧観点');
  const context = viewContext({ templates: [template], classes: [schoolClass([1])], sessions: [] });
  context.message = (text, isError) => { context.error = isError ? text : undefined; };
  renderNewSession(context, template.id);
  const file = fileInput(context);
  file.files = [{ name: '答案.pdf', pages: [originalPage] }];
  await file.fire('change');
  await control(context, 'button', '答案PDFを読み込む').fire('click');
  assert.equal(context.state.sessions.length, 0);
  assert.match(context.error, /観点/);
});

test('reorders answer questions across page boundaries without moving non-answer regions', () => {
  const regions = [
    { id: 'q1', kind: 'answer', page: 0 },
    { id: 'score', kind: 'score', page: 0 },
    { id: 'q2', kind: 'answer', page: 1 },
    { id: 'name', kind: 'identity', page: 1 },
  ];
  const [q1, score, q2, name] = regions;
  assert.equal(flow.moveAnswerRegion(regions, 'q2', -1), true);
  assert.deepEqual(regions, [q2, score, q1, name]);
  assert.equal(flow.moveAnswerRegion(regions, 'q2', -1), false);
});


test('scan correction moves text and both line endpoints while preserving other page notes', () => {
  const before = originalPage;
  const after = { ...before, shiftX: .125, shiftY: -.125 };
  const text = { kind: 'text', text: '確認', x: .25, y: .25 };
  const line = { kind: 'line', x: .25, y: .25, x2: .5, y2: .5 };
  const otherGrade = { notes: [{ kind: 'text', text: '裏面', x: .25, y: .25 }] };
  const record = { pages: [before, originalPage], grades: { q1: { mark: 'ok', notes: [text, line] }, q2: otherGrade } };
  const regions = [{ id: 'q1', kind: 'answer', page: 0 }, { id: 'q2', kind: 'answer', page: 1 }];
  assert.equal(flow.applyPageCorrection(record, 0, after, regions, reprojectPoint), true);
  assert.equal(record.pages[0], after);
  assert.equal(record.grades.q1.mark, 'ok');
  assert.deepEqual(record.grades.q1.notes, [
    { kind: 'text', text: '確認', x: .375, y: .125 }, { kind: 'line', x: .375, y: .125, x2: .625, y2: .375 },
  ]);
  assert.equal(record.grades.q2, otherGrade);
  assert.deepEqual([text.x, text.y, line.x2, line.y2], [.25, .25, .5, .5]);
});


test('warns about an identical image in the roster and unassigned scans without blocking confirmation', async () => {
  const duplicate = { ...originalPage, id: 'duplicate' };
  const cohort = createCohort(schoolClass([1]), [[originalPage], [duplicate]], 1);
  const session = createSession('session', { name: '単元テスト', regions: [], pages: [originalPage] }, {}, [cohort]);
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  renderAssignments(context, 'session', 'class-1');
  const table = context.root.find((node) => node.tag === 'tbody');
  const pool = context.root.find((node) => node.tag === 'ul' && node.attrs.class === 'alpha-import-pool');
  assert.match(table.textContent, /重複の可能性/);
  assert.match(pool.textContent, /重複の可能性/);
  await control(context, 'button', '確定').fire('click');
  assert.equal(cohort.rows[0].confirmed, true);
});


test('resolves a scanned model using the answer bounds or a valid explicit cutout', () => {
  const template = { practiceModelPages: [{ id: 'model-a' }, { id: 'model-b' }] };
  const question = { kind: 'answer', page: 0, x: .2, y: .25, w: .15, h: .2 };
  assert.deepEqual(flow.practiceModelSource(template, question), {
    page: template.practiceModelPages[0], rect: { page: 0, x: .2, y: .25, w: .15, h: .2 },
  });
  question.practiceModelRegion = { page: 1, x: .5, y: .5, w: .2, h: .25 };
  assert.deepEqual(flow.practiceModelSource(template, question), {
    page: template.practiceModelPages[1], rect: question.practiceModelRegion,
  });
  question.practiceModelRegion = { page: 4, x: .5, y: .5, w: .2, h: .25 };
  assert.equal(flow.practiceModelSource(template, question), null);
  assert.equal(flow.practiceModelSource({ practiceModelPages: [] }, question), null);
});

test('preserves a resolved teacher model when the original page is rotated and reordered', () => {
  const region = { id: 'q', kind: 'answer', page: 0, x: .2, y: .25, w: .15, h: .2 };
  const template = {
    pages: paper('a', 'b'), practiceModelPages: paper('model-a', 'model-b'), regions: [region],
  };
  assert.equal(rotateTemplatePage(template, 0, 90), true);
  assert.equal(moveTemplatePage(template, 0, 1), true);
  assert.equal(region.page, 1);
  assert.deepEqual(flow.practiceModelSource(template, region), {
    page: template.practiceModelPages[0], rect: { page: 0, x: .2, y: .25, w: .15, h: .2 },
  });
});

test('registers, previews and saves a teacher model with an adjusted cutout', async () => {
  const region = { id: 'q', kind: 'answer', label: '問1', page: 0, x: .2, y: .25, w: .15, h: .2 };
  const template = { id: 'test', name: '書き取り', subject: '国語', grade: '3年', pages: [originalPage], regions: [region], criteria: [] };
  const first = { ...originalPage, id: 'teacher-first' };
  const second = { ...originalPage, id: 'teacher-second' };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const crops = [];
  context.media.crop = async (page, rect) => {
    crops.push({ id: page.id, rect: { ...rect } });
    return new ViewNode('canvas', {}, []);
  };
  renderTemplate(context, template.id);
  await openModelRegistration(context);
  const modelFile = context.root.find((node) => node.tag === 'input' && 'data-alpha-practice-model-pdf' in node.attrs);
  assert.ok(modelFile);
  modelFile.files = [{ name: '模範解答.pdf', pages: [first, second] }];
  await modelFile.fire('change');
  assert.match(context.root.textContent, /模範解答PDF 2ページ登録済み/);
  await context.root.find((node) => node.attrs['data-alpha-practice-model-box'] === 'q').fire('click');
  assert.ok(context.root.find((node) => 'data-alpha-practice-model-preview' in node.attrs));
  assert.deepEqual(crops.at(-1), { id: 'teacher-first', rect: { page: 0, x: .2, y: .25, w: .15, h: .2 } });
  const modelPageField = context.root.find((node) =>
    node.tag === 'label' && node.textContent.startsWith('模範解答のページ')).find((node) => node.tag === 'select');
  modelPageField.value = '1';
  await modelPageField.fire('change');
  const movedPageBox = context.root.find((node) => node.attrs['data-alpha-practice-model-box'] === 'q');
  const left = fieldInput(context, 'お手本の左（%）');
  left.valueAsNumber = 38;
  await left.fire('change');
  assert.ok(movedPageBox);
  assert.equal(context.root.find((node) => node.attrs['data-alpha-practice-model-box'] === 'q'), movedPageBox);
  assert.equal(movedPageBox.style.left, '38%');
  await control(context, 'button', '原本を保存').fire('click');
  const saved = context.state.templates[0];
  assert.deepEqual(saved.practiceModelPages, [first, second]);
  assert.deepEqual(saved.regions[0].practiceModelRegion, { page: 1, x: .38, y: .25, w: .15, h: .2 });
  const session = createSession('session', saved, {}, []);
  saved.practiceModelPages[1].id = 'changed';
  assert.equal(flow.practiceModelSource(session.template, session.template.regions[0]).page.id, 'teacher-second');
});

test('edits model spellings in registered question order and preserves both methods when switching', async () => {
  const front = { id: 'major-front', page: 0, label: '表の大問1',
    subquestions: [{ id: 'one', label: '小問1' }, { id: 'two', label: '小問2' }] };
  const back = { id: 'major-back', page: 1, label: '裏の大問2', subquestions: [{ id: 'three', label: '小問1' }] };
  const answer = (id, problem, slot, spelling) => ({ id, page: problem.page, kind: 'answer',
    x: .2, y: .3, w: .15, h: .1, points: 2, criterion: '', answer: spelling,
    redoProblemId: problem.id, redoSubquestionId: slot.id });
  const first = answer('q1', front, front.subquestions[0], 'ten');
  const second = answer('q2', front, front.subquestions[1], '');
  const third = answer('q3', back, back.subquestions[0], 'Monday');
  const modelPage = { ...originalPage, id: 'model' };
  const template = { id: 'test', name: '英単語', subject: '英語', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }], redoProblems: [back, front],
    regions: [third, second, first], practiceModelPages: [modelPage] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const mode = (key) => context.root.find((node) => node.attrs['data-alpha-answer-mode'] === key);
  const spellingField = (id) => context.root.find((node) => node.attrs['data-alpha-direct-answer'] === id);
  const promptField = (id) => context.root.find((node) => node.attrs['data-alpha-direct-prompt'] === id);
  const imageFile = () => context.root.find((node) => 'data-alpha-practice-model-pdf' in node.attrs);

  renderTemplate(context, template.id);
  await openModelRegistration(context);
  assert.equal(mode('image')?.attrs['aria-pressed'], 'true');
  assert.ok(imageFile());
  await mode('text').fire('click');
  assert.equal(mode('text').attrs['aria-pressed'], 'true');
  assert.equal(imageFile(), null);
  const rows = context.root.find((node) => node.tag === 'tbody').children;
  assert.deepEqual(rows.map((row) => row.textContent), ['表の大問1 小問1', '表の大問1 小問2', '裏の大問2 小問1']);
  assert.equal(spellingField('q1').value, 'ten');
  spellingField('q2').value = "I'm OK.";
  await spellingField('q2').fire('input');
  assert.equal(promptField('q2')?.value, '');
  promptField('q2').value = '私は大丈夫です。';
  await promptField('q2').fire('input');
  promptField('q3').value = '月曜日';
  await promptField('q3').fire('input');
  promptField('q3').value = '';
  await promptField('q3').fire('input');
  await mode('image').fire('click');
  assert.ok(imageFile());
  assert.equal(spellingField('q2'), null);
  await mode('text').fire('click');
  assert.equal(spellingField('q2').value, "I'm OK.");
  assert.equal(promptField('q2').value, '私は大丈夫です。');
  await control(context, 'button', '原本を保存').fire('click');

  const [saved] = context.state.templates;
  assert.equal(saved.answerRegistrationMode, 'text');
  assert.deepEqual(saved.practiceModelPages, [modelPage]);
  assert.deepEqual(saved.regions.map(({ id, answer }) => [id, answer]), [['q3', 'Monday'], ['q2', "I'm OK."], ['q1', 'ten']]);
  assert.equal(saved.regions[1].practicePrompt, '私は大丈夫です。');
  assert.equal(Object.hasOwn(saved.regions[0], 'practicePrompt'), false);
  assert.equal(Object.hasOwn(saved.regions[2], 'practicePrompt'), false);
  renderTemplate(context, saved.id);
  await openModelRegistration(context);
  assert.equal(mode('text').attrs['aria-pressed'], 'true');
  assert.equal(spellingField('q2').value, "I'm OK.");
  assert.equal(promptField('q2').value, '私は大丈夫です。');
});

test('clears only written model answers on the current copy and applies the change when saved', async (t) => {
  const modelPage = { ...originalPage, id: 'teacher-model' };
  const bounds = { x: .2, y: .3, w: .15, h: .1 };
  const original = {
    id: 'source', name: '単語テスト', subject: '英語', grade: '6', criteria: ['知識'],
    pages: [originalPage, { ...originalPage, id: 'back' }], practiceModelPages: [modelPage],
    regions: [
      { ...bounds, id: 'q1', kind: 'answer', page: 0, answer: 'bread', practicePrompt: 'パン',
        practice: true, practiceText: 'Bread', practiceModelRegion: { ...bounds, page: 0 }, points: 2, criterion: '知識' },
      { ...bounds, id: 'q2', kind: 'answer', page: 1, answer: 'frog', practicePrompt: 'カエル',
        practiceModelRegion: null, points: 2, criterion: '知識' },
    ],
  };
  const copy = flow.duplicateTemplate(original, 'copy');
  const context = viewContext({ templates: [original, copy], sessions: [] });
  const clearButton = () => control(context, 'button', '模範解答を一括削除');
  const mode = (key) => context.root.find((node) => node.attrs['data-alpha-answer-mode'] === key);
  const fields = (key) => ['q1', 'q2'].map((id) =>
    context.root.find((node) => node.attrs['data-alpha-direct-' + key] === id));

  const previousConfirm = globalThis.confirm;
  t.after(() => {
    if (previousConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = previousConfirm;
  });
  renderTemplate(context, copy.id);
  await openModelRegistration(context);
  assert.equal(clearButton(), null);
  await mode('text').fire('click');
  assert.equal(clearButton().disabled, false);
  let warning;
  globalThis.confirm = (message) => { warning = message; return false; };
  await clearButton().fire('click');
  assert.match(warning, /すべて削除しますか/);
  assert.deepEqual(fields('answer').map(({ value }) => value), ['bread', 'frog']);

  globalThis.confirm = () => true;
  await clearButton().fire('click');
  assert.equal(clearButton().disabled, true);
  assert.deepEqual(fields('answer').map(({ value }) => value), ['', '']);
  assert.deepEqual(fields('prompt').map(({ value }) => value), ['パン', 'カエル']);
  assert.equal(context.saved, undefined);
  assert.deepEqual(copy.regions.map(({ answer }) => answer), ['bread', 'frog']);
  const [first] = fields('answer');
  first.value = 'toast';
  await first.fire('input');
  assert.equal(clearButton().disabled, false);
  await control(context, 'button', '原本を保存').fire('click');

  const [source, savedCopy] = context.state.templates;
  assert.deepEqual(source.regions.map(({ answer }) => answer), ['bread', 'frog']);
  assert.deepEqual(savedCopy.regions, [
    { ...copy.regions[0], answer: 'toast' }, { ...copy.regions[1], answer: '' },
  ]);
  assert.deepEqual(savedCopy.practiceModelPages, [modelPage]);
});

test('three answer rows can share one prompt, redraw independently, and reopen after saving', async () => {
  const bounds = { x: .1, y: .4, w: .6, h: .3 };
  const problem = { id: 'major', label: '表の大問1', page: 0, subquestions: [
    { id: 's1', label: '小問1', ...bounds }, { id: 's2', label: '小問2' }, { id: 's3', label: '小問3' },
  ] };
  const regions = problem.subquestions.map((slot, i) => ({ id: 'a' + i, kind: 'answer', page: 0,
    redoProblemId: problem.id, redoSubquestionId: slot.id, points: i + 1, x: .2 + .1*i, y: .45, w: .08, h: .05 }));
  const template = { id: 'test', name: '共有問題', subject: '', grade: '', pages: [originalPage], regions, criteria: [], redoProblems: [problem] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const target = id => context.root.find(node => node.attrs['data-alpha-redo-target'] === 'subquestion'
    && node.attrs['data-alpha-redo-subquestion'] === id);
  const button = label => control(context, 'button', label);
  renderTemplate(context, 'test');
  await openQuestionRegistration(context);
  await target('s1').fire('click');
  assert.equal(button('前の問題と同じ'), null);
  for (const id of ['s2', 's3']) {
    await target(id).fire('click');
    await button('前の問題と同じ').fire('click');
    assert.match(target(id).attrs['aria-label'], /同じ範囲/);
    const frame = context.root.find(node => node.attrs['data-alpha-original-range'] === 'redo-subquestion-' + id);
    assert.ok(frame);
    assert.equal(frame.find(node => 'data-alpha-move-range' in node.attrs), null);
  }
  await button('原本を保存').fire('click');
  const saved = context.state.templates[0];
  assert.deepEqual(saved.regions, regions);
  assert.deepEqual(flow.practicePromptSource(saved, regions[2]).rect, { page: 0, ...bounds });
  renderTemplate(context, 'test');
  await openQuestionRegistration(context);
  await target('s2').fire('click');
  await button('引き継ぎを解除').fire('click');
  assert.match(target('s3').attrs['aria-label'], /元未登録/);
  await drawOnOriginal(context);
  await button('原本を保存').fire('click');
  const edited = context.state.templates[0];
  assert.deepEqual(flow.practicePromptSource(edited, regions[0]).rect, { page: 0, ...bounds });
  assert.deepEqual(flow.practicePromptSource(edited, regions[2]).rect, { page: 0, x: .2, y: .25, w: .25, h: .25 });
});

test('uses only the linked small-question crop from the original as a practice prompt', () => {
  const crop = { x: .2, y: .3, w: .15, h: .1 };
  const front = { id: 'original-front' };
  const back = { id: 'original-back' };
  const template = { pages: [front, back], practiceModelPages: [{ id: 'teacher-answer' }], redoProblems: [{
    id: 'major', page: 1, x: 0, y: 0, w: 1, h: 1, subquestions: [
      { id: 'placed', ...crop }, { id: 'unplaced' }, { id: 'invalid', ...crop, w: 1 },
    ],
  }] };
  const linked = { kind: 'answer', page: 1, redoProblemId: 'major', redoSubquestionId: 'placed',
    x: .4, y: .5, w: .25, h: .1 };
  assert.deepEqual(flow.practicePromptSource(template, linked), { page: back, rect: { page: 1, ...crop } });
  assert.equal(flow.practicePromptSource(template, { ...linked, redoSubquestionId: 'unplaced' }), null);
  assert.equal(flow.practicePromptSource(template, { ...linked, redoSubquestionId: 'invalid' }), null);
  assert.equal(flow.practicePromptSource(template, { ...linked, redoSubquestionId: undefined }), null);
  assert.equal(flow.practicePromptSource({ ...template, pages: [front] }, linked), null);
});

test('uses grading numbers on narrow model boxes and previews only the selected cutout after movement', async () => {
  const first = { id: 'front-1', kind: 'answer', label: '表の大問1 小問1', page: 0, x: .2, y: .25, w: .025, h: .06 };
  const second = { ...first, id: 'front-2', label: '表の大問1 小問2', x: .4 };
  const template = { id: 'test', name: '書き取り', subject: '', grade: '', pages: [originalPage], regions: [first, second],
    practiceModelPages: [{ ...originalPage, id: 'teacher' }] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const crops = [];
  context.media.crop = (page, rect) => new Promise((resolve) => crops.push({
    page: page.id, rect: { ...rect }, finish() { resolve(new ViewNode('canvas', { sample: rect.x }, [])); },
  }));
  renderTemplate(context, template.id);
  await openModelRegistration(context);
  const box = (id) => context.root.find((node) => node.attrs['data-alpha-practice-model-box'] === id);
  const selected = () => context.root.find((node) => 'data-alpha-practice-model-selected' in node.attrs);
  const cropped = () => context.root.find((node) => 'data-alpha-practice-model-crop' in node.attrs);
  assert.equal(box(first.id).textContent, '1');
  assert.equal(box(second.id).textContent, '2');
  assert.equal(crops.length, 0);
  await box(first.id).fire('click');
  await box(second.id).fire('click');
  assert.equal(box(first.id).attrs['aria-pressed'], 'false');
  assert.equal(box(second.id).attrs['aria-pressed'], 'true');
  assert.match(selected().textContent, /表の大問1 小問2/);
  crops[1].finish();
  await Promise.resolve();
  crops[0].finish();
  await Promise.resolve();
  assert.equal(cropped().find((node) => node.tag === 'canvas')?.attrs.sample, .4);
  await box(second.id).fire('keydown', { key: 'ArrowRight', stopPropagation() {} });
  assert.equal(crops.at(-1).page, 'teacher');
  assert.equal(crops.at(-1).rect.x, .402);
  crops.at(-1).finish();
  await Promise.resolve();
  assert.equal(cropped().find((node) => node.tag === 'canvas')?.attrs.sample, .402);
  await control(context, 'button', '原本を保存').fire('click');
  assert.equal(context.state.templates[0].regions[1].x, .4);
  assert.equal(context.state.templates[0].regions[1].practiceModelRegion.x, .402);
});

test('an unanswered model page stays unavailable if original pages are reordered', () => {
  const region = { id: 'q', kind: 'answer', page: 1, x: .18, y: .25, w: .15, h: .2 };
  const template = { pages: paper('a', 'b'), practiceModelPages: paper('model-a'), regions: [region] };
  assert.equal(flow.practiceModelSource(template, region), null);
  assert.equal(moveTemplatePage(template, 1, 0), true);
  assert.equal(region.page, 0);
  assert.equal(flow.practiceModelSource(template, region), null);
});

test('a shorter replacement model PDF clears an invalid manual page without guessing its answer', async () => {
  const region = {
    id: 'q', kind: 'answer', label: '問1', page: 0, x: .2, y: .25, w: .15, h: .2,
    practiceModelRegion: { page: 1, x: .5, y: .5, w: .15, h: .2 },
  };
  const template = {
    id: 'test', name: '書き取り', subject: '国語', grade: '3年', pages: [originalPage],
    practiceModelPages: [{ ...originalPage, id: 'old-one' }, { ...originalPage, id: 'old-two' }],
    regions: [region], criteria: [],
  };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const replacement = { ...originalPage, id: 'new-one' };
  renderTemplate(context, template.id);
  await openModelRegistration(context);
  const modelFile = context.root.find((node) => node.tag === 'input' && 'data-alpha-practice-model-pdf' in node.attrs);
  modelFile.files = [{ name: '訂正した模範解答.pdf', pages: [replacement] }];
  await modelFile.fire('change');
  await control(context, 'button', '原本を保存').fire('click');
  const [saved] = context.state.templates;
  assert.deepEqual(saved.practiceModelPages, [replacement]);
  assert.equal(saved.regions[0].practiceModelRegion, null);
  assert.equal(flow.practiceModelSource(saved, saved.regions[0]), null);
});

test('builds a front and back grid and updates the selected image or answer in any order', async () => {
  const template = { id: 'source', name: '架空テスト', subject: '', grade: '', criteria: [], regions: [],
    pages: [originalPage, { ...originalPage, id: 'back' }] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const click = (label) => control(context, 'button', label).fire('click');
  const status = () => context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-redo-status'))?.textContent;
  const grid = (page, number) => context.root.find((node) =>
    node.attrs['data-alpha-redo-page'] === String(page) && node.attrs['data-alpha-redo-problem-number'] === String(number));
  const target = (type, page, number, child) => {
    const row = grid(page, number);
    const group = child ? row.find((node) => node.attrs['data-alpha-redo-subquestion-number'] === String(child)) : row;
    return group.find((node) => node.attrs['data-alpha-redo-target'] === type);
  };
  const setCount = async (label, value) => {
    const field = fieldInput(context, label);
    field.valueAsNumber = value;
    await field.fire('input');
  };
  renderTemplate(context, 'source');
  await openQuestionRegistration(context);
  const setMajorCount = control(context, 'button', '大問数を設定');
  const countToolbar = context.root.find((node) => node.tag === 'div' && node.children.includes(setMajorCount));
  assert.equal(countToolbar.textContent, setMajorCount.textContent);
  await setMajorCount.fire('click');
  await setCount('表の大問数', 1);
  await setCount('裏の大問数', 1);
  await click('大問数を反映');
  await setCount('表の大問1の小問数', 2);
  await setCount('裏の大問2の小問数', 1);
  await click('小問数を反映');

  const frontSide = context.root.find((node) => node.attrs.class === 'alpha-redo-side' && node.attrs['aria-label'] === '表');
  const backSide = context.root.find((node) => node.attrs.class === 'alpha-redo-side' && node.attrs['aria-label'] === '裏');
  assert.equal(frontSide.children[0].attrs.class, 'alpha-redo-side-title');
  assert.equal(frontSide.children[0].textContent, '表');
  assert.equal(backSide.children[0].textContent, '裏');
  assert.equal(grid(0, 1).find((node) => node.tag === 'h3').textContent, '大問1');
  assert.equal(grid(1, 1).find((node) => node.tag === 'h3').textContent, '大問2');
  assert.equal(grid(1, 1).attrs['data-alpha-redo-display-number'], '2');
  assert.deepEqual([target('problem', 0, 1), target('subquestion', 0, 1, 1), target('answer', 0, 1, 1)]
    .map((button) => button.children[0].textContent), ['問題', '問題', '解答欄']);
  await target('answer', 0, 1, 2).fire('click');
  await click('小問数を設定');
  await setCount('表の大問1の小問数', 1);
  await click('小問数を反映');
  assert.equal(status(), undefined);
  assert.equal(grid(0, 1).find((node) => node.attrs['data-alpha-redo-subquestion-number'] === '2'), null);
  await click('小問数を設定');
  await setCount('表の大問1の小問数', 2);
  await click('小問数を反映');
  assert.equal(target('answer', 1, 1, 1).attrs['data-registered'], 'false');
  await target('answer', 1, 1, 1).fire('click');
  assert.match(status(), /裏の大問2.*小問1.*解答欄/);
  await click('位置を入力して登録');
  assert.equal(target('answer', 1, 1, 1).attrs['data-registered'], 'true');
  assert.equal(target('answer', 1, 1, 1).attrs['aria-pressed'], 'true');
  const model = exactField(context, '模範解答');
  model.value = '指定済みの解答';
  await model.fire('input');

  await target('subquestion', 0, 1, 2).fire('click');
  await click('位置を入力して登録');
  assert.equal(target('subquestion', 0, 1, 2).attrs['data-registered'], 'true');
  assert.equal(target('problem', 0, 1).attrs['data-registered'], 'false');
  await target('problem', 0, 1).fire('click');
  await click('位置を入力して登録');
  assert.equal(target('problem', 0, 1).attrs['data-registered'], 'true');
  assert.equal(target('subquestion', 0, 1, 1).attrs['data-registered'], 'false');

  await target('answer', 1, 1, 1).fire('click');
  assert.equal(exactField(context, '模範解答').value, '指定済みの解答');
  await drawOnOriginal(context);
  await click('通常の範囲登録に戻る');
  await click('位置を入力して追加');
  await click('原本を保存');

  const saved = context.state.templates[0];
  const [front, back] = saved.redoProblems;
  assert.deepEqual([front.label, front.page, front.x, front.subquestions[1].x], ['表の大問1', 0, .1, .1]);
  assert.deepEqual([back.label, back.page, back.x, back.subquestions[0].x], ['裏の大問1', 1, undefined, undefined]);
  assert.equal(saved.regions.length, 2);
  assert.equal(saved.regions[0].x, .20);
  assert.equal(saved.regions[0].answer, '指定済みの解答');
  assert.deepEqual(saved.regions.map(({ redoProblemId, redoSubquestionId, page }) => [redoProblemId, redoSubquestionId, page]), [
    [back.id, back.subquestions[0].id, 1], [undefined, undefined, 1],
  ]);
});

test('editing an older original maps its linked answers to separate small-question cells without changing their IDs', async () => {
  const bounds = { x: .125, y: .25, w: .25, h: .125 };
  const problem = { id: 'one', label: '表の問1', page: 0, ...bounds };
  const practiceModelRegion = { page: 0, x: .2, y: .4, w: .2, h: .1 };
  const template = { id: 'source', name: '架空テスト', subject: '', grade: '', criteria: ['知識・技能'],
    redoProblems: [problem], pages: [originalPage],
    regions: ['a', 'b'].map((id) => ({ id, page: 0, kind: 'answer', answer: id, points: 3, criterion: '知識・技能',
      practiceModelRegion, redoProblemId: problem.id, ...bounds })),
  };
  const context = viewContext({ templates: [template], sessions: [] });
  renderTemplate(context, 'source');
  await openQuestionRegistration(context);
  const activeRow = context.root.find((node) => node.attrs['data-alpha-redo-subquestion-number'] === '2');
  const answer = activeRow?.find((node) => node.attrs['data-alpha-redo-target'] === 'answer');
  assert.equal(answer?.attrs['data-registered'], 'true');
  assert.equal(Object.hasOwn(problem, 'subquestions'), false);
  await answer.fire('click');
  await drawOnOriginal(context);
  await control(context, 'button', '原本を保存').fire('click');

  const saved = context.state.templates[0];
  const [first, second] = saved.redoProblems[0].subquestions;
  assert.deepEqual([first.label, second.label], ['小問1', '小問2']);
  assert.deepEqual(saved.regions.map(({ id, redoProblemId, redoSubquestionId, points }) => [id, redoProblemId, redoSubquestionId, points]),
    [['a', problem.id, first.id, 3], ['b', problem.id, second.id, 3]]);
  assert.deepEqual(saved.regions[1], { ...template.regions[1], x: .2, y: .25, w: .25, h: .25,
    redoSubquestionId: second.id });
  assert.equal(createSession('session', saved, {}, []).template.redoProblems[0].subquestions[1].id, second.id);
});

test('shows continuous numbers for an already-saved nested original without rewriting its labels or links', async () => {
  const bounds = { x: .125, y: .25, w: .25, h: .125 };
  const template = { id: 'source', name: '架空テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }],
    redoProblems: [
      { id: 'front-prompt', page: 0, label: '表の大問1', subquestions: [] },
      { id: 'back-prompt', page: 1, label: '裏の大問1', ...bounds,
        subquestions: [{ id: 'back-child', label: '小問1', ...bounds }] },
    ],
    regions: [{ id: 'back-answer', kind: 'answer', page: 1, label: '裏の大問1 小問1', points: 3,
      redoProblemId: 'back-prompt', redoSubquestionId: 'back-child', ...bounds }],
  };
  const snapshot = structuredClone(template);
  const context = viewContext({ templates: [template], sessions: [] });
  renderTemplate(context, 'source');
  await openQuestionRegistration(context);
  const emptyGroup = context.root.find((node) => node.attrs['data-alpha-redo-problem-id'] === 'front-prompt');
  assert.equal(emptyGroup.textContent, emptyGroup.lastElementChild.textContent);
  const answer = context.root.find((node) => node.attrs['data-alpha-redo-target'] === 'answer');
  assert.equal(answer.attrs['aria-label'], '裏の大問2 小問1の解答欄（登録済み）');
  await answer.fire('click');
  const status = context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-redo-status'));
  assert.match(status.textContent, /裏の大問2 小問1の解答欄/);
  await control(context, 'button', '原本を保存').fire('click');
  assert.deepEqual(context.state.templates[0], { ...snapshot, criterionOptions: ['観点１', '観点２', '観点３'] });
});
test('sets inherited and per-question rubrics before drawing and preserves direct editor changes', async () => {
  const template = { id: 'source', name: '架空テスト', subject: '', grade: '', criteria: [], pages: [originalPage],
    regions: [], redoProblems: [{ id: 'big', page: 0, label: '表の大問1',
      subquestions: [{ id: 'a', label: '小問1' }, { id: 'b', label: '小問2' }] }] };
  const context = viewContext({ templates: [template], sessions: [] });
  const controlBy = (key, value) => context.root.find((node) => node.attrs[key] === value);
  const changeSelect = async (key, id, value) => {
    const select = controlBy(key, id);
    select.value = value;
    await select.fire('change');
  };
  const click = (label) => control(context, 'button', label).fire('click');
  const openAnswer = (id) => context.root.find((node) =>
    node.attrs['data-alpha-redo-target'] === 'answer' && node.attrs['data-alpha-redo-subquestion'] === id).fire('click');
  const points = async (id, value) => {
    const control = controlBy('data-alpha-redo-minor-points', id);
    control.valueAsNumber = value;
    await control.fire('input');
  };

  renderTemplate(context, template.id);
  await openQuestionRegistration(context);
  const major = controlBy('data-alpha-redo-major-criterion', 'big');
  assert.deepEqual(major.children.map((option) => option.textContent), ['未設定', '観点１', '観点２', '観点３']);
  assert.equal(controlBy('data-alpha-redo-minor-points', 'a').value, 1);
  await changeSelect('data-alpha-redo-major-criterion', 'big', '観点１');
  await changeSelect('data-alpha-redo-minor-criterion', 'b', '観点２');
  await points('a', 5);
  await points('b', 3.5);
  await click('原本を保存');

  assert.deepEqual(context.state.templates[0].criteria, []);
  assert.deepEqual(context.state.templates[0].regions, []);
  renderTemplate(context, template.id);
  await openQuestionRegistration(context);
  await openAnswer('a');
  await click('位置を入力して登録');
  await openAnswer('b');
  await click('位置を入力して登録');
  await changeSelect('data-alpha-redo-major-criterion', 'big', '観点３');
  await changeSelect('data-alpha-redo-minor-criterion', 'b', '');
  await changeSelect('data-alpha-redo-minor-criterion', 'b', '観点２');
  const directPoints = context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-answer-points'));
  assert.equal(directPoints.value, 3.5);
  directPoints.valueAsNumber = 4.5;
  await directPoints.fire('input');
  await changeSelect('data-alpha-criterion', directPoints.attrs['data-alpha-answer-points'], '観点１');
  await click('原本を保存');

  const saved = context.state.templates[0];
  assert.deepEqual(saved.criteria, ['観点１', '観点３']);
  assert.deepEqual(saved.regions.map(({ points, criterion }) => [points, criterion]), [[5, '観点３'], [4.5, '観点１']]);
  assert.deepEqual(saved.redoProblems[0].subquestions.map(({ points, criterion }) => [points, criterion]),
    [[5, undefined], [4.5, '観点１']]);
});
test('a test without assigned criteria saves with total scores and no unused category columns', async () => {
  const template = { id: 'plain', name: '架空の単語テスト', subject: '', grade: '', criteria: [], pages: [originalPage],
    regions: [{ id: 'one', kind: 'answer', page: 0, label: '1', points: 2, criterion: '',
      x: .125, y: .25, w: .25, h: .125 }] };
  const context = viewContext({ templates: [template], sessions: [] });
  renderTemplate(context, template.id);
  await control(context, 'button', '原本を保存').fire('click');
  const [saved] = context.state.templates;
  assert.deepEqual(saved.criteria, []);
  assert.deepEqual(saved.criterionOptions, ['観点１', '観点２', '観点３']);
  assert.deepEqual(saved.regions, template.regions);
});

test('count changes cannot silently delete points or criteria recorded before drawing', () => {
  const template = { pages: paper('front'), regions: [],
    redoProblems: [{ id: 'big', page: 0, label: '表の大問1', criterion: '観点１',
      subquestions: [{ id: 'a', label: '小問1', points: 4 }, { id: 'b', label: '小問2' }] }] };
  const uid = () => 'unused';
  assert.equal(flow.setRedoProblemCounts(template, [0], uid), false);
  assert.equal(flow.setRedoSubquestionCounts(template, [0], uid), false);
  assert.equal(flow.setRedoSubquestionCounts(template, [1], uid), true);
  assert.deepEqual(template.redoProblems[0].subquestions, [{ id: 'a', label: '小問1', points: 4 }]);
});
test('changing a small-question count preserves siblings and rejects deleting crops or assigned answers', () => {
  let id = 0;
  const uid = () => 'slot-' + ++id;
  const template = { pages: paper('front'), regions: [] };
  assert.equal(flow.setRedoProblemCounts(template, [2], uid), true);
  assert.equal(flow.setRedoSubquestionCounts(template, [2, 0], uid), true);
  const [first, second] = template.redoProblems[0].subquestions;
  assert.equal(template.redoProblems[1].subquestions.length, 0);
  Object.assign(first, { x: .125, y: .25, w: .25, h: .125 });
  template.regions.push({ id: 'answer', kind: 'answer', page: 0,
    redoProblemId: template.redoProblems[0].id, redoSubquestionId: second.id });

  const before = structuredClone(template);
  assert.equal(flow.setRedoSubquestionCounts(template, [1, 2], uid), false);
  assert.equal(flow.setRedoProblemCounts(template, [0], uid), false);
  assert.deepEqual(template, before);
  assert.equal(flow.setRedoSubquestionCounts(template, [3, 0], uid), true);
  assert.deepEqual(template.redoProblems[0].subquestions.map(({ id }) => id), [first.id, second.id, 'slot-5']);
});
test('changing page counts keeps existing IDs, crops and answer links and refuses to drop populated slots', () => {
  let id = 0;
  const uid = () => 'problem-' + ++id;
  const template = { pages: paper('front', 'back'), regions: [] };
  assert.equal(flow.setRedoProblemCounts(template, [2, 1], uid), true);
  const [first, second, third] = template.redoProblems;
  Object.assign(first, { x: .125, y: .25, w: .25, h: .125 });
  template.regions.push({ id: 'answer', page: 0, kind: 'answer', redoProblemId: first.id });

  assert.equal(flow.setRedoProblemCounts(template, [1, 2], uid), true);
  assert.deepEqual(template.redoProblems.map(({ id, label, page }) => [id, label, page]), [
    [first.id, '表の大問1', 0], [third.id, '裏の大問1', 1], ['problem-4', '裏の大問2', 1],
  ]);
  assert.equal(template.redoProblems.some(({ id }) => id === second.id), false);
  const before = structuredClone(template);
  assert.equal(flow.setRedoProblemCounts(template, [0, 0], uid), false);
  assert.deepEqual(template, before);
});

test('reordering and rotating original pages keeps numbered crops and their answer links aligned', () => {
  const template = { pages: paper('front', 'back'),
    redoProblems: [
      { id: 'one', label: '表の問1', page: 0, x: .125, y: .25, w: .25, h: .125 },
      { id: 'two', label: '裏の問1', page: 1 },
    ],
    regions: [{ id: 'answer', page: 0, kind: 'answer', label: '表の問1', redoProblemId: 'one', x: .5, y: .5, w: .2, h: .2 }],
  };
  assert.equal(rotateTemplatePage(template, 0, 90), true);
  assert.deepEqual(template.redoProblems[0], { id: 'one', label: '表の問1', page: 0, x: .625, y: .125, w: .125, h: .25 });
  assert.deepEqual(template.redoProblems[1], { id: 'two', label: '裏の問1', page: 1 });
  assert.equal(moveTemplatePage(template, 0, 1), true);
  assert.deepEqual(template.redoProblems.map(({ id, label, page }) => [id, label, page]), [
    ['two', '表の問1', 0], ['one', '裏の問1', 1],
  ]);
  assert.deepEqual(template.regions.map(({ label, page, redoProblemId }) => [label, page, redoProblemId]), [['裏の問1', 1, 'one']]);
});

test('swaps complete answer sets with marks and notes directly from the roster', async () => {
  const cohort = createCohort(schoolClass([1, 2, 3, 4]),
    groupScanPages(paper('a-front', 'a-back', 'b-front', 'b-back'), 2), 2);
  const [first, second, , absent] = cohort.rows;
  first.confirmed = true;
  second.confirmed = true;
  first.grades = { q: { mark: 'partial', points: 2, notes: [{ kind: 'text', text: '採点メモ' }] } };
  second.grades = { q: { mark: 'ng', points: 0, notes: [] } };
  const [firstGrades, secondGrades] = [structuredClone(first.grades), structuredClone(second.grades)];
  absent.absent = true;
  const session = createSession('session', { name: '架空テスト', regions: [], pages: paper('front', 'back') }, {}, [cohort]);
  session.finished = true;
  const context = viewContext({ templates: [], classes: [], sessions: [session] });
  let saves = 0;
  context.save = async () => { saves += 1; };
  renderAssignments(context, 'session', 'class-1');

  const byAttr = (key) => context.root.find((node) => Object.hasOwn(node.attrs, key));
  const firstRow = context.root.find((node) => node.attrs['data-alpha-assignment-row'] === '0');
  assert.equal(firstRow?.children.length, 3);
  assert.deepEqual(firstRow.children.slice(0, 2).map((cell) => cell.textContent), ['1', '児童1']);
  const lastCell = firstRow.children.at(-1);
  assert.equal(lastCell.attrs.class, 'alpha-assignment-tile-cell');
  assert.ok(control(context, 'span', '答案の移動'));
  const paperTile = lastCell.find((node) => node.attrs.class === 'alpha-assignment-paper-tile');
  assert.ok(paperTile.find((node) => node.attrs.class === 'alpha-assignment-paper-identity'));
  assert.ok(paperTile.find((node) => node.attrs.class === 'alpha-assignment-paper-status'));
  assert.ok(paperTile.find((node) => node.attrs.class?.split(' ').includes('alpha-assignment-paper-actions')));
  const button = paperTile.find((node) => node.attrs['data-alpha-assignment-swap-row'] === '0');
  assert.equal(button.tag, 'button');
  assert.equal(button.textContent, '⋮⋮');
  assert.equal(button.attrs['aria-label'], 'この答案の移動先を選ぶ');
  assert.ok(button.find((node) => node.attrs.class === 'alpha-assignment-tile-grip'));
  assert.equal(control(context, 'button', '答案を入れ替え'), null);
  await button.fire('click');
  const select = byAttr('data-alpha-assignment-swap-to');
  assert.deepEqual(select.children.map((option) => option.attrs.value), ['', '1', '2']);
  assert.match(select.children.at(-1).textContent, /答案なし/);
  const apply = byAttr('data-alpha-assignment-apply-swap');
  assert.equal(apply.disabled, true);
  select.value = '1';
  await select.fire('change');
  assert.equal(apply.disabled, false);
  await apply.fire('click');

  assert.deepEqual(cohort.rows.map(({ studentId, pages, confirmed }) => [studentId, pageIds(pages), confirmed]), [
    ['student-1', ['b-front', 'b-back'], false], ['student-2', ['a-front', 'a-back'], false],
    ['student-3', [null, null], false], ['student-4', [null, null], false],
  ]);
  assert.deepEqual(first.grades, secondGrades);
  assert.deepEqual(second.grades, firstGrades);
  assert.equal(absent.absent, true);
  assert.equal(session.finished, false);
  assert.equal(byAttr('data-alpha-assignment-swap-to'), null);
  assert.equal(saves, 1);
});

test('deleting a middle small question preserves the common crop and renumbers linked defaults', async (t) => {
  const originalConfirm = globalThis.confirm;
  t.after(() => {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
  });
  const bounds = { x: .125, y: .25, w: .25, h: .125 };
  const small = ['first', 'middle', 'third'].map((id, index) => ({
    id, label: '小問' + (index + 1), points: index + 2, ...bounds, x: .1 + index * .2,
  }));
  const test = { id: 'sample', name: '架空テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'other' }],
    redoProblems: [
      { id: 'other-major', page: 0, label: '表の大問1', ...bounds, subquestions: [{ id: 'other-child', label: '小問1' }] },
      { id: 'target-major', page: 1, label: '裏の大問1', ...bounds, subquestions: small },
    ],
    regions: [
      ...small.map(({ id, label, points }, index) => ({
        id: 'answer-' + id, kind: 'answer', label: index === 0 ? '手入力の表示名' : '裏の大問1 ' + label,
        redoProblemId: 'target-major', redoSubquestionId: id, page: 1, points, ...bounds, y: .2 + index * .1,
      })),
      { id: 'other-answer', kind: 'answer', page: 0, label: '別の大問', points: 1,
        redoProblemId: 'other-major', redoSubquestionId: 'other-child', ...bounds },
    ] };
  const context = viewContext({ templates: [test], sessions: [] });
  renderTemplate(context, test.id);
  await openQuestionRegistration(context);
  const lookup = (name, value) => context.root.find((node) => node.attrs[name] === value);
  await lookup('data-alpha-redo-target', 'problem').fire('click');
  await control(context, 'button', '小問数を設定').fire('click');
  const otherCount = fieldInput(context, '表の大問1の小問数');
  otherCount.valueAsNumber = 2;
  await otherCount.fire('input');

  const removeMiddle = lookup('data-alpha-redo-subquestion-delete', 'middle');
  assert.equal(removeMiddle.textContent, '×');
  let prompt;
  globalThis.confirm = (text) => { prompt = text; return false; };
  await removeMiddle.fire('click');
  assert.match(prompt, /裏の大問2 小問2/);
  assert.match(prompt, /解答欄/);
  assert.equal(lookup('data-alpha-redo-subquestion-delete', 'middle'), removeMiddle);

  const thirdAnswer = context.root.find((node) => node.attrs['data-alpha-redo-target'] === 'answer' &&
    node.attrs['data-alpha-redo-subquestion'] === 'third');
  await thirdAnswer.fire('click');
  globalThis.confirm = () => true;
  await lookup('data-alpha-redo-subquestion-delete', 'middle').fire('click');
  assert.equal(lookup('data-alpha-redo-subquestion-delete', 'middle'), null);
  assert.equal(fieldInput(context, '表の大問1の小問数').value, 2);
  assert.equal(fieldInput(context, '裏の大問2の小問数').value, 2);
  const updatedThird = context.root.find((node) => node.attrs['data-alpha-redo-target'] === 'answer' &&
    node.attrs['data-alpha-redo-subquestion'] === 'third');
  assert.equal(updatedThird.attrs['aria-pressed'], 'true');
  assert.match(updatedThird.attrs['aria-label'], /小問2/);

  await control(context, 'button', '原本を保存').fire('click');
  const [saved] = context.state.templates;
  const { subquestions, ...common } = saved.redoProblems[1];
  assert.deepEqual(common, { id: 'target-major', page: 1, label: '裏の大問1', ...bounds });
  assert.deepEqual(subquestions, [small[0], { ...small[2], label: '小問2' }]);
  assert.deepEqual(saved.redoProblems[0], test.redoProblems[0]);
  assert.deepEqual(saved.regions, [test.regions[0], { ...test.regions[2], label: '裏の大問1 小問2' }, test.regions[3]]);
});

test('deleting the only small question preserves the major and saves a count of zero', async (t) => {
  const originalConfirm = globalThis.confirm;
  t.after(() => {
    if (originalConfirm === undefined) delete globalThis.confirm;
    else globalThis.confirm = originalConfirm;
  });
  globalThis.confirm = () => true;
  const bounds = { x: .125, y: .25, w: .25, h: .125 };
  const template = { id: 'sample', name: '架空テスト', subject: '', grade: '', criteria: [], pages: [originalPage],
    redoProblems: [{ id: 'major', page: 0, label: '表の大問1', ...bounds, subquestions: [{ id: 'only', label: '小問1', ...bounds }] }],
    regions: [{ id: 'answer', kind: 'answer', label: '表の大問1 小問1', page: 0, points: 3,
      redoProblemId: 'major', redoSubquestionId: 'only', ...bounds }] };
  const context = viewContext({ templates: [template], sessions: [] });
  renderTemplate(context, 'sample');
  await openQuestionRegistration(context);
  await context.root.find((node) => node.attrs['data-alpha-redo-target'] === 'answer').fire('click');
  await context.root.find((node) => node.attrs['data-alpha-redo-subquestion-delete'] === 'only').fire('click');
  assert.equal(context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-redo-status')), null);
  await control(context, 'button', '小問数を設定').fire('click');
  assert.equal(fieldInput(context, '表の大問1の小問数').value, 0);
  await control(context, 'button', '原本を保存').fire('click');
  assert.deepEqual(context.state.templates[0].redoProblems, [{ id: 'major', page: 0, label: '表の大問1', ...bounds, subquestions: [] }]);
  assert.deepEqual(context.state.templates[0].regions, []);
});

test('new total score boxes default to the placement page for drag and numeric registration', async () => {
  const template = { id: 'test', name: '両面テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }], regions: [] };
  const context = viewContext({ templates: [template] });
  const total = () => context.root.find((node) => node.attrs['data-alpha-basic-target'] === 'total');
  const scope = () => context.root.find((node) =>
    node.tag === 'label' && node.children[0]?.textContent === '集計するページ')?.find((node) => node.tag === 'select');
  renderTemplate(context, 'test');

  await total().fire('click');
  await drawOnOriginal(context);
  assert.equal(scope().value, '0');

  await context.root.find((node) => node.attrs['data-alpha-placement-page'] === '1').fire('click');
  await total().fire('click');
  await control(context, 'button', '位置を入力して登録').fire('click');
  assert.equal(scope().value, '1');

  await control(context, 'button', '原本を保存').fire('click');
  assert.deepEqual(context.state.templates[0].regions.map(({ kind, page, scope, criterion }) => [kind, page, scope, criterion]),
    [['score', 0, 0, ''], ['score', 1, 1, '']]);
});

test('moving an existing all-page total box displays and keeps its original scope', async () => {
  for (const legacy of [{}, { scope: '' }, { scope: 'all' }]) {
    const total = { id: 'total', kind: 'score', label: '合計点', criterion: '', page: 0, ...legacy,
      x: .1, y: .2, w: .1, h: .1 };
    const template = { id: 'test', name: '両面テスト', subject: '', grade: '', criteria: [],
      pages: [originalPage, { ...originalPage, id: 'back' }], regions: [total] };
    const context = viewContext({ templates: [template] });
    renderTemplate(context, 'test');
    await context.root.find((node) => node.attrs['data-alpha-basic-target'] === 'total').fire('click');
    await drawOnOriginal(context);
    const scope = context.root.find((node) =>
      node.tag === 'label' && node.children[0]?.textContent === '集計するページ')?.find((node) => node.tag === 'select');
    assert.equal(scope.value, '');
    await control(context, 'button', '原本を保存').fire('click');
    assert.deepEqual(context.state.templates[0].regions, [{ ...total, x: .2, y: .25, w: .25, h: .25 }]);
  }
});

test('keeps registration tabs adjacent and one panel visible when activating or navigating them', async () => {
  const context = viewContext({ templates: [] });
  renderTemplate(context, null);
  const tabs = () => context.root.find((node) => node.attrs.role === 'tablist');
  const tab = (name) => control(context, 'button', name);
  const panel = (name) => context.root.find((node) => node.attrs['data-alpha-registration-panel'] === name);
  assert.deepEqual(tabs().children.map((node) => node.textContent), ['基本登録', '問題登録', '＋模範解答登録(任意)']);
  assert.equal(tab('基本登録').attrs['aria-selected'], 'true');
  assert.equal(panel('basic').attrs.hidden, false);
  assert.equal(panel('questions').attrs.hidden, true);
  await tab('基本登録').fire('click');
  assert.equal(panel('basic').attrs.hidden, false);

  await tab('基本登録').fire('keydown', { key: 'ArrowRight' });
  assert.equal(tab('問題登録').attrs['aria-selected'], 'true');
  assert.equal(tab('基本登録').attrs.tabindex, -1);
  assert.equal(panel('basic').attrs.hidden, true);
  assert.equal(panel('questions').attrs.hidden, false);
  assert.equal(panel('questions').find((node) => 'data-alpha-practice-model-pdf' in node.attrs), null);
  await tab('問題登録').fire('keydown', { key: 'ArrowRight' });
  assert.equal(panel('model').attrs.hidden, false);
  assert.equal(panel('questions').attrs.hidden, true);
  assert.ok(panel('model').find((node) => 'data-alpha-practice-model-pdf' in node.attrs));
  await tab('＋模範解答登録(任意)').fire('keydown', { key: 'ArrowRight' });
  assert.equal(tab('基本登録').attrs['aria-selected'], 'true');
});

test('restores each tab’s selected region, original page and zoom with unsaved score settings intact', async () => {
  const test = { id: 'test', name: '両面テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }],
    regions: [], redoProblems: [{ id: 'front', page: 0, label: '表の大問1',
      subquestions: [{ id: 'front-1', label: '小問1' }] }] };
  const context = viewContext({ templates: [test] });
  const find = (attribute, value) => context.root.find((node) =>
    value === undefined ? Object.hasOwn(node.attrs, attribute) : node.attrs[attribute] === value);
  const scope = () => context.root.find((node) =>
    node.tag === 'label' && node.children[0]?.textContent === '集計するページ')?.find((node) => node.tag === 'select');
  renderTemplate(context, 'test');
  await find('data-alpha-placement-page', '1').fire('click');
  await find('data-alpha-basic-target', 'total').fire('click');
  await control(context, 'button', '位置を入力して登録').fire('click');
  scope().value = '';
  await scope().fire('change');

  await control(context, 'button', '問題登録').fire('click');
  assert.ok(control(context, 'h2', '原本 2 / 2 ページ'));
  assert.equal(find('data-alpha-redo-registration-note').textContent,
    '※解き直し課題には、大問と小問の問題が掲載されます。小問を登録する際には必要に応じて解答欄を含めて登録してください');
  await find('data-alpha-redo-target', 'answer').fire('click');
  const zoom = find('data-alpha-preview-zoom');
  zoom.value = '150';
  await zoom.fire('input');
  const viewport = () => context.root.find((node) => node.attrs.class === 'alpha-import-zoom-viewport');
  viewport().scrollLeft = 24;
  viewport().scrollTop = 41;

  await control(context, 'button', '基本登録').fire('click');
  assert.ok(control(context, 'h2', '原本 2 / 2 ページ'));
  assert.equal(find('data-alpha-basic-target', 'total').attrs['aria-pressed'], 'true');
  assert.equal(scope().value, '');

  await control(context, 'button', '問題登録').fire('click');
  assert.ok(control(context, 'h2', '原本 1 / 2 ページ'));
  assert.equal(find('data-alpha-redo-target', 'answer').attrs['aria-pressed'], 'true');
  assert.equal(find('data-alpha-preview-zoom-value').textContent, '150%');
  assert.equal(viewport().scrollLeft, 24);
  assert.equal(viewport().scrollTop, 41);
});

test('keeps unsubmitted question-count values when switching registration tabs', async () => {
  const test = { id: 'test', name: '両面テスト', subject: '', grade: '', criteria: [],
    pages: [originalPage, { ...originalPage, id: 'back' }], regions: [] };
  const context = viewContext({ templates: [test] });
  renderTemplate(context, 'test');
  await control(context, 'button', '問題登録').fire('click');
  await control(context, 'button', '大問数を設定').fire('click');
  const back = fieldInput(context, '裏の大問数');
  back.valueAsNumber = 2;
  await back.fire('input');
  await control(context, 'button', '基本登録').fire('click');
  await control(context, 'button', '問題登録').fire('click');
  assert.equal(fieldInput(context, '裏の大問数').value, 2);
  await control(context, 'button', '大問数を反映').fire('click');
  await control(context, 'button', '原本を保存').fire('click');
  assert.deepEqual(context.state.templates[0].redoProblems.map(({ page }) => page), [1, 1]);
});

test('numbers registered frames and confirms removal of only the selected problem or answer range', async () => {
  const problem = { id: 'major', page: 0, label: '表の大問1', x: .1, y: .12, w: .5, h: .45,
    subquestions: [{ id: 'one', label: '小問1', x: .12, y: .22, w: .38, h: .1 }] };
  const answer = { id: 'a', kind: 'answer', label: '小問1', page: 0, x: .32, y: .25, w: .12, h: .07,
    points: 7, criterion: '知識', redoProblemId: 'major', redoSubquestionId: 'one' };
  const template = { id: 'test', name: '架空のテスト', subject: '', grade: '', criteria: ['知識'], regions: [answer],
    pages: [originalPage], redoProblems: [problem] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const box = (id) => context.root.find((node) => node.attrs['data-alpha-original-range'] === id);
  const badge = (frame) => frame.find((node) => 'data-alpha-range-number' in node.attrs).textContent;
  const remove = (frame) => frame.find((node) => 'data-alpha-remove-range' in node.attrs);
  const selectTarget = (kind) => context.root.find((node) => node.attrs['data-alpha-redo-target'] === kind).fire('click');
  const confirmations = [];
  const previousConfirm = globalThis.confirm;
  let allow = false;
  globalThis.confirm = (message) => { confirmations.push(message); return allow; };
  try {
    renderTemplate(context, template.id);
    await openQuestionRegistration(context);
    await selectTarget('subquestion');
    assert.equal(badge(box('redo-problem-major')), '大問1');
    assert.equal(badge(box('redo-subquestion-one')), '問 1-1');
    assert.equal(badge(box('a')), '答 1-1');
    assert.equal(remove(box('a')), null);
    await remove(box('redo-subquestion-one')).fire('click');
    assert.match(confirmations.at(-1), /大問1 小問1の問題/);
    assert.ok(box('redo-subquestion-one'));
    allow = true;
    await remove(box('redo-subquestion-one')).fire('click');
    assert.equal(box('redo-subquestion-one'), null);
    assert.ok(box('redo-problem-major'));
    assert.ok(box('a'));
    await selectTarget('answer');
    await remove(box('a')).fire('click');
    assert.match(confirmations.at(-1), /大問1 小問1の解答欄/);
    assert.equal(box('a'), null);
    await control(context, 'button', '原本を保存').fire('click');
    const saved = context.state.templates[0];
    assert.deepEqual(saved.regions, []);
    assert.equal(saved.redoProblems[0].w, .5);
    assert.deepEqual(saved.redoProblems[0].subquestions, [{ id: 'one', label: '小問1', points: 7, criterion: '知識' }]);
  } finally {
    globalThis.confirm = previousConfirm;
  }
});

test('scrollbar controls move just the original preview and follow its native scrolling', async () => {
  const template = { id: 'test', name: '架空のテスト', subject: '', grade: '', criteria: [], regions: [],
    pages: [originalPage] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  renderTemplate(context, template.id);
  await openQuestionRegistration(context);
  const viewport = context.root.find((node) => node.attrs.class === 'alpha-import-zoom-viewport');
  const scrollBar = (axis) => context.root.find((node) => node.attrs['data-alpha-preview-scroll'] === axis);
  const horizontal = scrollBar('horizontal');
  const vertical = scrollBar('vertical');
  assert.ok(horizontal && vertical);
  assert.ok(horizontal.hidden && vertical.hidden);
  assert.equal(viewport.find((node) => node === horizontal || node === vertical), null);
  Object.assign(viewport, { clientWidth: 300, clientHeight: 280, scrollWidth: 600, scrollHeight: 520, scrollLeft: 0, scrollTop: 0 });
  await viewport.fire('scroll');
  assert.equal(horizontal.max, '300');
  assert.equal(vertical.max, '240');
  assert.equal(horizontal.hidden, false);
  assert.equal(vertical.hidden, false);
  horizontal.value = '120';
  vertical.value = '90';
  await horizontal.fire('input');
  await vertical.fire('input');
  assert.equal(viewport.scrollLeft, 120);
  assert.equal(viewport.scrollTop, 90);
  viewport.scrollLeft = 82;
  await viewport.fire('scroll');
  assert.equal(horizontal.value, '82');
  assert.equal(context.state.templates[0].regions.length, 0);
});

test('moves a registered answer rectangle by its handle while keeping the same size and settings', async () => {
  const answer = { id: 'a', kind: 'answer', label: '問1', page: 0, x: .2, y: .3, w: .12, h: .07,
    points: 7, criterion: '知識', practiceModelRegion: { page: 0, x: .25, y: .35, w: .11, h: .09 } };
  const teacherPage = { ...originalPage, id: 'model' };
  const template = { id: 'test', name: '架空のテスト', subject: '', grade: '', criteria: ['知識'], regions: [answer],
    pages: [originalPage], practiceModelPages: [teacherPage] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  renderTemplate(context, template.id);
  await openQuestionRegistration(context);
  await control(context, 'button', '問1 · 採点する解答欄').fire('click');
  const frame = context.root.find((node) => node.attrs['data-alpha-original-range'] === 'a');
  const handle = frame.find((node) => 'data-alpha-move-range' in node.attrs);
  assert.ok(handle);
  const stage = context.root.find((node) => node.attrs.class?.includes('alpha-import-original-preview'));
  stage.getBoundingClientRect = () => ({ left: -40, top: -75, width: 500, height: 400 });
  handle.setPointerCapture = () => {};
  const pointer = { pointerId: 1, button: 0, stopPropagation() {} };
  await handle.fire('pointerdown', { ...pointer, clientX: 120, clientY: 73 });
  await handle.fire('pointermove', { ...pointer, clientX: 170, clientY: 113 });
  assert.ok(Math.abs(Number.parseFloat(frame.style.left) - 30) < 1e-8);
  assert.equal(frame.style.width, '12%');
  await handle.fire('pointerup', { ...pointer, clientX: 170, clientY: 113 });
  await control(context, 'button', '原本を保存').fire('click');
  const [saved] = context.state.templates[0].regions;
  assert.ok(Math.abs(saved.x - .3) < 1e-8);
  assert.ok(Math.abs(saved.y - .4) < 1e-8);
  assert.deepEqual({ ...saved, x: .2, y: .3 }, answer);
});

test('duplicates a free answer frame without copying an answer, model crop or link', async () => {
  const region = { id: 'source', kind: 'answer', label: '問1', page: 0, x: .2, y: .25, w: .12, h: .07,
    points: 8, answer: '原本の手本', criterion: '', practiceModelRegion: { page: 0, x: .6, y: .5, w: .1, h: .1 } };
  const template = { id: 'source', name: '架空のテスト', subject: '', grade: '', criteria: [], regions: [region], pages: [originalPage] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  renderTemplate(context, template.id);
  await openQuestionRegistration(context);
  await control(context, 'button', '問1 · 採点する解答欄').fire('click');
  const duplicate = control(context, 'button', '同じ大きさの枠を複製');
  assert.ok(duplicate);
  await duplicate.fire('click');
  assert.ok(context.root.find(node => 'data-alpha-range-duplicate' in node.attrs));
  await control(context, 'button', 'この位置で登録').fire('click');
  await control(context, 'button', '原本を保存').fire('click');
  const [source, copied] = context.state.templates[0].regions;
  assert.deepEqual(source, region);
  assert.notEqual(copied.id, source.id);
  assert.deepEqual([copied.page, copied.w, copied.h], [0, source.w, source.h]);
  assert.notEqual(copied.x, source.x);
  assert.equal(copied.answer, '');
  assert.equal(copied.points, 1);
  assert.equal(copied.practiceModelRegion, undefined);
});

test('reuses a structured answer frame size for the next empty slot without overwriting its rubric', async () => {
  const problem = { id: 'major', page: 0, label: '大問1',
    subquestions: [{ id: 'one', label: '小問1', points: 2 }, { id: 'two', label: '小問2', points: 5 }] };
  const first = { id: 'first', kind: 'answer', label: '小問1', page: 0, x: .2, y: .25, w: .12, h: .07,
    points: 2, answer: '原本の手本', criterion: '', redoProblemId: 'major', redoSubquestionId: 'one' };
  const template = { id: 'test', name: '架空のテスト', subject: '', grade: '', criteria: [], regions: [first],
    pages: [originalPage], redoProblems: [problem] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  renderTemplate(context, template.id);
  await openQuestionRegistration(context);
  await context.root.find(node=>node.attrs['data-alpha-redo-target']==='answer' && node.attrs['data-alpha-redo-subquestion']==='one').fire('click');
  await control(context, 'button', '同じ大きさの枠を複製').fire('click');
  await control(context, 'button', 'この位置で登録').fire('click');
  await control(context, 'button', '原本を保存').fire('click');
  const [source, copied] = context.state.templates[0].regions;
  assert.equal(source.redoSubquestionId, 'one');
  assert.equal(copied.redoSubquestionId, 'two');
  assert.equal(copied.redoProblemId, 'major');
  assert.deepEqual([copied.w, copied.h, copied.points, copied.answer], [first.w, first.h, 5, '']);
});
