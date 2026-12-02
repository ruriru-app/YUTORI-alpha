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
    return await this.handlers[name]?.({ preventDefault() {}, ...args });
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
const fileInput = (context) => context.root.find((node) => node.tag === 'input' && node.attrs.type === 'file');
const originalPage = { id: 'page', width: 840, height: 1188, mmWidth: 210, mmHeight: 297, dataUrl: 'data:image/png;base64,AA==' };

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

test('imports a class PDF and sends tentative roster assignments to review', async () => {
  const template = { id: 'template-1', name: '単元テスト', subject: '国語', grade: '5年', criteria: [], regions: [], pages: [originalPage] };
  const context = viewContext({ templates: [template], classes: [schoolClass([2, 1])], sessions: [] });
  renderNewSession(context, 'template-1');
  const file = fileInput(context);
  file.files = [{ name: '答案.pdf', pages: [originalPage] }];
  await file.fire('change');
  await control(context, 'button', '答案PDFを読み込む').fire('click');
  const [session] = context.state.sessions;
  assert.equal(session.grade, '5年');
  assert.deepEqual(session.cohorts[0].rows.map(({ no, pages, confirmed }) => [no, pages[0]?.sourcePage ?? null, confirmed]), [
    [1, 1, false], [2, null, false],
  ]);
  assert.deepEqual(context.destination, { view: 'assign', args: { sessionId: session.id, classId: 'class-1' } });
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
  const modelFile = context.root.find((node) => node.tag === 'input' && 'data-alpha-practice-model-pdf' in node.attrs);
  assert.ok(modelFile);
  modelFile.files = [{ name: '模範解答.pdf', pages: [first, second] }];
  await modelFile.fire('change');
  assert.match(context.root.textContent, /模範解答PDF 2ページ登録済み/);
  await control(context, 'button', '問1 · 採点する解答欄').fire('click');
  assert.ok(context.root.find((node) => 'data-alpha-practice-model-preview' in node.attrs));
  assert.deepEqual(crops.at(-1), { id: 'teacher-first', rect: { page: 0, x: .2, y: .25, w: .15, h: .2 } });
  const modelPageField = context.root.find((node) =>
    node.tag === 'label' && node.textContent.startsWith('模範解答のページ')).find((node) => node.tag === 'select');
  modelPageField.value = '1';
  await modelPageField.fire('change');
  const left = fieldInput(context, 'お手本の左（%）');
  left.valueAsNumber = 38;
  await left.fire('change');
  await control(context, 'button', '原本を保存').fire('click');
  const saved = context.state.templates[0];
  assert.deepEqual(saved.practiceModelPages, [first, second]);
  assert.deepEqual(saved.regions[0].practiceModelRegion, { page: 1, x: .38, y: .25, w: .15, h: .2 });
  const session = createSession('session', saved, {}, []);
  saved.practiceModelPages[1].id = 'changed';
  assert.equal(flow.practiceModelSource(session.template, session.template.regions[0]).page.id, 'teacher-second');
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
  const modelFile = context.root.find((node) => node.tag === 'input' && 'data-alpha-practice-model-pdf' in node.attrs);
  modelFile.files = [{ name: '訂正した模範解答.pdf', pages: [replacement] }];
  await modelFile.fire('change');
  await control(context, 'button', '原本を保存').fire('click');
  const [saved] = context.state.templates;
  assert.deepEqual(saved.practiceModelPages, [replacement]);
  assert.equal(saved.regions[0].practiceModelRegion, null);
  assert.equal(flow.practiceModelSource(saved, saved.regions[0]), null);
});

test('setup creates numbered front and back slots and advances from a crop to a linked answer then the next page', async () => {
  const template = { id: 'source', name: '架空テスト', subject: '', grade: '', criteria: [], regions: [],
    pages: [originalPage, { ...originalPage, id: 'back' }] };
  const context = viewContext({ templates: [template], classes: [], sessions: [] });
  const click = (label) => control(context, 'button', label).fire('click');
  const status = () => context.root.find((node) => Object.hasOwn(node.attrs, 'data-alpha-redo-status'))?.textContent;
  const setCount = async (label, value) => {
    const field = fieldInput(context, label);
    field.valueAsNumber = value;
    await field.fire('input');
  };
  renderTemplate(context, 'source');
  await click('設問数を設定');
  await setCount('表の設問数', 1);
  await setCount('裏の設問数', 1);
  await click('設問数を反映');

  assert.equal(status(), '表の問1の問題範囲を指定してください。');
  await click('問題の位置を入力');
  assert.equal(status(), '表の問1の解答欄を指定してください。');
  await click('解答欄の位置を入力');
  assert.equal(status(), '裏の問1の問題範囲を指定してください。');
  await click('問題の位置を入力');
  await click('解答欄の位置を入力');
  assert.equal(status(), 'すべての設問に問題範囲と解答欄を登録しました。');

  const chooser = context.root.find((node) => Boolean(node.attrs['data-alpha-redo-select']));
  chooser.value = chooser.children.find((option) => option.textContent.startsWith('表の問1')).attrs.value;
  await chooser.fire('change');
  await click('解答欄を追加');
  await click('解答欄の位置を入力');
  await click('通常の範囲登録に戻る');
  await click('位置を入力して追加');
  await click('原本を保存');

  const saved = context.state.templates[0];
  assert.deepEqual(saved.redoProblems.map(({ label, page, x, y, w, h }) => [label, page, x, y, w, h]), [
    ['表の問1', 0, .1, .1, .25, .08], ['裏の問1', 1, .1, .1, .25, .08],
  ]);
  assert.deepEqual(saved.regions.map(({ redoProblemId, page }) => [redoProblemId, page]), [
    [saved.redoProblems[0].id, 0], [saved.redoProblems[1].id, 1], [saved.redoProblems[0].id, 0], [undefined, 0],
  ]);
  assert.equal(createSession('finished', saved, {}, []).template.redoProblems[0].id, saved.redoProblems[0].id);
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
    [first.id, '表の問1', 0], [third.id, '裏の問1', 1], ['problem-4', '裏の問2', 1],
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