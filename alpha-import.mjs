import './assets/yutori-assessment-context.js';
import { questionRegions } from './alpha-grading.mjs';
import { planOriginalScoreSettings, scoreScopePageIndex } from './alpha-score-settings.mjs';

const regionKinds = [
  ['answer', '採点する解答欄'],
  ['identity', 'クラス・番号・名前'],
  ['score', '得点欄'],
  ['stats', '統計の印字欄'],
  ['model', '模範解答の印字欄'],
];

const paperSizes = [
  ['A3', 297, 420], ['A4', 210, 297], ['A5', 148, 210],
  ['B4', 257, 364], ['B5', 182, 257], ['Letter', 216, 279],
];

const rosterCollator = new Intl.Collator('ja', { numeric: true });

const hasPaper = (pages) => pages.some(Boolean);
const emptyPaper = (pageCount) => Array(pageCount).fill(null);
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const normalizeRotation = (degrees) => ((degrees % 360) + 360) % 360;
const hasGradeContent = (grade) => ['ok', 'ng', 'partial'].includes(grade?.mark)
  || (Array.isArray(grade?.notes) && grade.notes.length > 0);
const hasGrades = (row) => Object.values(row.grades ?? {}).some(hasGradeContent);
const pageCountFor = (cohort) => cohort.pageCount ?? cohort.rows[0]?.pages.length ?? cohort.unassigned[0]?.length ?? 1;

export function lateEligibleRows(cohort) {
  return (cohort?.rows ?? []).filter((row) => row.absent && !hasPaper(row.pages) && !hasGrades(row));
}

export function groupScanPages(scans, pageCount) {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new RangeError('ページ数は1以上で指定してください。');

  const groups = [];
  for (let start = 0; start < scans.length; start += pageCount) {
    groups.push(Array.from({ length: pageCount }, (_, offset) => scans[start + offset] ?? null));
  }
  return groups;
}

export function createCohort(schoolClass, papers, pageCount) {
  const students = [...schoolClass.students].sort((a, b) => rosterCollator.compare(String(a.no), String(b.no)));
  return {
    classId: schoolClass.id,
    school: schoolClass.school,
    name: schoolClass.name,
    grade: schoolClass.grade,
    pageCount,
    rows: students.map((student, index) => ({
      studentId: student.id, no: student.no, name: student.name, absent: false,
      ...(typeof student.nameKana === 'string' ? { nameKana: student.nameKana } : {}),
      confirmed: false, pages: papers[index] ?? emptyPaper(pageCount), grades: {},
    })),
    unassigned: papers.slice(students.length),
  };
}

export function createSession(id, template, context, cohorts, createdAt = new Date().toISOString()) {
  return {
    id,
    name: template.name,
    template: structuredClone(template),
    year: context.year,
    term: context.term,
    ...(context.termSource ? { termSource: context.termSource } : {}),
    subject: context.subject,
    grade: context.grade,
    cohorts,
    partial: {},
    createdAt,
  };
}

function poolPaper(cohort, index) {
  const pages = cohort.unassigned[index];
  return pages ? { pages, grades: cohort.unassignedGrades?.[index] ?? {} } : null;
}

function writePool(cohort, papers) {
  cohort.unassigned = papers.map(({ pages }) => pages);
  cohort.unassignedGrades = papers.map(({ grades }) => grades);
}

function currentPool(cohort) {
  return cohort.unassigned.map((_, index) => poolPaper(cohort, index));
}

export function setRowAbsence(cohort, index, absent) {
  const row = cohort.rows[index];
  if (!row || row.absent === absent || hasGrades(row)) return false;

  const available = cohort.rows.slice(index).filter((candidate) =>
    candidate === row || (!candidate.absent && !candidate.confirmed && !hasGrades(candidate)));
  const papers = available.filter((candidate) => hasPaper(candidate.pages))
    .map(({ pages, grades }) => ({ pages, grades })).concat(currentPool(cohort));

  row.absent = absent;
  row.confirmed = false;
  for (const candidate of available) {
    const paper = candidate.absent ? null : papers.shift();
    candidate.pages = paper?.pages ?? emptyPaper(pageCountFor(cohort));
    candidate.grades = paper?.grades ?? {};
  }
  writePool(cohort, papers);
  return true;
}

export function reassignPaper(cohort, from, to) {
  const sourceRow = cohort.rows[from.row];
  const targetRow = cohort.rows[to.row];
  const source = sourceRow ? { pages: sourceRow.pages, grades: sourceRow.grades } : poolPaper(cohort, from.pool);
  if (!source || !hasPaper(source.pages) || sourceRow?.absent || targetRow?.absent || (sourceRow && sourceRow === targetRow)) return false;
  if (to.pool != null || (to.row != null && !targetRow) || (!targetRow && !sourceRow)) return false;

  const papers = currentPool(cohort);
  if (sourceRow) {
    sourceRow.pages = targetRow?.pages ?? emptyPaper(pageCountFor(cohort));
    sourceRow.grades = targetRow?.grades ?? {};
    sourceRow.confirmed = false;
  }
  if (targetRow) {
    const previous = { pages: targetRow.pages, grades: targetRow.grades };
    targetRow.pages = source.pages;
    targetRow.grades = source.grades;
    targetRow.confirmed = false;
    if (!sourceRow) papers.splice(from.pool, 1, ...(hasPaper(previous.pages) ? [previous] : []));
  } else {
    papers.push(source);
  }

  writePool(cohort, papers);
  return true;
}

export function applyPageCorrection(record, slot, after, regions, reprojectPoint) {
  const before = record.pages[slot];
  if (!before) return false;

  for (const { id, kind, page } of regions) {
    const grade = record.grades?.[id];
    if (kind !== 'answer' || page !== slot || !grade?.notes?.length) continue;
    const notes = grade.notes.map((note) => {
      const start = reprojectPoint(before, after, note.x, note.y);
      if (note.kind !== 'line') return { ...note, ...start };
      const end = reprojectPoint(before, after, note.x2, note.y2);
      return { ...note, ...start, x2: end.x, y2: end.y };
    });
    record.grades[id] = { ...grade, notes };
  }
  record.pages[slot] = after;
  return true;
}

function readAssignment(cohort, location) {
  if (location.row != null) return cohort.rows[location.row];
  if (location.pool != null) return poolPaper(cohort, location.pool);
  return { pages: emptyPaper(pageCountFor(cohort)), grades: {} };
}

function clearPageGrades(record, slot, regions) {
  for (const region of regions) {
    if (region.kind === 'answer' && region.page === slot && record.grades) delete record.grades[region.id];
  }
  if ('confirmed' in record) record.confirmed = false;
}

export function exchangeScanPages(cohort, from, to, regions) {
  if (from.row == null && from.pool == null) return false;
  const source = readAssignment(cohort, from);
  const target = readAssignment(cohort, to);
  const count = pageCountFor(cohort);
  const samePaper = from.row === to.row && from.pool === to.pool;
  const validSlot = (slot) => Number.isInteger(slot) && slot >= 0 && slot < count;
  if (!source || !target || source.absent || target.absent || !validSlot(from.slot) || !validSlot(to.slot)) return false;
  if (samePaper && from.slot === to.slot) return false;

  const first = source.pages[from.slot] ?? null;
  const second = target.pages[to.slot] ?? null;
  if (!first && !second) return false;

  source.pages[from.slot] = second;
  target.pages[to.slot] = first;
  clearPageGrades(source, from.slot, regions);
  clearPageGrades(target, to.slot, regions);

  const papers = currentPool(cohort).filter((paper) => hasPaper(paper.pages));
  if (to.row == null && to.pool == null && hasPaper(target.pages)) papers.push(target);
  writePool(cohort, papers);
  return true;
}

export function validPageRect(pages, rect) {
  return Number.isInteger(rect?.page) && Boolean(pages[rect.page])
    && ['x', 'y', 'w', 'h'].every((key) => Number.isFinite(rect[key]))
    && rect.x >= 0 && rect.y >= 0 && rect.w >= .004 && rect.h >= .004
    && rect.x + rect.w <= 1.0000001 && rect.y + rect.h <= 1.0000001;
}

export function practiceModelSource(template, question) {
  if (question?.kind !== 'answer') return null;
  const pages = Array.isArray(template?.practiceModelPages) ? template.practiceModelPages : [];
  const cutout = Object.hasOwn(question, 'practiceModelRegion') ? question.practiceModelRegion : question;
  if (!validPageRect(pages, cutout)) return null;
  const { page, x, y, w, h } = cutout;
  return { page: pages[page], rect: { page, x, y, w, h } };
}

function replacePracticeModelPages(template, pages) {
  if (pages.length) template.practiceModelPages = pages;
  else delete template.practiceModelPages;
  for (const region of template.regions) {
    if (!pages.length) delete region.practiceModelRegion;
    else if (Object.hasOwn(region, 'practiceModelRegion') && !validPageRect(pages, region.practiceModelRegion)) {
      region.practiceModelRegion = null;
    }
  }
}

function rememberPracticeModelRegions(template) {
  if (!template.practiceModelPages?.length) return;
  for (const region of template.regions) {
    if (region.kind !== 'answer' || Object.hasOwn(region, 'practiceModelRegion')) continue;
    region.practiceModelRegion = practiceModelSource(template, region)?.rect ?? null;
  }
}

function setBoxCoordinate(rect, key, value) {
  const limits = { x: [0, 1 - rect.w], y: [0, 1 - rect.h], w: [.004, 1 - rect.x], h: [.004, 1 - rect.y] };
  rect[key] = clamp(value / 100, ...limits[key]);
}

const starterCriteria = ['観点１', '観点２', '観点３'];
const redoCountLimit = 200;

function templateCriterionOptions(template) {
  return [...new Set((template.criterionOptions ?? template.criteria ?? []).filter(Boolean))];
}

function criterionChoicesFor(template, initial) {
  return [['', initial], ...templateCriterionOptions(template).map((criterion) => [criterion, criterion])];
}

function syncTemplateCriterionList(template) {
  if (!template.criterionOptions) return;
  const used = new Set(template.regions.filter(({ kind }) => kind === 'answer').map(({ criterion }) => criterion));
  template.criteria = templateCriterionOptions(template).filter((criterion) => used.has(criterion));
}
const redoProblems = (template) => template.redoProblems ?? [];
const redoSubquestions = (problem) => problem.subquestions ?? [];
const redoPageName = (page) => ['表', '裏'][page] ?? (page + 1) + 'ページ目';
const redoProblemLabel = (page, number, prefix = '大問') => redoPageName(page) + 'の' + prefix + number;
const redoDisplayLabel = (problem) => problem.label.replace(/^(表|裏|\d+ページ目)の問(\d+)$/, '$1の大問$2');
const validRedoCount = (count) => Number.isInteger(count) && count >= 0 && count <= redoCountLimit;

function redoDisplayNumber(template, problem) {
  const problems = redoProblems(template);
  const preceding = problems.filter(({ page }) => page < problem.page).length;
  const local = problems.filter(({ page }) => page === problem.page).indexOf(problem);
  return preceding + local + 1;
}

const redoRegistrationLabel = (template, problem) => redoProblemLabel(problem.page, redoDisplayNumber(template, problem));

function linkedRedoAnswers(template, problem) {
  return template.regions.filter(({ kind, redoProblemId }) => kind === 'answer' && redoProblemId === problem.id);
}

const redoAnswerLabel = (problem, subquestionLabel) => redoDisplayLabel(problem) + ' ' + subquestionLabel;

function removeRedoSubquestion(template, problem, position) {
  const [removed] = problem.subquestions.splice(position, 1);
  const next = problem.subquestions[position];
  // Keep later answers attached to the same prompt if its original row is deleted.
  if (next?.usePreviousPrompt && !removed.usePreviousPrompt) {
    delete next.usePreviousPrompt;
    if (redoSubquestionPlaced(template, problem, removed)) {
      const { x, y, w, h } = removed;
      Object.assign(next, { x, y, w, h });
    }
  }
  const answers = linkedRedoAnswers(template, problem);
  const deletedAnswers = new Set(answers.filter((answer) => answer.redoSubquestionId === removed.id));
  template.regions = template.regions.filter((region) => !deletedAnswers.has(region));

  const renumbered = new Map();
  problem.subquestions.slice(position).forEach((slot, offset) => {
    renumbered.set(slot.id, { previous: slot.label, slot });
    slot.label = '小問' + (position + offset + 1);
  });
  for (const answer of answers) {
    const renamed = renumbered.get(answer.redoSubquestionId);
    if (!renamed) continue;
    const { previous, slot } = renamed;
    const legacyNumber = /^小問(\d+)$/.exec(previous)?.[1];
    if (answer.label === redoAnswerLabel(problem, previous) ||
      (legacyNumber && answer.label === problem.label + '（解答' + legacyNumber + '）')) {
      answer.label = redoAnswerLabel(problem, slot.label);
    }
  }
  return deletedAnswers;
}

function redoAnswerFor(template, problem, subquestion) {
  return linkedRedoAnswers(template, problem).find(({ redoSubquestionId }) => redoSubquestionId === subquestion.id);
}

function redoSlotForRegion(template, region) {
  const problem = redoProblems(template).find(({ id }) => id === region.redoProblemId);
  const subquestion = problem && redoSubquestions(problem).find(({ id }) => id === region.redoSubquestionId);
  return subquestion ? { problem, subquestion } : null;
}

export function redoPromptSlot(pages, problem, index) {
  const slots = redoSubquestions(problem);
  while (index >= 0 && slots[index]?.usePreviousPrompt) index--;
  const slot = slots[index];
  return slot && validPageRect(pages, { ...slot, page: problem.page }) ? slot : null;
}

export function practicePromptSource(template, question) {
  if (question?.kind !== 'answer' || !Array.isArray(template?.pages)) return null;
  const linked = redoSlotForRegion(template, question);
  if (!linked) return null;
  const { problem, subquestion } = linked;
  const slot = redoPromptSlot(template.pages, problem, redoSubquestions(problem).indexOf(subquestion));
  if (!slot) return null;
  const { x, y, w, h } = slot;
  return { page: template.pages[problem.page], rect: { page: problem.page, x, y, w, h } };
}

export function directAnswerEntries(template) {
  const entries = questionRegions(template).map((question, index) => {
    const linked = redoSlotForRegion(template, question);
    if (linked) {
      const { problem, subquestion } = linked;
      return {
        question, label: redoRegistrationLabel(template, problem) + ' ' + subquestion.label,
        major: redoDisplayNumber(template, problem), minor: redoSubquestions(problem).indexOf(subquestion),
      };
    }
    const number = '問' + (index + 1);
    const custom = question.label && question.label !== number && question.label !== String(index + 1) ? question.label : '';
    return {
      question, label: custom ? number + ' · ' + custom : number,
      major: Number.MAX_SAFE_INTEGER, minor: index,
    };
  });
  return entries.sort((a, b) => a.major - b.major || a.minor - b.minor)
    .map(({ question, label }) => ({ question, label }));
}

function redoCriterionChoice(problem, subquestion, answer) {
  if (subquestion.criterion != null) return subquestion.criterion;
  return problem.criterion == null ? answer?.criterion ?? '' : '';
}

function effectiveRedoCriterion(problem, subquestion, answer) {
  return redoCriterionChoice(problem, subquestion, answer) || problem.criterion || '';
}

const redoPoints = (subquestion, answer) => subquestion.points ?? answer?.points ?? 1;
const redoInheritLabel = (problem) => (problem.criterion || '未設定') + '（大問）';

function setRedoSubquestionCriterion(problem, subquestion, answer, criterion) {
  subquestion.criterion = criterion;
  if (answer) answer.criterion = effectiveRedoCriterion(problem, subquestion);
}

function setRedoMajorCriterion(template, problem, criterion) {
  const answers = linkedRedoAnswers(template, problem);
  if (problem.criterion == null) {
    for (const answer of answers) {
      const slot = redoSubquestions(problem).find(({ id }) => id === answer.redoSubquestionId);
      if (slot && slot.criterion == null && answer.criterion) slot.criterion = answer.criterion;
    }
  }
  problem.criterion = criterion;
  for (const answer of answers) {
    const slot = redoSubquestions(problem).find(({ id }) => id === answer.redoSubquestionId);
    if (slot) answer.criterion = effectiveRedoCriterion(problem, slot);
  }
}

function replaceTemplateCriterion(template, previous, next) {
  if (!previous || previous === next) return;
  for (const problem of redoProblems(template)) {
    if (problem.criterion === previous) problem.criterion = next;
    for (const slot of redoSubquestions(problem)) {
      if (slot.criterion === previous) slot.criterion = next;
    }
  }
  for (const region of template.regions) {
    if (region.criterion === previous) region.criterion = next;
    const linked = region.kind === 'answer' && redoSlotForRegion(template, region);
    if (linked) region.criterion = effectiveRedoCriterion(linked.problem, linked.subquestion, region);
  }
}

function saveLinkedRubric(template, region) {
  const linked = redoSlotForRegion(template, region);
  if (!linked) return;
  const { problem, subquestion } = linked;
  subquestion.points ??= redoPoints(subquestion, region);
  subquestion.criterion ??= redoCriterionChoice(problem, subquestion, region);
}

function redoSubquestionPlaced(template, problem, subquestion) {
  return validPageRect(template.pages, { ...subquestion, page: problem.page });
}

function migrateRedoSubquestions(template, uid) {
  for (const problem of redoProblems(template)) {
    const answers = linkedRedoAnswers(template, problem);
    if (!answers.length) continue;
    const slots = problem.subquestions ??= [];
    const mapped = new Set();
    for (const region of answers) {
      let id = region.redoSubquestionId;
      if (!id || mapped.has(id) || !slots.some((slot) => slot.id === id)) {
        id = 'sub-' + region.id;
        if (slots.some((slot) => slot.id === id)) id = 'sub-' + uid();
        slots.push({ id, label: '小問' + (slots.length + 1) });
        region.redoSubquestionId = id;
      }
      mapped.add(id);
    }
  }
}

export function setRedoProblemCounts(template, counts, uid) {
  if (counts.length !== template.pages.length || !counts.every(validRedoCount)) return false;
  const slotsByPage = template.pages.map((_, page) => redoProblems(template).filter((problem) => problem.page === page));
  if (slotsByPage.some((slots, page) => slots.slice(counts[page]).some((problem) =>
    problem.criterion || validPageRect(template.pages, problem) || linkedRedoAnswers(template, problem).length ||
    redoSubquestions(problem).some((slot) => slot.usePreviousPrompt || slot.criterion || redoPoints(slot) !== 1 ||
      redoSubquestionPlaced(template, problem, slot))))) return false;
  template.redoProblems = slotsByPage.flatMap((slots, page) => Array.from({ length: counts[page] }, (_, index) =>
    slots[index] ?? { id: uid(), page, label: redoProblemLabel(page, index + 1) }));
  return true;
}

export function setRedoSubquestionCounts(template, counts, uid) {
  const problems = redoProblems(template);
  if (counts.length !== problems.length || !counts.every(validRedoCount)) return false;
  if (problems.some((problem, index) => {
    const linked = new Set(linkedRedoAnswers(template, problem).map(({ redoSubquestionId }) => redoSubquestionId));
    return redoSubquestions(problem).slice(counts[index]).some((slot) =>
      linked.has(slot.id) || slot.usePreviousPrompt || slot.criterion || redoPoints(slot) !== 1 || redoSubquestionPlaced(template, problem, slot));
  })) return false;
  problems.forEach((problem, index) => {
    const slots = redoSubquestions(problem);
    problem.subquestions = Array.from({ length: counts[index] }, (_, number) =>
      slots[number] ?? { id: uid(), label: '小問' + (number + 1) });
  });
  return true;
}

function orderRedoProblems(template) {
  if (!template.redoProblems?.length) return;
  template.redoProblems.sort((first, second) => first.page - second.page);
  const counts = new Map();
  for (const problem of template.redoProblems) {
    const number = (counts.get(problem.page) ?? 0) + 1;
    counts.set(problem.page, number);
    const previous = problem.label;
    const prefix = previous?.match(/^(表|裏|\d+ページ目)の(大?問)\d+$/)?.[2];
    if (!prefix) continue;
    const next = redoProblemLabel(problem.page, number, prefix);
    if (previous === next) continue;
    problem.label = next;
    for (const region of template.regions) {
      if (region.redoProblemId !== problem.id || !region.label?.startsWith(previous)) continue;
      const suffix = region.label.slice(previous.length);
      if (!suffix || /^(（解答\d+）| 小問\d+)$/.test(suffix)) region.label = next + suffix;
    }
  }
}

export function moveTemplatePage(template, from, to) {
  if (from === to || !template.pages[from] || !template.pages[to]) return false;
  rememberPracticeModelRegions(template);
  const originalOrder = [...template.pages];
  const [page] = template.pages.splice(from, 1);
  template.pages.splice(to, 0, page);
  for (const region of template.regions) {
    region.page = template.pages.indexOf(originalOrder[region.page]);
    const scope = scoreScopePageIndex(region.scope);
    if (scope !== null) region.scope = template.pages.indexOf(originalOrder[scope]);
  }
  for (const problem of redoProblems(template)) problem.page = template.pages.indexOf(originalOrder[problem.page]);
  orderRedoProblems(template);
  return true;
}

export function moveAnswerRegion(regions, id, direction) {
  if (![-1, 1].includes(direction)) return false;
  const answerIndexes = regions.flatMap((region, index) => region.kind === 'answer' ? [index] : []);
  const current = answerIndexes.findIndex((index) => regions[index].id === id);
  const neighbour = answerIndexes[current + direction];
  if (current === -1 || neighbour == null) return false;
  const index = answerIndexes[current];
  [regions[index], regions[neighbour]] = [regions[neighbour], regions[index]];
  return true;
}

export function rotateTemplatePage(template, pageIndex, degrees) {
  const page = template.pages[pageIndex];
  if (!page || ![90, -90].includes(degrees)) return false;
  rememberPracticeModelRegions(template);
  page.rotation = normalizeRotation((page.rotation ?? 0) + degrees);
  const placedPrompts = redoProblems(template).filter((problem) => problem.page === pageIndex).flatMap((problem) => [
    ...(validPageRect(template.pages, problem) ? [problem] : []),
    ...redoSubquestions(problem).filter((slot) => redoSubquestionPlaced(template, problem, slot)),
  ]);
  for (const region of [...template.regions.filter(({ page }) => page === pageIndex), ...placedPrompts]) {
    const { x, y, w, h } = region;
    region.x = degrees > 0 ? clamp(1 - y - h) : y;
    region.y = degrees < 0 ? clamp(1 - x - w) : x;
    region.w = h;
    region.h = w;
  }
  return true;
}

export function rectBetween(first, second) {
  const x = clamp(Math.min(first.x, second.x));
  const y = clamp(Math.min(first.y, second.y));
  return {
    x, y,
    w: clamp(Math.max(first.x, second.x)) - x,
    h: clamp(Math.max(first.y, second.y)) - y,
  };
}

export const termOptions = Object.freeze(['1学期', '2学期', '3学期', '前期', '後期']);

export function gradingTermLabel(term) {
  const label = globalThis.YutoriAssessmentContext.TERMS.find(item => item.value === term)?.label ?? term;
  return typeof label === 'string' ? label.normalize('NFKC').trim() : '';
}

export function sessionsWithOriginalTerms(templates, sessions) {
  const originals = new Map(templates.map(template => [template.id, gradingTermLabel(template.term)]));
  let updated;
  sessions.forEach((session, index) => {
    const term = originals.get(session.template.id);
    if (!termOptions.includes(term) || session.termSource === 'manual') return;
    const assigned = gradingTermLabel(session.term);
    const recorded = gradingTermLabel(session.template.term);
    // Older records had no source marker. An unset original started at 1学期.
    const inherits = session.termSource === 'original' || !assigned || assigned === (recorded || termOptions[0]);
    if (!inherits || (assigned === term && recorded === term)) return;
    updated ??= sessions.slice();
    updated[index] = { ...session, term, termSource: 'original', template: { ...session.template, term } };
  });
  return updated ?? sessions;
}

const regionLabel = (region) => region.label || regionKinds.find(([kind]) => kind === region.kind)?.[1] || '範囲';
const formatMm = (number) => Number(Number(number).toFixed(1));
const withPreview = (ctx, page, options, host, label) => {
  ctx.media.canvas(page, options).then((image) => {
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', label);
    host.replaceChildren(image);
  }).catch(() => { host.textContent = '画像を表示できませんでした。'; });
};

function action(ctx, label, handler, className = '') {
  const button = ctx.el('button', { type: 'button', class: className }, label);
  button.addEventListener('click', handler);
  return button;
}

function input(ctx, label, value, onInput, attrs = {}, event = attrs.type === 'file' ? 'change' : 'input') {
  const control = ctx.el('input', attrs);
  if (attrs.type !== 'file') control.value = value ?? '';
  control.addEventListener(event, () => onInput(control));
  return ctx.el('label', { class: 'field' }, ctx.el('span', {}, label), control);
}

function select(ctx, label, items, value, onChange, attrs = {}) {
  const control = ctx.el('select', attrs, ...items.map(([key, text]) => ctx.el('option', { value: String(key) }, text)));
  control.value = String(value ?? '');
  control.addEventListener('change', () => onChange(control.value));
  return ctx.el('label', { class: 'field' }, ctx.el('span', {}, label), control);
}

function checkbox(ctx, text, checked, onChange) {
  const control = ctx.el('input', { type: 'checkbox' });
  control.checked = Boolean(checked);
  control.addEventListener('change', () => onChange(control.checked));
  return ctx.el('label', { class: 'alpha-import-check' }, control, text);
}

function heading(ctx, title, subtitle) {
  return ctx.el('div', { class: 'alpha-import-heading' }, ctx.el('h1', {}, title),
    subtitle && ctx.el('p', { class: 'muted' }, subtitle));
}

function mount(ctx) {
  const view = ctx.el('section', { class: 'stack alpha-import' });
  ctx.root.replaceChildren(view);
  return view;
}

function setBoxPosition(element, { x, y, w, h }) {
  Object.assign(element.style, {
    left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`,
  });
}

function drawEmphasis(ctx, layer, regions, selectedId, onSelect, rangeControls) {
  layer.replaceChildren(...regions.map((region) => {
    const selected = selectedId === region.id;
    const style = `alpha-import-box is-${region.kind}${selected ? ' is-selected' : ''}`;
    const box = onSelect
      ? action(ctx, '', () => onSelect(region.id), style)
      : ctx.el('span', { class: style });
    box.setAttribute('aria-label', regionLabel(region));
    box.setAttribute('title', regionLabel(region));
    const controls = rangeControls?.(region, selected);
    if (!controls) {
      setBoxPosition(box, region);
      return box;
    }
    const handle = controls.attachMove && ctx.el('button', {
      type: 'button', class: 'alpha-original-range-move', 'data-alpha-move-range': '',
      'data-at-page-right': region.x + region.w >= .94 ? '' : null,
      'data-at-page-bottom': region.y + region.h >= .94 ? '' : null,
      'aria-label': controls.name + 'の枠を移動', title: 'ドラッグや矢印キーで枠を移動',
    }, '✥');
    const frame = ctx.el('div', {
      class: `alpha-original-range is-${region.kind}${selected ? ' is-selected' : ''}`,
      'data-alpha-original-range': region.id,
    }, box, ctx.el('span', { 'data-alpha-range-number': '' }, controls.number),
    controls.remove && ctx.el('button', {
      type: 'button', class: 'alpha-original-range-remove', 'data-alpha-remove-range': '',
      'aria-label': controls.name + 'の範囲を解除', title: controls.name + 'の範囲を解除',
      onclick: controls.remove,
    }, '×'), handle);
    setBoxPosition(frame, region);
    if (handle) controls.attachMove(handle, frame);
    return frame;
  }));
}

function pagePreview(ctx, page, label, extraClass = '', dimensions = ctx.media.pageSize(page), maxEdge = 1200) {
  const media = ctx.el('div', { class: 'alpha-import-page-image' });
  const layer = ctx.el('div', { class: 'alpha-import-overlay' });
  const stage = ctx.el('div', { class: `alpha-import-page ${extraClass}` }, media, layer);
  stage.style.aspectRatio = `${dimensions.width} / ${dimensions.height}`;
  withPreview(ctx, page, { maxEdge }, media, label);
  return { stage, layer, media };
}

function pointerPosition(event, stage) {
  const rect = stage.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function attachBoxMove(stage, box, rectangle, onMove, { canMove = () => true, positionTarget = box } = {}) {
  const { x, y, w, h } = rectangle;
  let current = { x, y, w, h };
  let drag;
  let suppressClick = false;
  box.setAttribute('data-alpha-box-move', '');

  function offset(dx, dy) {
    const { w, h } = current;
    return { ...current, x: clamp(current.x + dx, 0, Math.max(0, 1 - w)), y: clamp(current.y + dy, 0, Math.max(0, 1 - h)) };
  }

  function commit(next, input) {
    if (next.x === current.x && next.y === current.y) return;
    current = next;
    onMove({ ...current }, { input });
  }

  box.addEventListener('pointerdown', (event) => {
    if (!canMove() || drag || event.button !== 0 || (event.pointerType === 'touch' && event.isPrimary === false)) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick = false;
    drag = { pointer: event.pointerId, start: pointerPosition(event, stage), x: event.clientX, y: event.clientY, moved: false };
    box.focus?.({ preventScroll: true });
    if (!box.isConnected) { drag = null; return; }
    box.setPointerCapture(event.pointerId);
  });

  function dragPosition(event) {
    const { clientX, clientY } = event;
    drag.moved ||= Math.hypot(clientX - drag.x, clientY - drag.y) >= 3;
    if (!drag.moved) return current;
    const point = pointerPosition(event, stage);
    return offset(point.x - drag.start.x, point.y - drag.start.y);
  }

  box.addEventListener('pointermove', (event) => {
    if (drag && event.pointerId === drag.pointer && canMove()) setBoxPosition(positionTarget, dragPosition(event));
  });

  function finish(event, canceled = false) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const next = canceled || !canMove() ? current : dragPosition(event);
    suppressClick = drag.moved;
    drag = null;
    if (box.hasPointerCapture?.(event.pointerId)) box.releasePointerCapture(event.pointerId);
    setBoxPosition(positionTarget, next);
    commit(next, 'pointer');
  }

  box.addEventListener('pointerup', finish);
  box.addEventListener('pointercancel', (event) => finish(event, true));
  box.addEventListener('lostpointercapture', (event) => finish(event, true));
  box.addEventListener('click', (event) => {
    if (suppressClick && event.detail !== 0) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      event.stopPropagation();
      finish({ pointerId: drag.pointer }, true);
      return;
    }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction || drag || !canMove() || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? .01 : .002;
    const next = offset(direction[0] * step, direction[1] * step);
    setBoxPosition(positionTarget, next);
    commit(next, 'keyboard');
  });
  return ({ x, y, w, h }) => {
    current = { x, y, w, h };
    setBoxPosition(positionTarget, current);
  };
}

function attachBoxDrawing(ctx, stage, layer, onDraw, { preventTouchGestureDrawing = false, canDraw = () => true } = {}) {
  let pointer;
  let pointerType;
  let first;
  let rubberBand;
  stage.addEventListener('pointerdown', (event) => {
    if (preventTouchGestureDrawing && event.pointerType === 'touch' && event.isPrimary === false) {
      if (pointerType === 'touch') finish({ pointerId: pointer }, true);
      return;
    }
    if (!canDraw() || pointer != null || event.button !== 0 || event.target.closest('button')) return;
    event.preventDefault();
    pointer = event.pointerId;
    pointerType = event.pointerType;
    first = pointerPosition(event, stage);
    rubberBand = ctx.el('span', { class: 'alpha-import-box is-drawing' });
    setBoxPosition(rubberBand, rectBetween(first, first));
    layer.append(rubberBand);
    stage.setPointerCapture(pointer);
  });
  stage.addEventListener('pointermove', (event) => {
    if (event.pointerId === pointer) setBoxPosition(rubberBand, rectBetween(first, pointerPosition(event, stage)));
  });
  function finish(event, canceled = false) {
    if (event.pointerId !== pointer) return;
    rubberBand.remove();
    pointer = null;
    pointerType = null;
    if (canceled || !canDraw()) return;
    const rectangle = rectBetween(first, pointerPosition(event, stage));
    if (rectangle.w >= 0.004 && rectangle.h >= 0.004) onDraw(rectangle);
  }
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', (event) => finish(event, true));
  stage.addEventListener('lostpointercapture', (event) => finish(event, true));
}

function updatePaperSize(page, width, height) {
  if (Math.round((page.rotation ?? 0) / 90) % 2 !== 0) [width, height] = [height, width];
  page.mmWidth = width;
  page.mmHeight = height;
}

function printSizeFields(ctx, page, repaint) {
  const { mmWidth, mmHeight } = ctx.media.pageSize(page);
  const width = mmWidth ?? page.mmWidth ?? 210;
  const height = mmHeight ?? page.mmHeight ?? 297;
  const landscape = width > height;
  const smallest = Math.min(width, height);
  const largest = Math.max(width, height);
  const preset = paperSizes.find(([, short, long]) => Math.abs(short - smallest) < 1 && Math.abs(long - largest) < 1);

  return ctx.el('div', { class: 'alpha-import-controls' },
    select(ctx, '用紙サイズ', [['', '任意'], ...paperSizes.map(([id]) => [id, id])], preset?.[0] ?? '',
      (name) => {
        const size = paperSizes.find(([key]) => key === name);
        if (!size) return;
        const [, short, long] = size;
        updatePaperSize(page, landscape ? long : short, landscape ? short : long);
        repaint();
      }),
    input(ctx, '幅（mm）', formatMm(width), (control) => {
      if (control.valueAsNumber > 0) {
        const size = ctx.media.pageSize(page);
        updatePaperSize(page, control.valueAsNumber, size.mmHeight ?? height);
      }
    }, { type: 'number', min: 1, max: 2000, step: 'any' }),
    input(ctx, '高さ（mm）', formatMm(height), (control) => {
      if (control.valueAsNumber > 0) {
        const size = ctx.media.pageSize(page);
        updatePaperSize(page, size.mmWidth ?? width, control.valueAsNumber);
      }
    }, { type: 'number', min: 1, max: 2000, step: 'any' }));
}

function removeTemplatePage(template, pageIndex) {
  rememberPracticeModelRegions(template);
  template.pages.splice(pageIndex, 1);
  template.regions = template.regions.filter((region) => region.page !== pageIndex);
  const removedProblems = new Set(redoProblems(template).filter(({ page }) => page === pageIndex).map(({ id }) => id));
  if (template.redoProblems) {
    template.redoProblems = template.redoProblems.filter(({ id }) => !removedProblems.has(id));
    for (const problem of template.redoProblems) {
      if (problem.page > pageIndex) problem.page -= 1;
    }
  }
  for (const region of template.regions) {
    if (region.page > pageIndex) region.page -= 1;
    const scope = scoreScopePageIndex(region.scope);
    if (scope === pageIndex) region.scope = '';
    else if (scope !== null && scope > pageIndex) region.scope = scope - 1;
    if (removedProblems.has(region.redoProblemId)) {
      delete region.redoProblemId;
      delete region.redoSubquestionId;
    }
  }
  orderRedoProblems(template);
}

function criterionError(template) {
  const criteria = new Set((template.criteria ?? []).filter(Boolean));
  if (!criteria.size) return '';
  const question = template.regions.find((region) => region.kind === 'answer' && !criteria.has(region.criterion));
  return question ? `${question.label ? `「${question.label}」` : '解答欄'}の観点を選択してください。` : '';
}

function removeTemplateRegion(template, region) {
  saveLinkedRubric(template, region);
  template.regions = template.regions.filter(({ id }) => id !== region.id);
}

function editRegion(ctx, draft, region, repaint, refreshBox, refreshCriteria, removeRange) {
  const linked = region.kind === 'answer' ? redoSlotForRegion(draft, region) : null;
  const criterionChoices = (label, allLabel) => select(ctx, label,
    criterionChoicesFor(draft, linked ? redoInheritLabel(linked.problem) : allLabel),
    linked ? redoCriterionChoice(linked.problem, linked.subquestion, region) : region.criterion, (criterion) => {
      if (linked) setRedoSubquestionCriterion(linked.problem, linked.subquestion, region, criterion);
      else region.criterion = criterion;
      refreshCriteria?.();
    }, { 'data-alpha-criterion': region.id });
  const fields = [
    select(ctx, '範囲の種類', regionKinds, region.kind, (kind) => {
      if (kind !== 'answer') {
        saveLinkedRubric(draft, region);
        delete region.redoProblemId;
        delete region.redoSubquestionId;
      }
      region.kind = kind;
      repaint();
    }),
    input(ctx, '表示名', region.label, (control) => {
      region.label = control.value;
      refreshBox();
    }),
  ];
  if (region.kind === 'answer') {
    const answers = draft.regions.filter((item) => item.kind === 'answer');
    const order = answers.indexOf(region);
    const moveQuestion = (label, direction) => action(ctx, label, () => {
      if (moveAnswerRegion(draft.regions, region.id, direction)) repaint();
    });
    const up = moveQuestion('採点順を前へ', -1);
    const down = moveQuestion('採点順を後ろへ', 1);
    up.disabled = order === 0;
    down.disabled = order === answers.length - 1;
    const assigned = new Set(answers.filter((answer) => answer !== region).map(({ redoSubquestionId }) => redoSubquestionId));
    const targets = redoProblems(draft).flatMap((problem) => redoSubquestions(problem)
      .filter((slot) => !assigned.has(slot.id))
      .map((slot) => ({ id: slot.id, problem, slot, label: redoRegistrationLabel(draft, problem) + ' ' + slot.label })));
    fields.push(
      ctx.el('div', { class: 'toolbar' }, ctx.el('span', { class: 'muted' }, `採点順 ${order + 1} / ${answers.length}`), up, down),
      input(ctx, '模範解答', region.answer, (control) => { region.answer = control.value; }),
      input(ctx, '配点', region.points, (control) => {
        const points = control.valueAsNumber;
        if (!Number.isFinite(points) || points < 0) return;
        region.points = points;
        if (linked) linked.subquestion.points = points;
        refreshCriteria?.('points');
      }, { type: 'number', min: 0, step: 'any', 'data-alpha-answer-points': region.id }),
      criterionChoices('観点', '未設定'),
      targets.length ? select(ctx, '対応する解き直しの設問',
        [['', '紐づけない'], ...targets.map(({ id, label }) => [id, label])],
        region.redoSubquestionId, (id) => {
          const target = targets.find((item) => item.id === id);
          saveLinkedRubric(draft, region);
          if (target) {
            const { problem, slot } = target;
            slot.points ??= redoPoints(slot, region);
            if (slot.criterion == null && region.criterion && region.criterion !== problem.criterion) slot.criterion = region.criterion;
            region.redoProblemId = problem.id;
            region.redoSubquestionId = slot.id;
            region.points = redoPoints(slot);
            region.criterion = effectiveRedoCriterion(problem, slot);
          } else {
            delete region.redoProblemId;
            delete region.redoSubquestionId;
          }
          repaint();
        }) : null,
      checkbox(ctx, '間違えたとき個別練習課題に使う', region.practice, (checked) => { region.practice = checked; }),
      input(ctx, '個別練習課題の語句', region.practiceText, (control) => { region.practiceText = control.value; },
        { type: 'text', placeholder: '未入力の場合は模範解答' }));
  }
  if (region.kind === 'score' || region.kind === 'stats') {
    fields.push(
      criterionChoices('集計する観点', '全観点'),
      select(ctx, '集計するページ', [['', '全ページ'], ...draft.pages.map((_, index) => [index, `${index + 1}ページ目`])],
        region.scope === 'all' ? '' : region.scope, (scope) => { region.scope = scope === '' ? '' : Number(scope); }));
  }
  const coordinates = [['x', '左'], ['y', '上'], ['w', '幅'], ['h', '高さ']].map(([key, label]) =>
    input(ctx, `${label}（%）`, Number((region[key] * 100).toFixed(2)), (control) => {
      if (!Number.isFinite(control.valueAsNumber)) return;
      setBoxCoordinate(region, key, control.valueAsNumber);
      refreshBox();
    }, { type: 'number', min: 0, max: 100, step: 'any' }));

  return ctx.el('div', { class: 'stack' },
    ctx.el('h3', {}, '選択した範囲'),
    ...fields,
    ctx.el('div', { class: 'alpha-import-controls alpha-import-coordinates' }, ...coordinates),
    action(ctx, 'この範囲を削除', removeRange ?? (() => {
      removeTemplateRegion(draft, region);
      repaint();
    }), 'danger'));
}

function modelMoveBox(ctx, stage, rectangle, onMove, { label, number, selected = false }) {
  const box = ctx.el('button', {
    type: 'button', class: 'alpha-import-box is-model alpha-import-model-box' + (selected ? ' is-selected' : ''),
    'aria-label': label + 'の模範解答の範囲', title: label,
  }, number && ctx.el('span', { 'aria-hidden': 'true' }, String(number)));
  setBoxPosition(box, rectangle);
  const setRectangle = attachBoxMove(stage, box, rectangle, onMove);
  return { box, setRectangle };
}

function directAnswerPanel(ctx, draft, isBusy) {
  const answers = directAnswerEntries(draft).map(({ question, label }) => {
    const field = ctx.el('input', {
      type: 'text', value: question.answer ?? '', dir: 'auto', autocomplete: 'off',
      autocapitalize: 'off', spellcheck: 'false', 'aria-label': label + 'の模範解答',
      'data-alpha-direct-answer': question.id,
    });
    field.addEventListener('input', () => {
      question.answer = field.value;
      refreshClearButton();
    });
    const promptField = ctx.el('input', {
      type: 'text', value: question.practicePrompt ?? '', dir: 'auto', placeholder: '任意',
      'aria-label': label + 'の課題に載せる問題文（任意）', 'data-alpha-direct-prompt': question.id,
    });
    promptField.addEventListener('input', () => {
      if (promptField.value.trim()) question.practicePrompt = promptField.value;
      else delete question.practicePrompt;
    });
    const row = ctx.el('tr', {}, ctx.el('th', { scope: 'row' }, label), ctx.el('td', {}, field), ctx.el('td', {}, promptField));
    return { question, field, row };
  });

  const clear = ctx.el('button', {
    type: 'button', class: 'danger', 'data-alpha-clear-direct-answers': '', onclick() {
      if (isBusy() || clear.disabled || !globalThis.confirm(
        '直接入力した模範解答をすべて削除しますか？\n「原本を保存」を押すと反映されます。')) return;
      for (const { question, field } of answers) {
        if (field.value === '') continue;
        question.answer = '';
        field.value = '';
      }
      refreshClearButton();
      answers[0]?.field.focus?.({ preventScroll: true });
    },
  }, '模範解答を一括削除');
  function refreshClearButton() {
    clear.disabled = !answers.some(({ field }) => field.value !== '');
  }
  refreshClearButton();

  return ctx.el('section', { class: 'panel stack' },
    ctx.el('header', { class: 'alpha-direct-answers-heading' }, ctx.el('h2', {}, '模範解答を直接入力'), clear),
    answers.length
      ? ctx.el('div', { class: 'table-wrap' }, ctx.el('table', { class: 'alpha-direct-answers' },
        ctx.el('thead', {}, ctx.el('tr', {}, ctx.el('th', { scope: 'col' }, '設問'),
          ctx.el('th', { scope: 'col' }, '模範解答'), ctx.el('th', { scope: 'col' }, '課題に載せる問題文'))),
        ctx.el('tbody', {}, answers.map(({ row }) => row))))
      : ctx.el('p', { class: 'muted' }, '先に「問題登録」で解答欄の範囲を登録してください。'));
}

function teacherModelOverview(ctx, draft, sourcePage, state) {
  const pages = draft.practiceModelPages;
  const questions = questionRegions(draft);
  const labels = new Map(questions.map((item, index) => {
    const number = `問${index + 1}`;
    const label = item.label || '';
    const alreadyNumbered = label.match(/^問\d+(?=[\s・·:：]|$)/)?.[0] === number;
    return [item.id, alreadyNumbered ? label : [number, label].filter(Boolean).join(' · ')];
  }));
  let currentQuestion;
  let currentPreview;
  let selectedPage = Math.min(state.page ?? sourcePage, pages.length - 1);
  let originalPage = Math.min(state.originalPage ?? sourcePage, draft.pages.length - 1);
  let boxes = [];
  let sheet;
  let mountedPage = -1;
  const host = ctx.el('div', { class: 'alpha-import-model-overview-page' });
  const count = ctx.el('p', { class: 'muted' });
  const selectedName = ctx.el('h3', { 'data-alpha-practice-model-selected': '', 'aria-live': 'polite' });
  const crop = ctx.el('div', { 'data-alpha-practice-model-crop': '' });
  const tools = ctx.el('div', { class: 'stack' });
  const chooser = select(ctx, '表示する模範解答ページ',
    pages.map((_, index) => [index, `${index + 1} / ${pages.length}`]), selectedPage, (value) => {
      const page = Number(value);
      if (!pages[page]) return;
      showPage(page);
      if (practiceModelSource(draft, currentQuestion)?.rect.page !== page) selectQuestion(null);
    }, { 'data-alpha-practice-model-overview-page': '' });
  const questionChooser = select(ctx, '確認する設問',
    [['', '設問を選択'], ...labels], '', (id) => {
      selectQuestion(questions.find((item) => item.id === id), true);
    }, { 'data-alpha-practice-model-question': '' });

  function showPage(page) {
    state.page = selectedPage = page;
    chooser.lastElementChild.value = String(page);
    refreshSheet();
  }

  function markSelection() {
    for (const { item, box } of boxes) box.setAttribute('aria-pressed', String(item.id === state.selectedId));
  }

  function selectQuestion(item, followPage = false) {
    state.selectedId = item?.id ?? '';
    questionChooser.lastElementChild.value = state.selectedId;
    const modelPage = practiceModelSource(draft, item)?.rect.page;
    if (followPage && modelPage != null && modelPage !== selectedPage) showPage(modelPage);
    if (item !== currentQuestion || !currentPreview) {
      currentQuestion = item;
      currentPreview = item ? teacherModelPreview(ctx, draft, item, () => {
        const updated = practiceModelSource(draft, item);
        const handle = boxes.find((entry) => entry.item === item);
        if (handle && updated?.rect.page === selectedPage) handle.setRectangle(updated.rect);
        else showPage(updated?.rect.page ?? selectedPage);
      }) : null;
      selectedName.textContent = item ? labels.get(item.id) : '選択した枠の切り出し';
      if (currentPreview) {
        crop.replaceChildren(currentPreview.cropped);
        tools.replaceChildren(currentPreview.panel);
      } else {
        crop.textContent = '枠を選ぶと、ここにお手本が表示されます。';
        tools.replaceChildren();
      }
    } else {
      currentPreview.refresh();
    }
    markSelection();
  }

  function modelRect({ x, y, w, h }) {
    return { page: selectedPage, x, y, w, h };
  }

  function canMap(item) {
    return item.page === originalPage && selectedPage !== originalPage
      && item.practiceModelRegion == null && validPageRect(pages, modelRect(item));
  }

  const map = action(ctx, '未調整の枠を表示中のページに配置', () => {
    for (const item of questions.filter(canMap)) item.practiceModelRegion = modelRect(item);
    refreshSheet();
    currentPreview?.refresh();
  });
  map.setAttribute('data-alpha-map-model-page', '');
  const originalChooser = select(ctx, '枠を引き継ぐ原本のページ',
    draft.pages.map((_, index) => [index, `${index + 1} / ${draft.pages.length}`]), originalPage, (value) => {
      state.originalPage = originalPage = Number(value);
      map.disabled = !questions.some(canMap);
    });

  function refreshSheet() {
    if (mountedPage !== selectedPage) {
      sheet = pagePreview(ctx, pages[selectedPage], `模範解答 ${selectedPage + 1}ページ目`,
        'alpha-import-model-sheet', undefined, 1500);
      mountedPage = selectedPage;
      host.replaceChildren(sheet.stage);
    }
    boxes = questions.flatMap((item, index) => {
      const source = practiceModelSource(draft, item);
      if (source?.rect.page !== selectedPage) return [];
      const handle = modelMoveBox(ctx, sheet.stage, source.rect, (moved) => {
        item.practiceModelRegion = { page: source.rect.page, ...moved };
        map.disabled = !questions.some(canMap);
        selectQuestion(item);
      }, { label: labels.get(item.id), number: index + 1 });
      handle.box.setAttribute('data-alpha-practice-model-box', item.id);
      handle.box.addEventListener('click', () => selectQuestion(item));
      return [{ item, ...handle }];
    });
    sheet.layer.replaceChildren(...boxes.map(({ box }) => box));
    markSelection();
    map.disabled = !questions.some(canMap);
    count.textContent = boxes.length ? `表示中の解答欄 ${boxes.length}件` : 'このページに解答欄は配置されていません。';
  }

  refreshSheet();
  selectQuestion(questions.find((item) => item.id === state.selectedId));
  return {
    controls: questions.length && ctx.el('section', { class: 'panel stack' }, questionChooser, tools,
      ctx.el('details', { class: 'alpha-import-model-mapping' },
        ctx.el('summary', {}, '別のページに枠を引き継ぐ'), originalChooser, map)),
    panel: ctx.el('section', { class: 'panel stack alpha-import-model-overview', 'data-alpha-practice-model-overview': '' },
      ctx.el('div', { class: 'alpha-import-model-overview-header' },
        ctx.el('div', { class: 'stack alpha-import-model-overview-tools' },
          ctx.el('h2', {}, '模範解答の範囲を調整'), chooser,
          ctx.el('p', { class: 'muted' }, '採点と同じ通し番号で表示します。枠を選んで切り出しを確認し、ドラッグや矢印キーで位置を調整できます。'),
          count),
        ctx.el('div', { class: 'alpha-import-model-confirmation' }, selectedName, crop)),
      host),
  };
}

function teacherModelPreview(ctx, draft, question, onChange) {
  const cropped = ctx.el('div', { class: 'alpha-import-model-crop', 'aria-live': 'polite' });
  const pageHost = ctx.el('div', { class: 'stack' });
  const editor = ctx.el('details', { class: 'stack' }, ctx.el('summary', {}, '切り出し範囲を調整'));
  const coordinateControls = [];
  let previewRevision = 0;
  let openedPage = -1;
  let openedHandle = null;

  function update(rect, keepOverlay = false) {
    question.practiceModelRegion = rect;
    refresh(keepOverlay);
    onChange();
  }

  const pageChooser = select(ctx, '模範解答のページ',
    [['', '選択してください'], ...draft.practiceModelPages.map((_, index) => [index, String(index + 1)])],
    '', (value) => {
      if (value === '' || !draft.practiceModelPages[Number(value)]) { refresh(); return; }
      const rect = practiceModelSource(draft, question)?.rect;
      const { x, y, w, h } = rect ?? question;
      update({ page: Number(value), x, y, w, h });
    });
  const pageControl = pageChooser.lastElementChild;
  const coordinates = [['x', '左'], ['y', '上'], ['w', '幅'], ['h', '高さ']].map(([key, label]) => {
    const control = ctx.el('input', { type: 'number', min: 0, max: 100, step: 'any' });
    coordinateControls.push([key, control]);
    control.addEventListener('change', () => {
      const source = practiceModelSource(draft, question);
      if (!source || !Number.isFinite(control.valueAsNumber)) { refresh(); return; }
      const rect = { ...source.rect };
      setBoxCoordinate(rect, key, control.valueAsNumber);
      update(rect);
    });
    return ctx.el('label', { class: 'field' }, ctx.el('span', {}, "お手本の" + label + '（%）'), control);
  });

  function refreshEditor(source) {
    if (!editor.open) return;
    if (!source) {
      openedPage = -1;
      openedHandle = null;
      pageHost.textContent = '模範解答のページを選択してください。';
      return;
    }
    if (openedPage !== source.rect.page) {
      const { stage, layer } = pagePreview(ctx, source.page, '模範解答の用紙', 'is-editable');
      attachBoxDrawing(ctx, stage, layer, (rectangle) => update({ page: source.rect.page, ...rectangle }));
      openedPage = source.rect.page;
      openedHandle = modelMoveBox(ctx, stage, source.rect, (moved) =>
        update({ page: source.rect.page, ...moved }, true), { label: regionLabel(question), selected: true });
      layer.append(openedHandle.box);
      pageHost.replaceChildren(stage);
    }
    openedHandle.setRectangle(source.rect);
  }

  function refresh(keepOverlay = false) {
    const revision = ++previewRevision;
    const source = practiceModelSource(draft, question);
    if (pageControl) pageControl.value = source ? String(source.rect.page) : '';
    for (const [key, control] of coordinateControls) {
      control.disabled = !source;
      control.value = source ? Number((source.rect[key] * 100).toFixed(2)) : '';
    }

    if (!source) {
      cropped.textContent = '「切り出し範囲を調整」で模範解答のページを選んでください。';
    } else {
      cropped.textContent = '切り出しを表示中…';
      ctx.media.crop(source.page, source.rect, { maxEdge: 450 }).then((image) => {
        if (revision !== previewRevision) return;
        image.setAttribute('role', 'img');
        image.setAttribute('aria-label', '模範解答から切り出した練習のお手本');
        cropped.replaceChildren(image);
      }).catch(() => {
        if (revision === previewRevision) cropped.textContent = 'お手本の画像を表示できませんでした。';
      });
    }
    if (!keepOverlay) refreshEditor(source);
  }

  editor.append(pageChooser, ctx.el('p', { class: 'muted' }, '枠をドラッグして移動できます。用紙の空いているところをドラッグすると、囲み直せます。'),
    pageHost, ctx.el('div', { class: 'alpha-import-controls alpha-import-coordinates' }, ...coordinates),
    action(ctx, '原本の解答欄と同じ位置に戻す', () => {
      delete question.practiceModelRegion;
      refresh();
      onChange();
    }));
  editor.addEventListener('toggle', () => refreshEditor(practiceModelSource(draft, question)));
  refresh();
  return {
    panel: ctx.el('div', { class: 'alpha-import-model-preview', 'data-alpha-practice-model-preview': 'true' }, editor),
    cropped,
    refresh,
  };
}

const redoTargetLabels = { problem: '問題', subquestion: '問題', answer: '解答欄' };

function redoTargetName(template, { kind, problem, subquestion }) {
  const label = redoRegistrationLabel(template, problem) + (subquestion ? ' ' + subquestion.label : '');
  return label + 'の' + redoTargetLabels[kind];
}

function redoTargetRect(template, { kind, problem, subquestion }) {
  if (kind === 'problem') return problem;
  if (kind === 'subquestion') return subquestion;
  return redoAnswerFor(template, problem, subquestion);
}

function redoTargetPlaced(template, target, rect = redoTargetRect(template, target)) {
  return validPageRect(template.pages, { ...rect, page: rect?.page ?? target.problem.page });
}

function nextUnplacedRedoTarget(template, source) {
  const candidates = redoProblems(template).flatMap((problem) => source.kind === 'problem'
    ? [{ kind: source.kind, problem }]
    : redoSubquestions(problem).map((subquestion) => ({ kind: source.kind, problem, subquestion })));
  const from = candidates.findIndex(({ problem, subquestion }) => problem === source.problem && subquestion === source.subquestion);
  if (from < 0) return null;
  return [...candidates.slice(from + 1), ...candidates.slice(0, from)]
    .find((candidate) => !(candidate.kind === 'subquestion' && candidate.subquestion.usePreviousPrompt)
      && !redoTargetPlaced(template, candidate));
}

function offsetDuplicate(rectangle) {
  const offset = (value, size) => {
    const step = .02;
    return clamp(value + (value + size + step <= 1 ? step : -step), 0, Math.max(0, 1 - size));
  };
  const { x, y, w, h } = rectangle;
  return { x: offset(x, w), y: offset(y, h), w, h };
}

function redoRegistrationGrid(ctx, draft, active, { selectTarget, refreshCriteria, deleteSubquestion }) {
  function cell(target) {
    const { kind, problem, subquestion } = target;
    const selected = active?.kind === kind && active.problem.id === problem.id && active.subquestion?.id === subquestion?.id;
    const registered = redoTargetPlaced(draft, target);
    const shared = kind === 'subquestion' && subquestion.usePreviousPrompt;
    const available = shared && redoPromptSlot(draft.pages, problem, redoSubquestions(problem).indexOf(subquestion));
    const status = shared ? (available ? '同じ範囲' : '元未登録') : registered ? '登録済み' : '未登録';
    const button = ctx.el('button', {
      type: 'button', class: 'alpha-redo-grid-cell alpha-redo-target',
      'data-alpha-redo-target': kind, 'data-alpha-redo-problem': problem.id,
      ...(subquestion ? { 'data-alpha-redo-subquestion': subquestion.id } : {}),
      'data-registered': String(Boolean(registered || available)), 'aria-pressed': String(selected),
      'aria-label': redoTargetName(draft, target) + '（' + status + '）',
    }, ctx.el('span', { class: 'alpha-redo-grid-label' }, redoTargetLabels[kind]),
      ctx.el('span', { class: 'alpha-redo-grid-state', 'aria-hidden': 'true' }, status));
    button.addEventListener('click', () => selectTarget(target));
    return button;
  }

  function majorCriterion(problem) {
    return select(ctx, '観点', criterionChoicesFor(draft, '未設定'), problem.criterion, (criterion) => {
      setRedoMajorCriterion(draft, problem, criterion);
      refreshCriteria?.();
    }, { 'aria-label': redoRegistrationLabel(draft, problem) + 'の観点', 'data-alpha-redo-major-criterion': problem.id });
  }

  function childRow(problem, subquestion, position) {
    const answer = redoAnswerFor(draft, problem, subquestion);
    const label = redoRegistrationLabel(draft, problem) + ' ' + subquestion.label;
    const inherited = redoInheritLabel(problem);
    const criterionValue = redoCriterionChoice(problem, subquestion, answer);
    const criterion = select(ctx, '観点', criterionChoicesFor(draft, inherited), criterionValue, (value) => {
        setRedoSubquestionCriterion(problem, subquestion, answer, value);
        refreshCriteria?.();
      }, { 'aria-label': label + 'の観点', title: criterionValue || inherited,
        'data-alpha-redo-minor-criterion': subquestion.id, 'data-alpha-redo-rubric-problem': problem.id });
    const points = input(ctx, '配点', redoPoints(subquestion, answer), (control) => {
      const value = control.valueAsNumber;
      if (!Number.isFinite(value) || value < 0) return;
      subquestion.points = value;
      if (answer) answer.points = value;
      refreshCriteria?.('points');
    }, { type: 'number', min: 0, step: 'any', 'aria-label': label + 'の配点',
      'data-alpha-redo-minor-points': subquestion.id, 'data-alpha-redo-rubric-problem': problem.id });
    const remove = action(ctx, '×', () => deleteSubquestion(problem, subquestion), 'danger alpha-redo-subquestion-delete');
    remove.setAttribute('aria-label', label + 'を削除');
    remove.setAttribute('title', '小問を削除');
    remove.setAttribute('data-alpha-redo-subquestion-delete', subquestion.id);
    return ctx.el('div', { class: 'alpha-redo-subquestion', 'data-alpha-redo-subquestion-number': String(position + 1) },
      ctx.el('span', { class: 'alpha-redo-subquestion-label' }, subquestion.label),
      cell({ kind: 'subquestion', problem, subquestion }), cell({ kind: 'answer', problem, subquestion }),
      criterion, points, remove);
  }

  const sides = draft.pages.flatMap((_, page) => {
    const problems = redoProblems(draft).filter((problem) => problem.page === page);
    if (!problems.length) return [];
    const sideName = redoPageName(page);
    return [ctx.el('section', { class: 'alpha-redo-side', 'aria-label': sideName },
      ctx.el('h3', { class: 'alpha-redo-side-title' }, sideName),
      ...problems.map((problem, index) => {
        const number = redoDisplayNumber(draft, problem);
        const children = redoSubquestions(problem);
        return ctx.el('section', {
          class: 'alpha-redo-problem-grid', 'data-alpha-redo-page': String(page),
          'data-alpha-redo-problem-id': problem.id, 'data-alpha-redo-problem-number': String(index + 1),
          'data-alpha-redo-display-number': String(number),
        }, ctx.el('div', { class: 'alpha-redo-problem-header' },
          ctx.el('h3', {}, '大問' + number), cell({ kind: 'problem', problem }), majorCriterion(problem)),
        children.length > 0 && ctx.el('div', { class: 'alpha-redo-subquestions' },
          ctx.el('div', { class: 'alpha-redo-subquestion-head', 'aria-hidden': 'true' },
            ...['小問', '問題', '解答欄', '観点', '配点', ''].map((text) => ctx.el('span', {}, text))),
          ...children.map((subquestion, position) => childRow(problem, subquestion, position))));
      }))];
  });
  return ctx.el('div', { class: 'alpha-redo-grid', 'aria-label': '画像と解答欄の登録一覧' }, ...sides);
}

function redoRegistrationPanel(ctx, draft, active, pendingCounts, pendingSubcounts, changes) {
  const panel = ctx.el('section', { class: 'panel stack alpha-redo-registration' },
    ctx.el('h2', {}, '大問・小問の登録'),
    ctx.el('p', { class: 'muted alpha-redo-registration-note', 'data-alpha-redo-registration-note': '' },
      '※解き直し課題には、大問と小問の問題が掲載されます。小問を登録する際には必要に応じて解答欄を含めて登録してください'));
  const problems = redoProblems(draft);
  if (draft.regions.some(({ kind }) => kind === 'answer') || problems.some((problem) => redoSubquestions(problem).length)) {
    const points = input(ctx, '一括配点', changes.bulkPoints, (control) => changes.setBulkPoints(control.value),
      { type: 'number', min: 0, step: 'any', 'data-alpha-bulk-points': '', 'aria-describedby': 'alpha-bulk-points-scope' });
    const apply = action(ctx, '配点を一括設定', () => changes.applyBulkPoints(points.lastElementChild.valueAsNumber));
    apply.setAttribute('data-alpha-apply-bulk-points', '');
    panel.append(ctx.el('div', { class: 'alpha-redo-bulk-points' }, points, apply,
      ctx.el('p', { class: 'muted', id: 'alpha-bulk-points-scope' }, 'この原本の全ページの小問と解答欄に適用します。')));
  }
  if (draft.pages.length > 2) {
    panel.append(ctx.el('p', { class: 'muted' }, '大問・小問を指定できる原本は表面のみ、または表裏2ページです。'));
    return panel;
  }

  const limits = { type: 'number', min: 0, max: redoCountLimit, step: 1 };
  function countFields(labels, counts, submitLabel, submit, pages = []) {
    const fields = labels.map((label, index) => {
      const field = input(ctx, label, counts[index], (control) => { counts[index] = control.valueAsNumber; }, limits);
      if (pages[index] !== undefined) field.lastElementChild.addEventListener('focus', () => changes.focusQuestionPage(pages[index]));
      return field;
    });
    return [ctx.el('div', { class: 'alpha-import-controls' }, ...fields),
      ctx.el('div', { class: 'toolbar' }, action(ctx, submitLabel, submit, 'primary'),
        action(ctx, '取り消し', changes.cancelCounts))];
  }

  if (pendingCounts) {
    panel.append(...countFields(draft.pages.map((_, page) => redoPageName(page) + 'の大問数'),
      pendingCounts, '大問数を反映', changes.applyCounts));
  } else if (pendingSubcounts) {
    panel.append(...countFields(problems.map((problem) => redoRegistrationLabel(draft, problem) + 'の小問数'),
      pendingSubcounts, '小問数を反映', changes.applySubcounts, problems.map(({ page }) => page)));
  } else {
    panel.append(ctx.el('div', { class: 'toolbar' }, action(ctx, '大問数を設定', changes.editCounts),
      problems.length > 0 && action(ctx, '小問数を設定', changes.editSubcounts)));
  }

  if (problems.length && (!pendingSubcounts || problems.some((problem) => problem.subquestions))) {

    panel.append(redoRegistrationGrid(ctx, draft, active, changes));
  }
  if (active) panel.append(action(ctx, '通常の範囲登録に戻る', () => changes.selectTarget(null)));
  return panel;
}

function editRedoImageRect(ctx, rect, title, refreshBox) {
  const fields = [['x', '左'], ['y', '上'], ['w', '幅'], ['h', '高さ']].map(([key, label]) =>
    input(ctx, label + '（%）', Number((rect[key] * 100).toFixed(2)), (control) => {
      if (!Number.isFinite(control.valueAsNumber)) return;
      setBoxCoordinate(rect, key, control.valueAsNumber);
      refreshBox();
    }, { type: 'number', min: 0, max: 100, step: 'any' }));
  return ctx.el('div', { class: 'stack' }, ctx.el('h3', {}, title),
    ctx.el('div', { class: 'alpha-import-controls alpha-import-coordinates' }, ...fields));
}

function guideRedoRegistration(ctx, draft, target, placed, addAtDefault, clearRect, repaint) {
  if (!target) return null;
  const name = redoTargetName(draft, target);
  const { problem, subquestion } = target;
  const index = target.kind === 'subquestion' ? redoSubquestions(problem).indexOf(subquestion) : -1;
  const previous = index > 0 && redoPromptSlot(draft.pages, problem, index - 1);
  const shared = target.kind === 'subquestion' && subquestion.usePreviousPrompt;
  let message = name + (placed ? 'を登録済みです。右下のつまみで枠を移動できます。' : 'をドラッグで指定してください。');
  if (shared) message = previous ? name + 'には' + previous.label + 'の問題範囲を使います。'
    : name + 'の参照元の問題範囲は未登録です。';
  return ctx.el('div', { class: 'stack alpha-redo-registration-guide' },
    ctx.el('p', { role: 'status', 'data-alpha-redo-status': 'true' },
      message),
    ctx.el('div', { class: 'toolbar' },
      (shared || (!placed && previous)) && action(ctx, shared ? '引き継ぎを解除' : '前の問題と同じ', () => {
        if (shared) delete subquestion.usePreviousPrompt;
        else subquestion.usePreviousPrompt = true;
        repaint();
      }),
      !placed && !shared && action(ctx, '位置を入力して登録', addAtDefault),
      placed && target.kind !== 'answer' && action(ctx, '画像の範囲を解除', clearRect)));
}

function findBasicRegion(regions, target) {
  if (!target) return null;
  const matching = regions.filter((region) => region.kind === target.kind
    && (target.kind !== 'score' || (region.criterion ?? '') === target.criterion));
  return matching.find((region) => region.scope == null || region.scope === '' || region.scope === 'all') ?? matching[0];
}

function basicPlacementControls(ctx, draft, regions, active, selectTarget) {
  const targets = [
    { id: 'identity', kind: 'identity', label: '記名欄（名前など）' },
    { id: 'total', kind: 'score', criterion: '', label: '合計点' },
    ...templateCriterionOptions(draft).map((criterion) => ({
      id: 'criterion', kind: 'score', criterion, label: criterion + 'の得点',
    })),
  ];
  const cell = (target) => {
    const selected = active?.id === target.id && active.criterion === target.criterion;
    const registered = Boolean(findBasicRegion(regions, target));
    const status = registered ? '登録済み' : '未登録';
    return ctx.el('button', {
      type: 'button', class: 'alpha-redo-grid-cell alpha-basic-target',
      'data-alpha-basic-target': target.id,
      ...(target.id === 'criterion' ? { 'data-alpha-basic-criterion': target.criterion } : {}),
      'data-registered': String(registered), 'aria-pressed': String(selected),
      'aria-label': target.label + '（' + status + '）', onclick: () => selectTarget(target),
    }, ctx.el('span', { class: 'alpha-redo-grid-label' }, target.label),
    ctx.el('span', { class: 'alpha-redo-grid-state', 'aria-hidden': 'true' }, status));
  };
  return [
    ctx.el('div', { class: 'alpha-basic-targets' }, ...targets.map(cell)),
    ctx.el('details', { class: 'alpha-basic-extra', open: active?.kind === 'stats' || active?.kind === 'model' },
      ctx.el('summary', {}, 'その他の印字欄'),
      ctx.el('div', { class: 'alpha-basic-targets' },
        cell({ id: 'stats', kind: 'stats', label: '統計の印字欄' }),
        cell({ id: 'model', kind: 'model', label: '模範解答の印字欄' }))),
  ];
}

export function duplicateTemplate(original, id) {
  return {
    ...structuredClone(original), id, name: original.name + '（複製）', originalReplacementAllowed: true,
  };
}

export function renderTemplate(ctx, id) {
  const current = ctx.state.templates.find((template) => template.id === id);
  const draft = current ? structuredClone(current) : {
    id: ctx.uid(), name: '', subject: '', grade: '', term: '', criteria: [], pages: [], regions: [],
  };
  if (!draft.criterionOptions && !draft.criteria?.some(Boolean)) draft.criterionOptions = [...starterCriteria];
  migrateRedoSubquestions(draft, ctx.uid);
  let pageIndex = 0;
  let selectedId = '';
  let registrationSection = 'basic';
  const registrationMemory = new Map();
  let basicTarget = null;
  let pageAdjustmentsOpen = false;
  const modelOverviewState = {};
  let criterionSettingsOpen = false;
  let activeTarget = null;
  let pendingCounts = null;
  let pendingSubcounts = null;
  let rangeCopy = null;
  let bulkPoints = 1;
  let previewZoom = 100;
  let previewPanning = false;
  let previewViewport = null;
  let previewPage;
  const previewOffsets = new Map();
  let busy = false;
  let refreshBasicChoices;
  const blockOffsets = new Map();
  const view = mount(ctx);
  const subcounts = () => redoProblems(draft).map((problem) => problem.subquestions?.length ?? 1);

  function switchRegistrationSection(section) {
    if (section === registrationSection) return;
    registrationMemory.set(registrationSection, { page: draft.pages[pageIndex], selectedId, basicTarget, activeTarget });
    const remembered = registrationMemory.get(section);
    const previousPage = draft.pages.indexOf(remembered?.page);
    const saved = previousPage >= 0 ? remembered : null;
    if (saved) pageIndex = previousPage;

    registrationSection = section;
    rangeCopy = null;
    selectedId = saved?.selectedId && draft.regions.some((region) => region.id === saved.selectedId) ? saved.selectedId : '';
    basicTarget = saved?.basicTarget ?? null;
    const target = saved?.activeTarget;
    activeTarget = target && redoProblems(draft).includes(target.problem)
      && (!target.subquestion || redoSubquestions(target.problem).includes(target.subquestion)) ? target : null;
    paint();
  }

  function applyRedoCounts() {
    if (!pendingCounts.every(validRedoCount)) {
      ctx.message('大問数は0〜' + redoCountLimit + 'の整数を入力してください。', true);
      return;
    }
    if (!setRedoProblemCounts(draft, pendingCounts, ctx.uid)) {
      ctx.message('大問数を減らすには、該当する範囲と解答欄の紐づけを解除し、観点と配点を初期設定に戻してください。', true);
      return;
    }
    pendingCounts = null;
    pendingSubcounts = redoProblems(draft).length ? subcounts() : null;
    rangeCopy = null;
    activeTarget = null;
    selectedId = '';
    paint();
  }

  function applyRedoSubcounts() {
    if (!pendingSubcounts.every(validRedoCount)) {
      ctx.message('小問数は0〜' + redoCountLimit + 'の整数を入力してください。', true);
      return;
    }
    if (!setRedoSubquestionCounts(draft, pendingSubcounts, ctx.uid)) {
      ctx.message('小問数を減らすには、該当する範囲と解答欄の紐づけを解除し、観点と配点を初期設定に戻してください。', true);
      return;
    }
    pendingSubcounts = null;
    activeTarget = null;
    rangeCopy = null;
    selectedId = '';
    paint();
  }

  function deleteSubquestion(problem, subquestion) {
    const position = redoSubquestions(problem).indexOf(subquestion);
    if (busy || position < 0) return;
    const label = redoRegistrationLabel(draft, problem) + ' ' + subquestion.label;
    if (!globalThis.confirm('「' + label + '」を削除しますか？\nこの小問の問題範囲・解答欄・配点などを削除します。原本を保存すると反映されます。')) return;
    const deletedAnswers = removeRedoSubquestion(draft, problem, position);
    if (activeTarget?.problem === problem && activeTarget.subquestion === subquestion) { activeTarget = null; rangeCopy = null; }
    if ([...deletedAnswers].some(({ id }) => id === selectedId)) selectedId = '';
    if (pendingSubcounts) pendingSubcounts[redoProblems(draft).indexOf(problem)] = problem.subquestions.length;
    paint();

    const sibling = problem.subquestions[Math.min(position, problem.subquestions.length - 1)];
    const nearby = Array.from((ctx.sidebar ?? view).querySelectorAll?.('.alpha-redo-target') ?? []).find((button) =>
      button.getAttribute('data-alpha-redo-problem') === problem.id &&
      (sibling ? button.getAttribute('data-alpha-redo-target') === 'subquestion' &&
        button.getAttribute('data-alpha-redo-subquestion') === sibling.id
        : button.getAttribute('data-alpha-redo-target') === 'problem'));
    nearby?.focus({ preventScroll: true });
  }

  function refreshCriteria(mode) {
    const roots = [ctx.sidebar, view].filter(Boolean);
    const fields = (selector) => roots.flatMap((root) => Array.from(root.querySelectorAll?.(selector) ?? []));
    const problems = new Map(redoProblems(draft).map((problem) => [problem.id, problem]));
    const regions = new Map(draft.regions.map((region) => [region.id, region]));
    function slotAt(control, attribute) {
      const problem = problems.get(control.getAttribute('data-alpha-redo-rubric-problem'));
      const slot = problem && redoSubquestions(problem).find(({ id }) => id === control.getAttribute(attribute));
      return { problem, slot };
    }
    function loadOptions(control, initial, value) {
      control.replaceChildren(...criterionChoicesFor(draft, initial).map(([key, label]) => ctx.el('option', { value: key }, label)));
      control.value = value ?? '';
    }
    if (mode !== 'points') {
      for (const control of fields('select[data-alpha-redo-major-criterion]')) {
        const problem = problems.get(control.getAttribute('data-alpha-redo-major-criterion'));
        if (problem) loadOptions(control, '未設定', problem.criterion);
      }
      for (const control of fields('select[data-alpha-redo-minor-criterion]')) {
        const { problem, slot } = slotAt(control, 'data-alpha-redo-minor-criterion');
        if (slot) {
          const inherited = redoInheritLabel(problem);
          const value = redoCriterionChoice(problem, slot, redoAnswerFor(draft, problem, slot));
          loadOptions(control, inherited, value);
          control.title = value || inherited;
        }
      }
      for (const control of fields('select[data-alpha-criterion]')) {
        const region = regions.get(control.getAttribute('data-alpha-criterion'));
        if (!region) continue;
        const linked = region.kind === 'answer' && redoSlotForRegion(draft, region);
        const initial = linked ? redoInheritLabel(linked.problem) : region.kind === 'answer' ? '未設定' : '全観点';
        const value = linked ? redoCriterionChoice(linked.problem, linked.subquestion, region) : region.criterion;
        loadOptions(control, initial, value);
      }
      if (typeof refreshBasicChoices === 'function') refreshBasicChoices();
    }
    for (const control of fields('input[data-alpha-redo-minor-points]')) {
      const { problem, slot } = slotAt(control, 'data-alpha-redo-minor-points');
      if (slot && control !== control.ownerDocument.activeElement) control.value = redoPoints(slot, redoAnswerFor(draft, problem, slot));
    }
    for (const control of fields('input[data-alpha-answer-points]')) {
      const region = regions.get(control.getAttribute('data-alpha-answer-points'));
      if (region && control !== control.ownerDocument.activeElement) control.value = region.points;
    }
  }

  function applyBulkPoints(points) {
    if (busy) return;
    if (!Number.isFinite(points) || points < 0) {
      ctx.message('一括配点は0以上の数値を入力してください。', true);
      return;
    }
    const slots = redoProblems(draft).flatMap(redoSubquestions);
    const slotIds = new Set(slots.map(({ id }) => id));
    let count = slots.length;
    for (const slot of slots) slot.points = points;
    for (const answer of draft.regions.filter(({ kind }) => kind === 'answer')) {
      answer.points = points;
      if (!slotIds.has(answer.redoSubquestionId)) count += 1;
    }
    bulkPoints = points;
    refreshCriteria('points');
    ctx.message(count + '件に' + points + '点を設定しました。');
  }

  function keepPreviewOffset() {
    if (previewViewport) previewOffsets.set(previewPage, { left: previewViewport.scrollLeft, top: previewViewport.scrollTop });
  }

  function restorePreviewOffset(panel) {
    previewViewport = panel?.zoomViewport ?? null;
    previewPage = draft.pages[pageIndex];
    const offset = previewOffsets.get(previewPage);
    if (previewViewport && offset) {
      previewViewport.scrollLeft = offset.left;
      previewViewport.scrollTop = offset.top;
    }
    panel?.mountZoom?.();
  }

  function paint() {
    keepPreviewOffset();
    const registrationHost = ctx.sidebar ?? view;
    const problemBlocks = () => registrationHost.querySelectorAll?.('.alpha-redo-problem-grid') ?? [];
    for (const block of problemBlocks()) {
      if (block.clientWidth) blockOffsets.set(block.getAttribute('data-alpha-redo-problem-id'), block.scrollLeft);
    }
    function pdfPanel({ title, label, count, empty, errorMessage, apply, model = false, fileAttributes = {} }) {
      const progress = ctx.el('p', { class: 'muted', 'aria-live': 'polite' },
        count ? (model ? '模範解答PDF ' : '') + count + 'ページ登録済み' : empty);
      const uploads = input(ctx, label, '', async (control) => {
        const file = control.files?.[0];
        if (!file || busy) return;
        busy = true;
        control.disabled = true;
        try {
          const pages = await ctx.media.readPdf(file, (done, total) => {
            progress.textContent = file.name + ' を読み込み中（' + done + '/' + total + 'ページ）';
          });
          if (!view.isConnected) return;
          if (!pages.length) throw new Error(label + 'にページがありません。');
          apply(pages);
        } catch (error) {
          ctx.message(error.message || errorMessage, true);
        } finally {
          busy = false;
          if (view.isConnected) paint();
        }
      }, { type: 'file', accept: '.pdf,application/pdf', ...fileAttributes });
      return ctx.el('section', { class: 'panel stack' }, ctx.el('h2', {}, title), uploads, progress);
    }

    const replacing = draft.originalReplacementAllowed && draft.pages.length > 0;
    const originalPanel = replacing ? pdfPanel({
      title: '原本PDFを差し替え', label: '差し替える原本PDF', count: draft.pages.length,
      errorMessage: '原本PDFを差し替えられませんでした。', fileAttributes: { 'data-alpha-replace-original-pdf': '' },
      apply(pages) {
        if (pages.length !== draft.pages.length) {
          throw new Error(`元の原本と同じ${draft.pages.length}ページのPDFを選んでください（選択したPDFは${pages.length}ページです）。`);
        }
        // Keep score scopes linked to the same pages in saved grading records.
        const previousPages = draft.pages;
        draft.pages = pages.map((page, index) => ({
          ...page, scoreScopePageId: previousPages[index].scoreScopePageId ?? previousPages[index].id,
        }));
        pageIndex = 0;
        activeTarget = null;
        basicTarget = null;
        selectedId = '';
        rangeCopy = null;
        registrationMemory.clear();
        previewOffsets.clear();
        previewViewport = null;
        ctx.message('原本PDFを差し替えました。枠の位置を確認して原本を保存してください。');
      },
    }) : pdfPanel({
      title: '原本PDFを登録', label: '原本PDF', count: draft.pages.length,
      empty: '採点や返却に使用する元の用紙を読み込みます。',
      errorMessage: '原本PDFを読み込めませんでした。',
      apply(pages) {
        pageIndex = draft.pages.length;
        draft.pages.push(...pages);
        pendingCounts?.push(...pages.map(() => 0));
        rangeCopy = null;
        activeTarget = null;
        basicTarget = null;
        selectedId = '';
      },
    });
    if (replacing) originalPanel.append(ctx.el('p', { class: 'muted' }, '複製元と同じページ順・向きのPDFを選んでください。'));
    const teacherPanel = pdfPanel({
      title: draft.practiceModelPages?.length ? '模範解答PDFを差し替え' : '模範解答PDFを登録',
      label: '模範解答PDF（練習のお手本）', model: true, fileAttributes: { 'data-alpha-practice-model-pdf': 'true' },
      count: draft.practiceModelPages?.length, errorMessage: '模範解答PDFを読み込めませんでした。',
      empty: '漢字練習のお手本にする模範解答PDFを読み込みます。',
      apply: (pages) => replacePracticeModelPages(draft, pages),
    });
    if (draft.originalReplacementAllowed && questionRegions(draft).some(({ answer }) => String(answer ?? '').trim())) {
      teacherPanel.append(ctx.el('p', { class: 'muted' }, '文字で登録した模範解答は「直接入力」で確認できます。'));
    }
    if (draft.practiceModelPages?.length) {
      teacherPanel.append(action(ctx, '模範解答PDFを外す', () => {
        if (busy) return;
        replacePracticeModelPages(draft, []);
        paint();
      }));
    }

    const criteria = ctx.el('details', { class: 'panel alpha-criterion-settings', open: criterionSettingsOpen,
      ontoggle: ({ target }) => { if (target.isConnected) criterionSettingsOpen = target.open; } },
      ctx.el('summary', {}, '観点名の設定'));
    const criterionFields = ctx.el('div', { class: 'stack' });
    const configuredCriteria = draft.criterionOptions ?? draft.criteria;
    configuredCriteria.forEach((criterion, index) => {
      let previous = criterion;
      criterionFields.append(ctx.el('div', { class: 'alpha-import-controls' },
        input(ctx, `観点 ${index + 1}`, criterion, (control) => {
          const next = control.value.trim();
          if (previous && previous !== next) {
            replaceTemplateCriterion(draft, previous, next);
            if (basicTarget?.criterion === previous && next) {
              basicTarget.criterion = next;
              basicTarget.label = next + 'の得点';
            }
          }
          configuredCriteria[index] = next;
          previous = next;
          if (!next && basicTarget?.criterion && !configuredCriteria.includes(basicTarget.criterion)) {
            basicTarget = null;
            paint();
            return;
          }
          refreshCriteria();
        }, {}, 'change'),
        action(ctx, '削除', () => {
          const [removed] = configuredCriteria.splice(index, 1);
          if (!configuredCriteria.includes(removed)) {
            replaceTemplateCriterion(draft, removed, '');
            if (basicTarget?.criterion === removed) basicTarget = null;
          }
          paint();
        })));
    });
    criterionFields.append(action(ctx, '観点を追加', () => {
      configuredCriteria.push('');
      paint();
    }));
    criteria.append(criterionFields);

    const save = action(ctx, '原本を保存', async () => {
      if (busy) return;
      draft.name = draft.name.trim();
      draft.subject = draft.subject.trim();
      draft.grade = draft.grade.trim();
      if (draft.criterionOptions) draft.criterionOptions = [...new Set(draft.criterionOptions.filter(Boolean))];
      else draft.criteria = [...new Set(draft.criteria.filter(Boolean))];
      syncTemplateCriterionList(draft);
      if (!draft.name || !draft.pages.length) {
        ctx.message('テスト名を入力し、原本PDFを登録してください。', true);
        return;
      }
      const issue = draft.criterionOptions ? '' : criterionError(draft);
      if (issue) {
        ctx.message(issue, true);
        return;
      }
      busy = true;
      save.disabled = true;
      const previous = ctx.state.templates;
      const sessions = ctx.state.sessions ?? [];
      const termsUpdated = current ? sessionsWithOriginalTerms([draft], sessions) : sessions;
      const scorePlan = current ? planOriginalScoreSettings(current, draft, termsUpdated) : { sessions, skipped: 0 };
      const updated = scorePlan.sessions;
      const skipped = scorePlan.skipped ? `対応する得点欄・ページ・観点を確認できない設定が${scorePlan.skipped}件あります。` : '';
      try {
        if (updated !== sessions) {
          const changes = new Map(sessions.flatMap((session, index) =>
            updated[index] === session ? [] : [[session, updated[index]]]));
          await ctx.commitSessionChanges(changes, { original: current, nextOriginal: draft });
          ctx.message(`原本を保存し、${changes.size}件の採点記録に反映しました。` + skipped);
        } else {
          ctx.state.templates = current ? previous.map((template) => template.id === id ? draft : template) : [...previous, draft];
          await ctx.save();
          ctx.message('原本を保存しました。' + skipped);
        }
        ctx.go('templates');
      } catch (error) {
        if (updated === sessions) ctx.state.templates = previous;
        ctx.message(error.message || '原本を保存できませんでした。', true);
      } finally {
        busy = false;
        save.disabled = false;
      }
    }, 'primary');
    const metadata = ctx.el('div', { class: 'panel alpha-import-controls' },
      input(ctx, 'テスト名', draft.name, (control) => { draft.name = control.value; }, { type: 'text', required: '' }),
      input(ctx, '教科', draft.subject, (control) => { draft.subject = control.value; }),
      input(ctx, '学年', draft.grade, (control) => { draft.grade = control.value; }),
      select(ctx, '学期', [['', '未設定'], ...termOptions.map((term) => [term, term])],
        termOptions.includes(gradingTermLabel(draft.term)) ? gradingTermLabel(draft.term) : '', (term) => { draft.term = term; }));

    const title = heading(ctx, current ? '原本を編集' : '新しい原本');
    const navigation = ctx.el('div', { class: 'toolbar' }, action(ctx, '原本一覧に戻る', () => ctx.go('templates')), save);
    const registration = draft.pages.length ? redoRegistrationPanel(ctx, draft, activeTarget, pendingCounts, pendingSubcounts, {
      refreshCriteria,
      bulkPoints,
      setBulkPoints(value) { bulkPoints = value; },
      applyBulkPoints,
      focusQuestionPage,
      editCounts() {
        pendingCounts = draft.pages.map((_, page) => redoProblems(draft).filter((problem) => problem.page === page).length);
        paint();
      },
      editSubcounts() { pendingSubcounts = subcounts(); paint(); },
      cancelCounts() { pendingCounts = null; pendingSubcounts = null; paint(); },
      applyCounts: applyRedoCounts,
      applySubcounts: applyRedoSubcounts,
      deleteSubquestion,
      selectTarget(target) {
        if (rangeCopy && (!target || !rangeCopy.kind || target.kind !== rangeCopy.kind || redoTargetPlaced(draft, target)
          || (target.kind === 'subquestion' && target.subquestion.usePreviousPrompt))) rangeCopy = null;
        activeTarget = target;
        basicTarget = null;
        selectedId = '';
        if (target) pageIndex = redoTargetRect(draft, target)?.page ?? target.problem.page;
        paint();
        if (target) (ctx.sidebar ?? view).querySelector?.('.alpha-redo-target[aria-pressed="true"]')?.focus({ preventScroll: true });
      },
    }) : null;
    function startRangeCopy(rectangle, sourceTarget) {
      const sourceSelection = { pageIndex, activeTarget, selectedId };
      if (sourceTarget) {
        const next = nextUnplacedRedoTarget(draft, sourceTarget);
        if (!next) {
          ctx.message('同じ種類の未登録の枠がありません。大問・小問の数を確認してください。');
          return;
        }
        activeTarget = next;
        pageIndex = next.problem.page;
        selectedId = '';
      }
      rangeCopy = { kind: sourceTarget?.kind, rectangle: offsetDuplicate(rectangle), sourceSelection };
      previewPanning = false;
      paint();
      const handle = view.querySelector?.('[data-alpha-range-duplicate]');
      handle?.focus({ preventScroll: true });
      handle?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    const makePagePanel = () => templatePagePanel(ctx, draft, pageIndex, selectedId, registrationSection, basicTarget, activeTarget, {
      repaint: paint,
      rangeCopy, startRangeCopy,
      clearRangeCopy() { rangeCopy = null; },
      cancelRangeCopy() {
        if (!rangeCopy) return;
        ({ pageIndex, activeTarget, selectedId } = rangeCopy.sourceSelection);
        rangeCopy = null;
        paint();
      },
      refreshCriteria,
      previewZoom,
      setPreviewZoom(zoom) { previewZoom = zoom; },
      previewPanning,
      setPreviewPanning(enabled) { previewPanning = enabled; },
      pageAdjustmentsOpen,
      setPageAdjustmentsOpen(open) { pageAdjustmentsOpen = open; },
      setPage(index, changedStructure = false) {
        if (rangeCopy?.kind || changedStructure) rangeCopy = null;
        pageIndex = index;
        for (const [key, state] of registrationMemory) {
          if (state.page !== draft.pages[pageIndex]) registrationMemory.delete(key);
        }
        activeTarget = null;
        basicTarget = null;
        selectedId = '';
        if (changedStructure) {
          pendingCounts = null;
          pendingSubcounts = null;
        }
        paint();
      },
      setBasicTarget(target) {
        basicTarget = target;
        activeTarget = null;
        selectedId = '';
        paint();
        registrationHost.querySelector?.('.alpha-basic-target[aria-pressed="true"]')?.focus({ preventScroll: true });
      },
      setRegion(regionId) { rangeCopy = null; activeTarget = null; basicTarget = null; selectedId = regionId; paint(); },
    });
    const isModelRegistration = registrationSection === 'model';
    const modelMode = draft.answerRegistrationMode === 'text' ? 'text' : 'image';
    const modelChoices = isModelRegistration && ctx.el('section', { class: 'panel stack' },
      ctx.el('h2', {}, '登録方法'),
      ctx.el('div', { class: 'toolbar', role: 'group', 'aria-label': '模範解答の登録方法' },
        ...[['image', '画像で登録'], ['text', '直接入力']].map(([key, label]) => ctx.el('button', {
          type: 'button', class: key === modelMode ? 'primary' : '', 'aria-pressed': String(key === modelMode),
          'data-alpha-answer-mode': key, onclick() {
            if (busy || key === modelMode) return;
            draft.answerRegistrationMode = key;
            paint();
            registrationHost.querySelector?.(`[data-alpha-answer-mode="${key}"]`)?.focus({ preventScroll: true });
          },
        }, label))));
    const pagePanel = !isModelRegistration && draft.pages.length ? makePagePanel() : null;
    const modelOverview = isModelRegistration && modelMode === 'image' && draft.practiceModelPages?.length
      ? teacherModelOverview(ctx, draft, pageIndex, modelOverviewState) : null;
    const directAnswers = isModelRegistration && modelMode === 'text' ? directAnswerPanel(ctx, draft, () => busy) : null;
    refreshBasicChoices = () => pagePanel?.refreshBasicTargets(basicTarget);

    function activateTab(key) {
      switchRegistrationSection(key);
      registrationHost.querySelector?.('#alpha-registration-' + key)?.focus({ preventScroll: true });
    }

    const registrationItems = [['basic', '基本登録'], ['questions', '問題登録'], ['model', '＋模範解答登録(任意)']];
    function registrationTab([key, label], index) {
      const selected = registrationSection === key;
      return ctx.el('button', {
        type: 'button', role: 'tab', id: 'alpha-registration-' + key, class: 'alpha-registration-trigger',
        tabindex: selected ? 0 : -1, 'aria-selected': String(selected), 'aria-controls': 'alpha-registration-' + key + '-panel',
        'data-alpha-registration-section': key, onclick: () => activateTab(key),
        onkeydown(event) {
          const size = registrationItems.length;
          let next;
          if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = size - 1;
          else if (event.key === 'ArrowLeft') next = (index - 1 + size) % size;
          else if (event.key === 'ArrowRight') next = (index + 1) % size;
          else return;
          event.preventDefault();
          activateTab(registrationItems[next][0]);
        },
      }, label);
    }

    function registrationPanel(key, ...contents) {
      return ctx.el('div', {
        id: 'alpha-registration-' + key + '-panel', class: 'stack alpha-registration-body', role: 'tabpanel',
        'aria-labelledby': 'alpha-registration-' + key, 'data-alpha-registration-panel': key, hidden: registrationSection !== key,
      }, ...contents);
    }

    if (pagePanel?.sourceControls) originalPanel.append(pagePanel.sourceControls);
    const pageChoice = ctx.el('div', {}, pagePanel?.questionPageControl);
    const pageFields = ctx.el('div', {}, pagePanel?.questionControls);
    const registrationTabs = ctx.el('section', { class: 'panel alpha-registration-section' },
      ctx.el('div', { class: 'alpha-registration-tabs', role: 'tablist', 'aria-label': '原本の登録項目' },
        ...registrationItems.map(registrationTab)),
      registrationPanel('basic', metadata, originalPanel, pagePanel?.basicControls, criteria),
      registrationPanel('questions', pagePanel?.questionPageControl && pageChoice, registration,
        pagePanel?.questionControls && pageFields),
      registrationPanel('model', modelChoices, modelMode === 'image' && teacherPanel, modelOverview?.controls));
    const preview = ctx.el('div', { class: 'alpha-import-preview-host' },
      directAnswers ?? modelOverview?.panel ?? pagePanel?.content ?? ctx.el('section', { class: 'panel' },
        ctx.el('p', { class: 'muted' }, isModelRegistration
          ? '模範解答PDFを登録すると、ここで切り出し範囲を確認できます。'
          : '原本PDFを登録すると、ここで範囲を指定できます。')));

    function focusQuestionPage(nextPage) {
      if (registrationSection !== 'questions' || nextPage === pageIndex || !draft.pages[nextPage]) return;
      keepPreviewOffset();
      pageIndex = nextPage;
      if (rangeCopy?.kind) rangeCopy = null;
      activeTarget = null;
      selectedId = '';
      registrationHost.querySelector?.('.alpha-redo-target[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      const next = makePagePanel();
      pageChoice.replaceChildren(next.questionPageControl);
      pageFields.replaceChildren(next.questionControls);
      preview.replaceChildren(next.content);
      restorePreviewOffset(next);
    }
    if (ctx.sidebar) {
      ctx.sidebar.replaceChildren(ctx.el('section', { class: 'panel' }, navigation), registrationTabs);
      view.replaceChildren(title, preview);
    } else {
      view.replaceChildren(title, navigation, registrationTabs, preview);
    }
    restorePreviewOffset(pagePanel);
    for (const block of problemBlocks()) {
      block.scrollLeft = blockOffsets.get(block.getAttribute('data-alpha-redo-problem-id')) ?? 0;
    }
  }

  paint();
}

function zoomOriginalPreview(ctx, stage, { previewZoom, setPreviewZoom, previewPanning }, onPanning) {
  const id = 'alpha-original-preview-zoom';
  const viewportId = 'alpha-original-preview-content';
  const level = ctx.el('output', { for: id, 'data-alpha-preview-zoom-value': '' }, previewZoom + '%');
  const sheet = ctx.el('div', { class: 'alpha-import-zoom-sheet' }, stage);
  sheet.style.width = previewZoom + '%';
  const control = input(ctx, '表示倍率', previewZoom, (slider) => {
    const zoom = Number(slider.value);
    const text = zoom + '%';
    level.textContent = text;
    sheet.style.width = text;
    slider.setAttribute('aria-valuetext', text);
    setPreviewZoom(zoom);
    syncScrollbars();
  }, { id, type: 'range', min: 75, max: 200, step: 5, 'aria-valuetext': previewZoom + '%', 'data-alpha-preview-zoom': '' });
  let panning = previewPanning;
  const viewport = ctx.el('div', { id: viewportId, tabindex: 0, role: 'region', 'aria-label': '原本プレビュー' }, sheet);
  const horizontal = scrollbar('horizontal', '原本を左右にスクロール', 'scrollLeft');
  const vertical = scrollbar('vertical', '原本を上下にスクロール', 'scrollTop');
  const scroller = ctx.el('div', { class: 'alpha-import-preview-scroller' }, horizontal, viewport, vertical);

  function scrollbar(axis, label, offset) {
    const track = ctx.el('input', {
      type: 'range', min: 0, max: 0, value: 0, step: 1, hidden: true,
      class: 'alpha-import-preview-scrollbar', 'data-alpha-preview-scroll': axis,
      'aria-label': label, 'aria-controls': viewportId, 'aria-orientation': axis,
    });
    track.addEventListener('input', () => { viewport[offset] = Number(track.value); });
    return track;
  }

  function syncScrollbars() {
    for (const [track, extent, offset] of [
      [horizontal, viewport.scrollWidth - viewport.clientWidth, viewport.scrollLeft],
      [vertical, viewport.scrollHeight - viewport.clientHeight, viewport.scrollTop],
    ]) {
      const max = Math.max(0, extent || 0);
      track.max = String(max);
      track.hidden = max === 0;
      track.value = String(offset ?? 0);
    }
  }

  function mount() {
    syncScrollbars();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!viewport.isConnected) observer.disconnect();
      else syncScrollbars();
    });
    observer.observe(viewport);
    observer.observe(sheet);
  }

  viewport.addEventListener('scroll', syncScrollbars);
  const pan = action(ctx, '表示位置を移動', () => {
    panning = !panning;
    updatePan();
    onPanning(panning);
  }, 'alpha-import-preview-pan');
  pan.setAttribute('data-alpha-preview-pan', '');
  function updatePan() {
    viewport.setAttribute('class', 'alpha-import-zoom-viewport' + (panning ? ' is-panning' : ''));
    pan.setAttribute('aria-pressed', String(panning));
  }
  updatePan();
  return { controls: ctx.el('div', { class: 'alpha-import-zoom-controls' }, control, level, pan), viewport, scroller, mount };
}

function templatePagePanel(ctx, draft, pageIndex, selectedId, section, basicTarget, target, changes) {
  const page = draft.pages[pageIndex];
  const editable = section === 'questions' || Boolean(basicTarget);
  let panning = section === 'questions' && changes.previewPanning;
  const { stage, layer } = pagePreview(ctx, page, `原本 ${pageIndex + 1}ページ目`,
    'alpha-import-original-preview' + (editable ? ' is-editable' : ''), undefined, 1800);
  const regions = draft.regions.filter((region) => region.page === pageIndex);
  const visibleRegions = regions.filter((region) =>
    section === 'basic' ? region.kind !== 'answer' : section === 'questions' && region.kind === 'answer');
  const basicRegion = findBasicRegion(visibleRegions, basicTarget);
  const targetRect = target ? redoTargetRect(draft, target) : null;
  const copy = section === 'questions' ? changes.rangeCopy : null;
  const region = target?.kind === 'answer' ? targetRect : basicRegion ?? visibleRegions.find(({ id }) => id === selectedId);
  const selectRegion = (id) => changes.setRegion(id);

  function rangeName(item) {
    const linked = redoSlotForRegion(draft, item);
    return linked ? redoTargetName(draft, { kind: 'answer', ...linked }) : item.label ? item.label + 'の解答欄' : '解答欄';
  }

  function clearRange(rectangle, kind, name) {
    const warning = kind === 'answer'
      ? redoSlotForRegion(draft, rectangle)
        ? '\nこの枠に登録した模範解答なども解除されます。配点と観点は小問に残ります。'
        : '\nこの解答欄に登録した配点や模範解答なども削除されます。'
      : '';
    if (!globalThis.confirm('「' + name + '」の範囲を解除しますか？' + warning)) return;
    if (kind === 'answer') removeTemplateRegion(draft, rectangle);
    else for (const coordinate of ['x', 'y', 'w', 'h']) delete rectangle[coordinate];
    changes.repaint();
  }

  const refreshBox = () => {
    const highlights = [...visibleRegions];
    const frameDetails = new Map();
    let selected = region?.id;
    if (section === 'questions') {
      questionRegions(draft).forEach((item, index) => {
        if (item.page !== pageIndex) return;
        const linked = redoSlotForRegion(draft, item);
        const number = linked
          ? redoDisplayNumber(draft, linked.problem) + '-' + (redoSubquestions(linked.problem).indexOf(linked.subquestion) + 1)
          : index + 1;
        frameDetails.set(item.id, { number: '答 ' + number, name: rangeName(item), rectangle: item, kind: 'answer' });
      });
    }
    if (target && target.problem.page === pageIndex) {
      const { problem, subquestion } = target;
      const number = redoDisplayNumber(draft, problem);
      if (validPageRect(draft.pages, problem)) {
        const id = 'redo-problem-' + problem.id;
        const name = redoTargetName(draft, { kind: 'problem', problem });
        highlights.push({ ...problem, id, label: name, kind: 'redo-problem' });
        frameDetails.set(id, { number: '大問' + number, name, rectangle: problem, kind: 'problem' });
        if (target.kind === 'problem') selected = id;
      }
      const position = redoSubquestions(problem).indexOf(subquestion);
      const prompt = redoPromptSlot(draft.pages, problem, position);
      if (prompt) {
        const id = 'redo-subquestion-' + subquestion.id;
        const name = redoTargetName(draft, { kind: 'subquestion', problem, subquestion });
        highlights.push({ ...prompt, id, label: name, kind: 'redo-subquestion' });
        frameDetails.set(id, { number: '問 ' + number + '-' + (position + 1),
          name, rectangle: subquestion, kind: 'subquestion', shared: prompt !== subquestion });
        if (target.kind === 'subquestion') selected = id;
      }
    }
    drawEmphasis(ctx, layer, highlights, selected, target || basicTarget || panning ? undefined : selectRegion,
      (highlight, isSelected) => {
        const frame = frameDetails.get(highlight.id);
        if (!frame) return null;
        const { number, name, rectangle, kind } = frame;
        if (!isSelected || panning || copy || frame.shared) return { number, name };
        return {
          number, name,
          remove: () => clearRange(rectangle, kind, name),
          attachMove(handle, positionTarget) {
            attachBoxMove(stage, handle, rectangle, ({ x, y }, { input }) => {
              Object.assign(rectangle, { x, y });
              changes.repaint();
              if (input === 'keyboard') ctx.root.querySelector?.('[data-alpha-move-range]')?.focus({ preventScroll: true });
            }, { positionTarget });
          },
        };
      });
    if (copy) {
      const handle = ctx.el('button', {
        type: 'button', class: 'alpha-import-box is-range-duplicate', 'data-alpha-range-duplicate': '',
        'aria-label': '複製した枠。矢印で移動、Enterで登録、Escで取り消し',
      });
      setBoxPosition(handle, copy.rectangle);
      handle.addEventListener('click', (event) => {
        if (event.detail === 0) placeDuplicate();
      });
      attachBoxMove(stage, handle, copy.rectangle, (rectangle, { input } = {}) => {
        copy.rectangle = rectangle;
        if (input === 'pointer') placeDuplicate(rectangle);
      }, { canMove: () => !panning });
      handle.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        changes.cancelRangeCopy();
      });
      layer.append(handle);
    }
  };
  refreshBox();

  const addRegion = (rectangle) => {
    if (basicTarget) {
      if (basicRegion) Object.assign(basicRegion, rectangle);
      else draft.regions.push({
        id: ctx.uid(), page: pageIndex, kind: basicTarget.kind, label: basicTarget.label, ...rectangle,
        criterion: basicTarget.criterion ?? '', scope: basicTarget.kind === 'score' ? pageIndex : '',
      });
      changes.repaint();
      return;
    }
    if (targetRect) {
      Object.assign(targetRect, rectangle);
      if (target.kind === 'subquestion') delete targetRect.usePreviousPrompt;
      if (target?.kind === 'answer') targetRect.page = pageIndex;
      changes.repaint();
      return;
    }
    const kind = 'answer';
    const id = ctx.uid();
    const answers = draft.regions.filter((item) => item.kind === 'answer');
    const entry = {
      id, page: pageIndex, kind, ...rectangle, label: kind === 'answer' ? String(answers.length + 1) : '',
      answer: '', points: 1, criterion: '', scope: '', practice: true,
    };
    if (target) {
      entry.label = redoAnswerLabel(target.problem, target.subquestion.label);
      entry.redoProblemId = target.problem.id;
      entry.redoSubquestionId = target.subquestion.id;
      entry.points = redoPoints(target.subquestion);
      entry.criterion = effectiveRedoCriterion(target.problem, target.subquestion);
      draft.regions.push(entry);
      changes.repaint();
    } else {
      draft.regions.push(entry);
      changes.setRegion(id);
    }
  };
  if (editable) attachBoxDrawing(ctx, stage, layer, addRegion, {
    preventTouchGestureDrawing: section === 'questions', canDraw: () => !panning && !copy,
  });
  const zoom = section === 'questions' ? zoomOriginalPreview(ctx, stage, changes, (enabled) => {
    panning = enabled;
    changes.setPreviewPanning(enabled);
    refreshBox();
  }) : null;
  function placeDuplicate(rectangle = copy.rectangle) {
    changes.clearRangeCopy();
    addRegion(rectangle);
  }
  const copySource = target
    ? (redoTargetPlaced(draft, target, targetRect) ? targetRect : null)
    : region?.kind === 'answer' && validPageRect(draft.pages, region) ? region : null;
  const copyControls = section === 'questions' && (copy
    ? ctx.el('div', { class: 'stack alpha-range-copy-controls', 'data-alpha-range-copy-controls': '' },
      ctx.el('p', { class: 'muted', role: 'status' }, target
        ? redoTargetName(draft, target) + 'に配置します。枠をつかんで移動し、離すと登録できます。'
        : '複製した枠をつかんで移動し、離すと登録できます。'),
      ctx.el('div', { class: 'toolbar' },
        action(ctx, 'この位置で登録', () => placeDuplicate(), 'primary'),
        action(ctx, '複製を取り消す', changes.cancelRangeCopy)))
    : copySource && ctx.el('div', { class: 'toolbar' },
      action(ctx, '同じ大きさの枠を複製', () => changes.startRangeCopy(copySource, target))));
  const addAtDefault = () => addRegion({ x: .1, y: .1, w: .25, h: .08 });
  const placed = target && redoTargetPlaced(draft, target, targetRect);
  const guide = !copy && guideRedoRegistration(ctx, draft, target, placed, addAtDefault,
    () => clearRange(targetRect, target.kind, redoTargetName(draft, target)), changes.repaint);
  const basicStatus = section === 'basic' && (basicTarget || region)
    && ctx.el('p', { role: 'status', 'data-alpha-basic-status': 'true' });
  const basicGuide = basicStatus && ctx.el('div', { class: 'stack alpha-redo-registration-guide' }, basicStatus,
    ctx.el('div', { class: 'toolbar' }, region ? ctx.el('button', {
      type: 'button', class: 'danger', 'data-alpha-clear-placement': '', onclick: () => {
        removeTemplateRegion(draft, region);
        changes.repaint();
        (ctx.sidebar ?? ctx.root).querySelector?.('.alpha-basic-target[aria-pressed="true"]')?.focus({ preventScroll: true });
      },
    }, '範囲の登録を解除') : action(ctx, '位置を入力して登録', addAtDefault)));
  const rotate = (degrees) => {
    rotateTemplatePage(draft, pageIndex, degrees);
    changes.repaint();
  };
  const dimensions = ctx.media.pageSize(page);
  const orientation = dimensions.width > dimensions.height ? 'landscape' : 'portrait';
  const previous = action(ctx, '前へ移動', () => {
    if (moveTemplatePage(draft, pageIndex, pageIndex - 1)) changes.setPage(pageIndex - 1, true);
  });
  const next = action(ctx, '後ろへ移動', () => {
    if (moveTemplatePage(draft, pageIndex, pageIndex + 1)) changes.setPage(pageIndex + 1, true);
  });
  previous.disabled = pageIndex === 0;
  next.disabled = pageIndex === draft.pages.length - 1;

  const showPageSelect = draft.pages.length > 2 || (section === 'questions' && draft.pages.length > 1);
  const pageSelect = showPageSelect && select(ctx, '編集中のページ', draft.pages.map((_, index) => [index, `${index + 1} / ${draft.pages.length}`]),
    pageIndex, (index) => changes.setPage(Number(index)));
  const pageAdjustments = ctx.el('div', { class: 'alpha-import-controls' },
      select(ctx, '用紙の向き', [['portrait', '縦'], ['landscape', '横']], orientation, (value) => {
        if (value !== orientation) rotate(90);
      }),
      previous, next,
      action(ctx, '90°回転', () => rotate(90)),
      action(ctx, 'ページを削除', () => {
        if ((regions.length || redoProblems(draft).some((problem) => problem.page === pageIndex)) &&
          !globalThis.confirm('このページと登録した範囲を削除しますか。')) return;
        removeTemplatePage(draft, pageIndex);
        changes.setPage(Math.max(0, Math.min(pageIndex, draft.pages.length - 1)), true);
      }, 'danger'));
  const paperSize = printSizeFields(ctx, page, changes.repaint);
  const instructions = section === 'questions' && !target && !copy
    && ctx.el('p', { class: 'muted' }, '用紙上をドラッグして解答欄を追加できます。');
  const regionEditor = region && editRegion(ctx, draft, region, changes.repaint, refreshBox, changes.refreshCriteria,
    section === 'questions' ? () => clearRange(region, 'answer', rangeName(region)) : null);
  const regionList = !target && (visibleRegions.length || section === 'questions') && ctx.el('div', { class: 'stack alpha-import-region-list' },
    ctx.el('h3', {}, '登録した範囲'),
    visibleRegions.length ? ctx.el('div', { class: 'alpha-import-region-choices' }, ...visibleRegions.map((item) =>
      action(ctx, `${regionLabel(item)} · ${regionKinds.find(([kind]) => kind === item.kind)?.[1] ?? '範囲'}`,
        () => selectRegion(item.id), item.id === region?.id ? 'primary' : '')))
      : ctx.el('p', { class: 'muted' }, 'このページの範囲は未登録です。'),
    section === 'questions' && !copy && action(ctx, '位置を入力して追加', addAtDefault),
    !copy && regionEditor);
  const cropFields = placed && target.kind !== 'answer' &&
    editRedoImageRect(ctx, targetRect, redoTargetName(draft, target), refreshBox);
  const targetEditor = target && regionEditor && ctx.el('div', { class: 'stack alpha-import-region-list' }, regionEditor);
  const basicChoices = section === 'basic' ? ctx.el('div', { class: 'stack' }) : null;
  function refreshBasicTargets(active) {
    basicChoices?.replaceChildren(...basicPlacementControls(ctx, draft, visibleRegions, active, changes.setBasicTarget));
    if (basicStatus && (active || region)) {
      const label = active?.label ?? regionLabel(region);
      basicStatus.textContent = region
        ? label + 'を登録済みです。' + (active ? 'ドラッグして範囲を変更できます。' : '')
        : label + 'をドラッグで指定してください。';
    }
  }
  refreshBasicTargets(basicTarget);
  const placementPages = draft.pages.length === 2 && ctx.el('div', {
    class: 'alpha-placement-page-switch', role: 'group', 'aria-label': '位置を指定するページ',
  }, ...['表', '裏'].map((side, index) => {
    const label = `${index + 1}/2`;
    const selected = index === pageIndex;
    return ctx.el('button', {
      type: 'button', class: selected ? 'primary' : '', 'data-alpha-placement-page': String(index),
      'aria-pressed': String(selected), 'aria-label': `${label}（${side}）`, title: `${side}の位置を指定`,
      onclick: () => {
        if (selected) return;
        changes.setPage(index);
        (ctx.sidebar ?? ctx.root).querySelector?.(`[data-alpha-placement-page="${index}"]`)?.focus({ preventScroll: true });
      },
    }, label);
  }));
  return {
    sourceControls: section === 'basic' && ctx.el('div', { class: 'stack' }, pageSelect,
      ctx.el('details', { class: 'alpha-registration-page-adjustments', open: changes.pageAdjustmentsOpen,
        ontoggle: ({ target }) => { if (target.isConnected) changes.setPageAdjustmentsOpen(target.open); } },
      ctx.el('summary', {}, 'ページの調整'), pageAdjustments, paperSize)),
    questionPageControl: section === 'questions' && pageSelect && ctx.el('section', { class: 'panel' }, pageSelect),
    basicControls: basicChoices && ctx.el('section', { class: 'panel stack alpha-import-side-controls' },
      ctx.el('div', { class: 'alpha-basic-position-heading' }, ctx.el('h2', {}, '読み取りと印字の位置'), placementPages),
      ctx.el('p', { class: 'muted' }, '記名欄は答案と名簿を照合するときに表示されます。'),
      basicChoices, regionList),
    questionControls: section === 'questions' && ctx.el('section', { class: 'panel stack alpha-import-side-controls' },
      regionList, cropFields, targetEditor),
    content: ctx.el('section', { class: 'panel stack' }, ctx.el('h2', {}, `原本 ${pageIndex + 1} / ${draft.pages.length} ページ`),
      guide, basicGuide, copyControls, instructions, zoom?.controls, zoom?.scroller ?? stage),
    zoomViewport: zoom?.viewport,
    mountZoom: zoom?.mount,
    refreshBasicTargets,
  };
}
function japaneseYear(date = new Date()) {
  return String(date.getFullYear() - (date.getMonth() < 3 ? 1 : 0));
}

function gradeKey(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/年(生)?$/, '').trim();
}

function classLabel(item) {
  const grade = gradeKey(item.grade);
  return [item.school, /^\d+$/.test(grade) ? grade + '年' : item.grade, item.name].filter(Boolean).join(' / ');
}

function fileList(control) {
  return Array.from(control.files ?? []);
}

function showImportError(ctx, error, fallback) {
  ctx.message(error.message || fallback, true);
}

export function renderLateAnswers(ctx, sessionId, classId) {
  const view = mount(ctx);
  const session = ctx.state.sessions.find(({ id }) => id === sessionId);
  const cohort = session?.cohorts.find((item) => item.classId === classId);
  const pageCount = session?.template?.pages?.length ?? 0;
  const eligible = lateEligibleRows(cohort);
  const back = action(ctx, '採点一覧に戻る', () => ctx.go('grading'));
  view.append(heading(ctx, '欠席者の答案を追加', cohort && `${session.name} · ${classLabel(cohort)}`));
  if (ctx.sidebar) ctx.sidebar.replaceChildren(ctx.el('section', { class: 'panel stack' }, back));
  else view.append(ctx.el('div', { class: 'toolbar' }, back));

  if (!cohort || !pageCount || !eligible.length) {
    view.append(ctx.el('p', { class: 'notice' }, !cohort || !pageCount
      ? '答案を追加するテストとクラスを開けませんでした。'
      : '答案を追加できる欠席者はいません。'));
    return;
  }

  let studentId = '';
  let busy = false;
  const student = select(ctx, '欠席した児童', [['', '児童を選択'], ...eligible.map((row) => [row.studentId, rosterName(row)])],
    '', (id) => {
      studentId = id;
      fileControl.value = '';
      updateControls();
    }, { 'data-alpha-late-student': '' });
  const file = input(ctx, 'この児童の答案PDF', '', updateControls,
    { type: 'file', accept: '.pdf,application/pdf', 'data-alpha-late-pdf': '' });
  const fileControl = file.lastElementChild;
  const progress = ctx.el('p', { class: 'muted', role: 'status' });
  const submit = action(ctx, '答案を追加', addAnswer, 'primary');
  submit.setAttribute('data-alpha-add-late-answer', '');
  const form = ctx.el('fieldset', { class: 'alpha-import-form stack' },
    ctx.el('p', {}, `児童1人分の答案を、原本と同じ順番の${pageCount}ページのPDFで読み込みます。`),
    ctx.el('div', { class: 'alpha-import-controls' }, student, file), progress,
    ctx.el('div', { class: 'toolbar alpha-import-submit' }, submit));
  view.append(ctx.el('section', { class: 'panel' }, form));
  updateControls();

  function updateControls() {
    form.disabled = busy;
    back.disabled = busy;
    fileControl.disabled = !studentId;
    submit.disabled = busy || !studentId || fileList(fileControl).length !== 1;
  }

  function pageCountError(actual) {
    return new Error(`答案PDFは${pageCount}ページ必要です（選んだPDFは${actual}ページです）。`);
  }

  async function addAnswer() {
    const files = fileList(fileControl);
    const row = eligible.find((candidate) => candidate.studentId === studentId);
    if (busy || !row || files.length !== 1) return;
    const [pdf] = files;
    busy = true;
    updateControls();
    try {
      const scans = await ctx.media.readPdf(pdf, (done, total) => {
        if (total !== pageCount) throw pageCountError(total);
        progress.textContent = `答案を読み込み中（${done}/${total}ページ）`;
      });
      if (!view.isConnected) return;
      if (scans.length !== pageCount || scans.some((page) => !page)) throw pageCountError(scans.filter(Boolean).length);
      if (!lateEligibleRows(cohort).includes(row)) throw new Error('追加先の欠席状況を確認し、画面を開き直してください。');
      const pages = scans.map((page, index) => ({ ...page, sourceFile: pdf.name, sourcePage: index + 1 }));
      const rows = cohort.rows.map((candidate) => candidate === row
        ? { ...candidate, pages, absent: false, confirmed: false } : candidate);
      const nextSession = { ...session, finished: false, cohorts: session.cohorts.map((candidate) =>
        candidate === cohort ? { ...candidate, rows } : candidate) };
      await ctx.commitSessionChange(session, nextSession);
      ctx.message('答案を追加しました。内容を確認してから確定してください。');
      if (view.isConnected) ctx.go('assign', { sessionId, classId, studentId: row.studentId });
    } catch (error) {
      showImportError(ctx, error, '欠席者の答案を追加できませんでした。');
    } finally {
      busy = false;
      progress.textContent = '';
      updateControls();
    }
  }
}

export function renderNewSession(ctx, templateId, existingSessionId, { onTemplateChange } = {}) {
  const existing = ctx.state.sessions.find((session) => session.id === existingSessionId);
  const templates = ctx.state.templates.filter((template) => template.pages.length);
  const template = existing?.template ?? templates.find(({ id }) => id === templateId) ?? templates[0];
  const view = mount(ctx);
  const inGradingMenu = Boolean(onTemplateChange);
  if (!template) {
    const register = action(ctx, '原本PDFを登録', () => ctx.go('template', { id: null }), 'primary');
    view.append(heading(ctx, '答案PDFを読み込む'),
      ctx.el('p', { class: 'notice' }, '採点に使用する原本PDFを登録してください。'));
    if (ctx.sidebar) ctx.sidebar.replaceChildren(ctx.el('section', { class: 'panel stack' }, register));
    else view.append(register);
    return;
  }

  const used = new Set(existing?.cohorts.map(({ classId }) => classId) ?? []);
  const firstCohort = existing?.cohorts[0];
  const available = ctx.state.classes.filter((item) =>
    item.students.length > 0
      && !used.has(item.id)
      && (!gradeKey(existing?.grade || template.grade) || gradeKey(item.grade) === gradeKey(existing?.grade || template.grade))
      && (!firstCohort || item.school === firstCohort.school));
  const fileRows = [{ classId: available[0]?.id ?? '', files: [] }];
  let year = existing?.year ?? japaneseYear();
  const originalTerm = gradingTermLabel(template.term);
  const initialTerm = termOptions.includes(originalTerm) ? originalTerm : termOptions[0];
  let term = existing?.term ?? initialTerm;
  let busy = false;

  function paint() {
    const progress = ctx.el('p', { class: 'muted', 'aria-live': 'polite' });
    const firstClass = available.find(({ id }) => id === fileRows[0]?.classId);
    const compatible = firstClass
      ? available.filter((item) => item.school === firstClass.school && gradeKey(item.grade) === gradeKey(firstClass.grade))
      : available;
    const back = action(ctx, '採点一覧に戻る', () => ctx.go('grading'));
    const save = action(ctx, '答案PDFを読み込む', async () => {
      if (busy) return;
      if (!year.trim() || fileRows.some(({ classId, files }) => !classId || !files.length)) {
        ctx.message('年度と、各クラスの答案PDFを指定してください。', true);
        return;
      }
      const issue = existing ? '' : criterionError(template);
      if (issue) {
        ctx.message(issue, true);
        return;
      }
      const importRows = fileRows.map(({ classId, files }) => ({ schoolClass: available.find(({ id }) => id === classId), files }));
      const context = { year: year.trim(), term, subject: template.subject, grade: firstClass?.grade || template.grade,
        termSource: term === initialTerm ? 'original' : 'manual' };
      const originalCohorts = existing?.cohorts;
      const previousFinished = existing?.finished;
      const originalSessions = ctx.state.sessions;
      const cohorts = [];
      busy = true;
      form.disabled = true;
      settings.disabled = true;
      save.disabled = true;
      try {
        for (const { schoolClass, files } of importRows) {
          const papers = [];
          for (const file of files) {
            const pages = await ctx.media.readPdf(file, (done, total) => {
              progress.textContent = `${schoolClass.name} / ${file.name}（${done}/${total}ページ）`;
            });
            if (!view.isConnected) return;
            if (!pages.length) throw new Error(`${file.name} に読み込めるページがありません。`);
            const scans = pages.map((page, index) => ({ ...page, sourceFile: file.name, sourcePage: index + 1 }));
            papers.push(...groupScanPages(scans, template.pages.length));
          }
          cohorts.push(createCohort(schoolClass, papers, template.pages.length));
        }
        const session = existing ?? createSession(ctx.uid(), template, context, cohorts);
        if (existing) {
          existing.cohorts = [...existing.cohorts, ...cohorts];
          if (previousFinished) existing.finished = false;
        } else ctx.state.sessions = [...originalSessions, session];

        await ctx.save(session);
        ctx.message('答案PDFを読み込みました。');
        ctx.go('assign', { sessionId: session.id, classId: cohorts[0].classId });
      } catch (error) {
        if (existing) {
          existing.cohorts = originalCohorts;
          if (previousFinished) existing.finished = previousFinished;
        } else ctx.state.sessions = originalSessions;
        showImportError(ctx, error, '答案PDFを読み込めませんでした。');
      } finally {
        busy = false;
        form.disabled = false;
        settings.disabled = false;
        save.disabled = !available.length;
        progress.textContent = '';
      }
    }, 'primary');
    save.disabled = !available.length;
    const form = ctx.el('fieldset', { class: 'alpha-import-form stack' });
    const settings = ctx.sidebar ? ctx.el('fieldset', { class: 'alpha-import-form stack' }) : form;
    if (!existing && (inGradingMenu || templates.length > 1)) {
      settings.append(select(ctx, inGradingMenu ? '対象テスト' : '原本', templates.map(({ id, name }) => [id, name]),
        template.id, onTemplateChange ?? ((id) => ctx.go('newSession', { templateId: id }))));
    }
    if (!existing) {
      settings.append(ctx.el('div', { class: 'alpha-import-controls' },
        input(ctx, inGradingMenu ? '年度設定' : '年度', year, (control) => { year = control.value; }, { type: 'text', required: '' }),
        select(ctx, inGradingMenu ? '学期設定' : '学期', termOptions.map((value) => [value, value]), term, (value) => { term = value; })));
    }

    fileRows.forEach((record, index) => {
      const byOtherRows = new Set(fileRows.filter((item) => item !== record).map((item) => item.classId));
      const choices = (index === 0 ? available : compatible).filter((item) => !byOtherRows.has(item.id));
      const description = ctx.el('p', { class: 'muted' }, record.files.map((file) => file.name).join(' / '));
      if (!choices.length) return;
      form.append(ctx.el('div', { class: 'alpha-import-file-row stack' },
        ctx.el('div', { class: 'alpha-import-controls' },
          select(ctx, 'クラス', choices.map((item) => [item.id, classLabel(item)]), record.classId, (id) => {
            const previous = available.find((item) => item.id === record.classId);
            const nextClass = available.find((item) => item.id === id);
            record.classId = id;
            record.files = [];
            if (!index && (previous.school !== nextClass.school || gradeKey(previous.grade) !== gradeKey(nextClass.grade))) {
              fileRows.splice(1);
            }
            paint();
          }),
          input(ctx, 'クラスの答案PDF', '', (control) => {
            record.files = fileList(control);
            description.textContent = record.files.map((file) => file.name).join(' / ');
          }, { type: 'file', accept: '.pdf,application/pdf', multiple: '' }),
          index > 0 && action(ctx, 'このクラスを外す', () => { fileRows.splice(index, 1); paint(); })),
        description));
    });

    const addable = compatible.find(({ id }) => !fileRows.some(({ classId }) => classId === id));
    if (addable) settings.append(action(ctx, 'クラスを追加', () => {
      fileRows.push({ classId: addable.id, files: [] });
      paint();
    }));
    form.append(ctx.el('div', { class: 'toolbar alpha-import-submit' }, save));

    const paperInfo = `${template.name} · 1人 ${template.pages.length} ページ`;
    const title = inGradingMenu ? ctx.el('div', { class: 'alpha-import-heading' },
      ctx.el('h2', {}, '答案を読み込む'), ctx.el('p', { class: 'muted' }, paperInfo)) :
      heading(ctx, existing ? 'クラスの答案を追加' : '答案PDFを読み込む', paperInfo);
    const navigation = ctx.el('div', { class: 'toolbar' }, back);
    const uploads = ctx.el('section', { class: 'panel stack' },
      available.length ? ctx.el('p', { class: 'muted' }, 'クラス別に、出席番号順の答案PDFを選びます。') :
        ctx.el('p', { class: 'notice' }, '取り込みに使える名簿がありません。クラス・学年・名簿を確認してください。'),
      form, progress);
    if (ctx.sidebar) {
      ctx.sidebar.replaceChildren(ctx.el('section', { class: 'panel stack' }, navigation, settings));
      view.replaceChildren(title, uploads);
    } else if (inGradingMenu) {
      uploads.prepend(title);
      view.replaceChildren(uploads);
    } else {
      view.replaceChildren(title, navigation, uploads);
    }
  }

  paint();
}


function rosterName(row) {
  return [row.no, row.name].filter((value) => value !== '' && value != null).join(' ');
}

function rowState(row) {
  if (row.absent) return ['欠席', 'is-absent'];
  const count = row.pages.filter(Boolean).length;
  if (!count) return ['答案なし', 'is-empty'];
  if (count < row.pages.length) return [row.confirmed ? '確定・ページ不足' : 'ページ不足', 'is-warning'];
  return row.confirmed ? ['確定', 'is-confirmed'] : ['未確認', 'is-pending'];
}

function duplicateScanImages(cohort) {
  const seen = new Set();
  const repeats = new Set();
  for (const pages of [...cohort.rows.map((row) => row.pages), ...cohort.unassigned]) {
    for (const page of pages) {
      const image = page?.dataUrl;
      if (typeof image !== 'string' || !image) continue;
      if (seen.has(image)) repeats.add(image);
      else seen.add(image);
    }
  }
  return repeats;
}

function identityPreview(ctx, template, row, observe) {
  const regions = template.regions.filter(({ kind }) => kind === 'identity');
  const available = regions.filter(({ page }) => row.pages[page]);
  if (!available.length) {
    return ctx.el('span', { class: 'muted' }, !hasPaper(row.pages) ? '—' : regions.length ? '該当ページなし' : '記名欄未設定');
  }
  return ctx.el('div', { class: 'alpha-import-crops' }, ...available.map((region) => {
    const title = region.label || 'クラス・番号・名前';
    const crop = ctx.el('div', { class: 'alpha-import-crop' });
    const load = () => ctx.media.crop(row.pages[region.page], region, { maxEdge: 320 }).then((image) => {
      image.setAttribute('role', 'img');
      image.setAttribute('aria-label', title);
      crop.replaceChildren(image);
    }).catch(() => { crop.textContent = '画像を表示できませんでした。'; });
    observe(crop, load);
    return ctx.el('div', {}, ctx.el('span', { class: 'muted' }, title), crop);
  }));
}

function snapshotCohort(cohort) {
  return {
    rows: cohort.rows.map((row) => ({ ...row, pages: [...row.pages], grades: { ...row.grades } })),
    unassigned: cohort.unassigned.map((pages) => [...pages]),
    unassignedGrades: cohort.unassignedGrades?.map((grades) => ({ ...grades })),
  };
}

function assignmentLocation(key) {
  if (key === 'new') return {};
  const [kind, index] = key.split(':');
  return kind === 'row' ? { row: Number(index) } : { pool: Number(index) };
}

function sourceDescription(page) {
  return [page.sourceFile, page.sourcePage ? `PDFの${page.sourcePage}ページ目` : ''].filter(Boolean).join(' / ');
}

function paperEditor(ctx, session, cohort, location, actions, sidebar = null) {
  const record = readAssignment(cohort, location);
  if (!record) return null;
  const paperTitle = location.row != null ? rosterName(record) : `未割り当て ${location.pool + 1}`;
  const detail = ctx.el('section', { class: 'panel stack alpha-import-detail', tabindex: '-1' });
  const content = ctx.el('div', { class: 'stack' });
  const pageControls = ctx.el('div', { class: 'toolbar' });
  const pageOptions = sidebar ? ctx.el('div', { class: 'stack' }) : null;
  const operations = sidebar ?? detail;
  const rowTargets = cohort.rows.flatMap((row, index) => row.absent ? [] : [[`row:${index}`, rosterName(row)]]);
  let slot = location.slot ?? 0;
  let showOriginal = false;

  const titleBar = ctx.el('div', { class: 'alpha-import-titlebar' }, ctx.el('h2', {}, paperTitle),
    action(ctx, '閉じる', actions.close));
  detail.append(titleBar);

  const moveTargets = rowTargets.filter(([key]) => key !== `row:${location.row}`);
  if (moveTargets.length && hasPaper(record.pages)) {
    let destination = moveTargets[0][0];
    operations.append(ctx.el('div', { class: 'alpha-import-controls' },
      select(ctx, '答案一式の移動先', moveTargets, destination, (value) => { destination = value; }),
      action(ctx, '移動・入れ替え', () => actions.commit(() =>
        reassignPaper(cohort, location, assignmentLocation(destination)), { close: true })),
      location.row != null && hasPaper(record.pages) && action(ctx, '割り当てを外す', () => actions.commit(() =>
        reassignPaper(cohort, location, {}), { close: true }))));
  } else if (location.row != null && hasPaper(record.pages)) {
    operations.append(action(ctx, '割り当てを外す', () => actions.commit(() => reassignPaper(cohort, location, {}), { close: true })));
  }
  if (location.pool != null) {
    operations.append(action(ctx, '取り込みから除外', () => {
      if (!globalThis.confirm('この答案一式を今回の取り込みから除外しますか。')) return;
      return actions.commit(() => {
        const papers = currentPool(cohort);
        papers.splice(location.pool, 1);
        writePool(cohort, papers);
        return true;
      }, { close: true });
    }, 'danger'));
  }

  if (sidebar) {
    sidebar.append(pageControls, pageOptions);
    detail.append(content);
  } else {
    detail.append(pageControls, content);
  }

  function selectPage(index) {
    slot = index;
    location.slot = index;
    pageControls.replaceChildren(...session.template.pages.map((_, pageIndex) => action(ctx,
      `${pageIndex + 1}ページ${record.pages[pageIndex] ? '' : '（不足）'}`,
      () => selectPage(pageIndex), pageIndex === slot ? 'primary' : '')));
    const page = record.pages[slot];
    const original = session.template.pages[slot];
    const destinationTargets = [
      ...rowTargets,
      ...cohort.unassigned.map((_, index) => [`pool:${index}`, `未割り当て ${index + 1}`]),
      ['new', '新たに未割り当てに置く'],
    ];
    const other = destinationTargets.find(([key]) => key !== `row:${location.row}` && key !== `pool:${location.pool}`);
    let destination = other?.[0] ?? 'new';
    let targetSlot = slot;
    const exchange = ctx.el('div', { class: 'alpha-import-controls' },
      select(ctx, 'ページの移動先', destinationTargets, destination, (value) => { destination = value; }),
      select(ctx, '移動先のページ欄', session.template.pages.map((_, index) => [index, `${index + 1}ページ目`]),
        targetSlot, (value) => { targetSlot = Number(value); }),
      action(ctx, 'ページを移動・交換', () => {
        const target = { ...assignmentLocation(destination), slot: targetSlot };
        const peer = readAssignment(cohort, target);
        const affected = (entry, index) => session.template.regions.some((region) =>
          region.kind === 'answer' && region.page === index && hasGradeContent(entry?.grades?.[region.id]));
        if ((affected(record, slot) || affected(peer, targetSlot))
          && !globalThis.confirm('交換するページについて採点済みの設問があれば、その採点を取り消します。続けますか。')) return;
        return actions.commit(() => exchangeScanPages(cohort, { ...location, slot }, target, session.template.regions), { close: true });
      }));
    if (!page) {
      const missing = ctx.el('p', { class: 'notice' }, `${slot + 1}ページ目の答案がありません。`);
      if (pageOptions) {
        pageOptions.replaceChildren(exchange);
        content.replaceChildren(missing);
      } else {
        content.replaceChildren(missing, exchange);
      }
      return;
    }

    const draft = { ...page };
    const pageRegions = session.template.regions.filter((region) => region.page === slot);
    function saveCorrection(corrected) {
      const orientationChanged = normalizeRotation(Number(corrected.rotation) || 0) !== normalizeRotation(Number(page.rotation) || 0);
      const graded = pageRegions.some((region) => region.kind === 'answer' && hasGradeContent(record.grades?.[region.id]));
      if (orientationChanged && graded
        && !globalThis.confirm('採点済みのページを回転します。変更後に採点と注釈の位置を確認してください。続けますか。')) return;
      return actions.commit(() =>
        applyPageCorrection(record, slot, corrected, pageRegions, ctx.media.reprojectPoint), { invalidate: false });
    }
    const preview = ctx.el('div', { class: 'alpha-import-adjustment-preview' });
    let frameScheduled = false;
    function paintPreview() {
      const { stage, layer } = pagePreview(ctx, draft, `補正後の答案 ${slot + 1}ページ目`, 'is-alignment',
        ctx.media.pageSize(original));
      if (showOriginal) {
        const reference = ctx.el('div', { class: 'alpha-import-reference' });
        withPreview(ctx, original, { maxEdge: 1200 }, reference, '重ね合わせた原本');
        layer.append(reference);
      }
      const regionLayer = ctx.el('div', { class: 'alpha-import-overlay' });
      layer.append(regionLayer);
      drawEmphasis(ctx, regionLayer, pageRegions);
      preview.replaceChildren(stage);
    }
    function schedulePreview() {
      if (frameScheduled) return;
      frameScheduled = true;
      const frame = globalThis.requestAnimationFrame ?? ((callback) => setTimeout(callback, 16));
      frame(() => {
        frameScheduled = false;
        if (preview.isConnected) paintPreview();
      });
    }

    function adjustmentInput(key, label, min, max, step, scale) {
      return input(ctx, label, Number(((draft[key] ?? 0) * scale).toFixed(2)), (control) => {
        if (!Number.isFinite(control.valueAsNumber)) return;
        draft[key] = clamp(control.valueAsNumber, min, max) / scale;
        schedulePreview();
      }, { type: 'number', min, max, step });
    }
    const adjust = ctx.el('div', { class: 'stack alpha-import-adjustment' },
      ctx.el('h3', {}, '位置・傾き補正'),
      ctx.el('p', { class: 'muted' }, sourceDescription(page)),
      select(ctx, '回転', [0, 90, 180, 270].map((degrees) => [degrees, `${degrees}°`]), draft.rotation ?? 0, (degrees) => {
        draft.rotation = Number(degrees);
        schedulePreview();
      }),
      ctx.el('div', { class: 'alpha-import-controls' },
        adjustmentInput('shiftX', '横のずれ（%）', -100, 100, .1, 100),
        adjustmentInput('shiftY', '縦のずれ（%）', -100, 100, .1, 100),
        adjustmentInput('angle', '傾き（°）', -45, 45, .1, 1)),
      checkbox(ctx, '原本を重ねる', showOriginal, (checked) => { showOriginal = checked; schedulePreview(); }),
      ctx.el('div', { class: 'toolbar' },
        action(ctx, '補正を保存', () => saveCorrection({ ...draft }), 'primary'),
        action(ctx, '補正をリセット', () => saveCorrection({ ...draft, rotation: 0, shiftX: 0, shiftY: 0, angle: 0 }))));

    if (pageOptions) {
      pageOptions.replaceChildren(adjust, exchange);
      content.replaceChildren(preview);
    } else {
      content.replaceChildren(ctx.el('div', { class: 'alpha-import-editor' }, preview, adjust), exchange);
    }
    paintPreview();
  }

  selectPage(slot);
  return detail;
}

function assignmentDragGhost(ctx, paperTile) {
  const ghost = ctx.el('div', { class: 'alpha-assignment-tile-ghost', 'aria-hidden': 'true' });
  const source = paperTile.querySelector('.alpha-import-crop canvas');
  if (source?.width && source.height) {
    const preview = ctx.el('canvas', { width: source.width, height: source.height });
    const pen = preview.getContext('2d');
    if (pen) {
      pen.drawImage(source, 0, 0);
      ghost.append(preview);
      return ghost;
    }
  }
  ghost.textContent = '答案';
  return ghost;
}

function createAssignmentDrag(ctx, view, canStart, canDrop, drop) {
  let drag = null;
  let ignoreClickFor = null;

  function targetAt(event) {
    const paperTile = view.ownerDocument.elementFromPoint(event.clientX, event.clientY)?.closest('.alpha-assignment-paper-tile');
    const row = paperTile?.closest('tr[data-alpha-assignment-row]');
    const index = Number(row?.getAttribute('data-alpha-assignment-row'));
    return row && view.contains(paperTile) && canDrop(drag.index, index) ? { paperTile, index } : null;
  }

  function highlight(target) {
    const paperTile = target?.paperTile;
    if (paperTile === drag.target) return;
    drag.target?.classList.remove('is-drop-target');
    paperTile?.classList.add('is-drop-target');
    drag.target = paperTile;
  }

  function drawDrag() {
    drag.ghost.style.left = Math.min(drag.clientX + 12, drag.viewport.innerWidth - drag.ghost.offsetWidth - 8) + 'px';
    drag.ghost.style.top = Math.min(drag.clientY + 14, drag.viewport.innerHeight - drag.ghost.offsetHeight - 8) + 'px';
    highlight(targetAt(drag));
  }

  function scrollDrag() {
    if (!view.isConnected) {
      cancel();
      return;
    }
    const { viewport, scrollBox, clientY } = drag;
    const box = scrollBox?.getBoundingClientRect();
    const header = view.ownerDocument.querySelector('.topbar')?.getBoundingClientRect();
    const top = Math.max(header?.bottom ?? 0, box?.top ?? 0);
    const bottom = Math.min(box?.bottom ?? viewport.innerHeight, viewport.innerHeight);
    const edge = Math.min(54, (bottom - top) / 3);
    if (edge > 0 && clientY >= top - edge && clientY <= bottom + edge) {
      const delta = clientY < top + edge ? -Math.min(18, Math.ceil((top + edge - clientY) / 3))
        : clientY > bottom - edge ? Math.min(18, Math.ceil((clientY - bottom + edge) / 3)) : 0;
      if (delta && scrollBox) scrollBox.scrollTop += delta;
      else if (delta) viewport.scrollBy(0, delta);
    }
    highlight(targetAt(drag));
    drag.frame = viewport.requestAnimationFrame(scrollDrag);
  }

  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    cancel();
  }

  function cancel() {
    if (!drag) return;
    const { handle, paperTile, pointerId, viewport, frame, target, ghost } = drag;
    drag = null;
    if (frame != null) viewport.cancelAnimationFrame(frame);
    paperTile.classList.remove('is-dragging');
    target?.classList.remove('is-drop-target');
    ghost?.remove();
    viewport.removeEventListener('keydown', onKey, true);
    viewport.removeEventListener('blur', cancel);
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  }

  function bind(handle, index) {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag || !canStart(index)) return;
      const viewport = view.ownerDocument?.defaultView;
      const paperTile = handle.closest('.alpha-assignment-paper-tile');
      if (!viewport || !paperTile) return;
      ignoreClickFor = null;
      const wrap = handle.closest('.table-wrap');
      const scrollBox = wrap && wrap.scrollHeight > wrap.clientHeight + 1 ? wrap : null;
      drag = {
        handle, paperTile, viewport, index, scrollBox, pointerId: event.pointerId,
        startX: event.clientX, startY: event.clientY,
      };
      handle.setPointerCapture(event.pointerId);
      viewport.addEventListener('keydown', onKey, true);
      viewport.addEventListener('blur', cancel);
    });
    handle.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const { clientX, clientY } = event;
      if (!drag.ghost && Math.hypot(clientX - drag.startX, clientY - drag.startY) < 7) return;
      event.preventDefault();
      if (!drag.ghost) {
        ignoreClickFor = index;
        drag.paperTile.classList.add('is-dragging');
        drag.ghost = assignmentDragGhost(ctx, drag.paperTile);
        view.append(drag.ghost);
        drag.frame = drag.viewport.requestAnimationFrame(scrollDrag);
      }
      Object.assign(drag, { clientX, clientY });
      drawDrag();
    });
    handle.addEventListener('pointerup', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const target = drag.ghost && targetAt(event);
      cancel();
      if (target) return drop(index, target.index);
    });
    for (const eventName of ['pointercancel', 'lostpointercapture']) {
      handle.addEventListener(eventName, (event) => {
        if (event.pointerId === drag?.pointerId) cancel();
      });
    }
  }

  function consumeClick(event, index) {
    if (event.detail === 0 || ignoreClickFor !== index) return false;
    ignoreClickFor = null;
    return true;
  }

  return { bind, cancel, consumeClick };
}

export function renderAssignments(ctx, sessionId, classId, studentId) {
  const view = mount(ctx);
  const session = ctx.state.sessions.find(({ id }) => id === sessionId);
  const cohort = session?.cohorts.find((item) => item.classId === classId) ?? session?.cohorts[0];
  if (!cohort) {
    const back = action(ctx, '採点一覧に戻る', () => ctx.go('grading'));
    view.append(heading(ctx, '確認と修正'), ctx.el('p', { class: 'notice' }, '確認できる答案がありません。'));
    if (ctx.sidebar) ctx.sidebar.replaceChildren(ctx.el('section', { class: 'panel stack' }, back));
    else view.append(back);
    return;
  }

  const addedIndex = studentId == null ? -1 : cohort.rows.findIndex((row) =>
    row.studentId === studentId && !row.absent && hasPaper(row.pages));
  let active = addedIndex < 0 ? undefined : { row: addedIndex };
  let swapRow = null;
  let busy = false;
  let observer;
  const loaders = new WeakMap();
  const Observer = globalThis.IntersectionObserver;
  const drag = createAssignmentDrag(ctx, view, (index) => !busy && canSwap(index), canDrop, swapAnswers);

  function canDrop(from, to) {
    const row = cohort.rows[to];
    return Boolean(row && from !== to && !row.absent);
  }

  function canSwap(index) {
    const row = cohort.rows[index];
    return Boolean(row && !row.absent && hasPaper(row.pages) && cohort.rows.some((_, to) => canDrop(index, to)));
  }

  function focusSwapButton(index) {
    view.querySelector?.(`button[data-alpha-assignment-swap-row="${index}"]`)?.focus({ preventScroll: true });
  }

  async function swapAnswers(from, to) {
    if (busy || !canSwap(from) || !canDrop(from, to)) return;
    await commit(() => {
      if (!reassignPaper(cohort, { row: from }, { row: to })) return false;
      swapRow = null;
      return true;
    }, { close: true });
    focusSwapButton(hasPaper(cohort.rows[from].pages) ? from : to);
  }

  function observe(target, load) {
    if (!observer) return void load();
    loaders.set(target, load);
    observer.observe(target);
  }

  async function commit(mutate, { close = false, invalidate = true } = {}) {
    if (busy) return;
    const before = snapshotCohort(cohort);
    if (!mutate()) {
      ctx.message('使用できる答案と移動先を確認してください。', true);
      return;
    }
    busy = true;
    const previousFinished = session.finished;
    if (invalidate && previousFinished) session.finished = false;
    view.setAttribute('aria-busy', 'true');
    try {
      await ctx.save(session);
      if (close) active = null;
    } catch (error) {
      Object.assign(cohort, before);
      if (previousFinished) session.finished = previousFinished;
      showImportError(ctx, error, '割り当てを保存できませんでした。');
    } finally {
      busy = false;
      view.setAttribute('aria-busy', 'false');
      if (view.isConnected) paint();
    }
  }

  function open(location) {
    active = location;
    paint();
    const editor = view.querySelector?.('.alpha-import-detail');
    editor?.focus({ preventScroll: true });
    editor?.scrollIntoView({ block: 'nearest' });
  }

  function paint() {
    drag.cancel();
    observer?.disconnect();
    if (Observer) {
      observer = new Observer((entries) => {
        entries.filter(({ isIntersecting }) => isIntersecting).forEach(({ target }) => {
          observer.unobserve(target);
          loaders.get(target)?.();
          loaders.delete(target);
        });
      }, { rootMargin: '240px' });
    }

    const confirmable = cohort.rows.some((row) => row.confirmed && !row.absent && hasPaper(row.pages));
    const grade = action(ctx, '採点に進む', () => ctx.go('grade', { sessionId, classId: cohort.classId }), 'primary');
    grade.disabled = !confirmable;
    const bar = ctx.el('div', { class: 'toolbar' },
      action(ctx, '採点一覧に戻る', () => ctx.go('grading')),
      session.cohorts.length > 1 && select(ctx, 'クラス', session.cohorts.map((item) => [item.classId, classLabel(item)]),
        cohort.classId, (id) => ctx.go('assign', { sessionId, classId: id })),
      lateEligibleRows(cohort).length > 0 && action(ctx, '欠席者の答案を追加', () =>
        ctx.go('lateAnswers', { sessionId, classId: cohort.classId })),
      grade);

    const duplicateImages = duplicateScanImages(cohort);
    const duplicateNotice = (pages) => pages.some((page) => duplicateImages.has(page?.dataUrl))
      ? ctx.el('small', { class: 'badge is-warning', title: '同じ画像が含まれています。答案を開いて確認してください。' }, '重複の可能性')
      : null;
    const confirmed = cohort.rows.filter((row) => row.confirmed).length;
    const shortage = cohort.rows.filter((row) => !row.absent && row.pages.some((page) => !page)).length;
    const incompletePool = cohort.unassigned.filter((pages) => pages.some((page) => !page)).length;
    const summary = ctx.el('p', { class: 'notice' },
      `確定 ${confirmed}人 / 名簿 ${cohort.rows.length}人 · 答案なし・ページ不足 ${shortage}人 · 未割り当て ${cohort.unassigned.length}件`,
      incompletePool ? `（うちページ不足 ${incompletePool}件）` : '');

    if (!canSwap(swapRow)) swapRow = null;

    const rows = cohort.rows.map((row, index) => {
      const [status, style] = rowState(row);
      const confirm = action(ctx, row.confirmed ? '確定を解除' : '確定', () => commit(() => {
        row.confirmed = !row.confirmed;
        return true;
      }));
      confirm.disabled = row.absent || !hasPaper(row.pages);
      const detail = action(ctx, '答案を開く', () => open({ row: index }));
      detail.disabled = row.absent;
      const swapOpen = swapRow === index;
      const swapId = 'alpha-assignment-swap-' + index;
      const cancelSwap = () => {
        if (busy) return;
        swapRow = null;
        paint();
        focusSwapButton(index);
      };
      const swap = ctx.el('button', {
        type: 'button', class: 'alpha-assignment-tile', 'data-alpha-assignment-swap-row': String(index),
        'aria-label': 'この答案の移動先を選ぶ', 'aria-expanded': String(swapOpen),
        'aria-controls': swapOpen ? swapId : null, title: 'ドラッグで移動、クリックで移動先を選択',
        onclick: (event) => {
          if (drag.consumeClick(event, index) || busy || !canSwap(index)) return;
          if (swapOpen) {
            cancelSwap();
            return;
          }
          swapRow = index;
          paint();
          view.querySelector?.('select[data-alpha-assignment-swap-to]')?.focus({ preventScroll: true });
        },
      }, ctx.el('span', { class: 'alpha-assignment-tile-grip', 'aria-hidden': 'true' }, '⋮⋮'));
      swap.disabled = !canSwap(index);
      drag.bind(swap, index);

      let swapControls = null;
      if (swapOpen) {
        let destination = '';
        const apply = action(ctx, '入れ替える', () => {
          if (busy || destination === '') return;
          apply.disabled = true;
          return swapAnswers(index, Number(destination));
        }, 'primary');
        apply.setAttribute('data-alpha-assignment-apply-swap', '');
        apply.disabled = true;
        const targets = cohort.rows.flatMap((candidate, other) => canDrop(index, other)
          ? [[String(other), `${rosterName(candidate)}（${rowState(candidate)[0]}）`]] : []);
        swapControls = ctx.el('div', { class: 'stack', id: swapId },
          select(ctx, '入れ替え先の児童', [['', '児童を選択'], ...targets], destination, (value) => {
            destination = value;
            apply.disabled = value === '';
          }, { 'data-alpha-assignment-swap-to': '' }),
          ctx.el('p', { class: 'muted' }, '答案と採点内容をまとめて入れ替え、2人分の確定を解除します。'),
          ctx.el('div', { class: 'toolbar' }, apply, action(ctx, '取り消し', cancelSwap)));
      }

      return ctx.el('tr', { 'data-alpha-assignment-row': String(index) },
        ctx.el('td', {}, String(row.no ?? '')),
        ctx.el('th', { scope: 'row' }, row.name),
        ctx.el('td', { class: 'alpha-assignment-tile-cell' },
          ctx.el('div', { class: 'alpha-assignment-paper-tile', role: 'group', 'aria-label': '答案' },
            ctx.el('div', { class: 'alpha-assignment-paper-identity' }, identityPreview(ctx, session.template, row, observe)),
            ctx.el('div', { class: 'alpha-assignment-paper-status' }, ctx.el('span', { class: `badge ${style}` }, status),
              duplicateNotice(row.pages),
              ctx.el('small', { class: 'alpha-import-page-count' }, `${row.pages.filter(Boolean).length} / ${row.pages.length}ページ`)),
            ctx.el('div', { class: 'alpha-assignment-paper-actions alpha-import-row-actions' }, detail, confirm,
              !hasGrades(row) ? checkbox(ctx, '欠席', row.absent, (checked) => commit(() =>
                setRowAbsence(cohort, index, checked))) : ctx.el('span', { class: 'muted' }, '採点済み')),
            swap),
          swapControls));
    });

    const pending = cohort.rows.filter((row) => !row.confirmed && !row.absent && session.template.pages.length > 0
      && session.template.pages.every((_, index) => Boolean(row.pages[index])));
    const confirmAll = ctx.el('button', {
      type: 'button', class: 'primary', 'data-alpha-confirm-all': '', title: '全ページが揃った未確認の答案を確定します',
      onclick: () => {
        if (busy || !pending.length) return;
        confirmAll.disabled = true;
        return commit(() => {
          for (const row of pending) row.confirmed = true;
          return true;
        });
      },
    }, '全員分を確定');
    confirmAll.disabled = busy || !pending.length;
    const roster = ctx.el('section', { class: 'panel stack' },
      ctx.el('div', { class: 'alpha-import-roster-heading' }, ctx.el('h2', {}, '出席番号順'), confirmAll),
      ctx.el('div', { class: 'table-wrap' }, ctx.el('table', { class: 'alpha-import-table' },
        ctx.el('thead', {}, ctx.el('tr', {},
          ctx.el('th', { scope: 'col' }, '番号'),
          ctx.el('th', { scope: 'col' }, '氏名'),
          ctx.el('th', { scope: 'col', 'aria-label': '答案の確認と移動' },
            ctx.el('div', { class: 'alpha-assignment-paper-heading' },
              ...['記名欄の筆跡', '状態', '確認・修正', '答案の移動'].map((text) => ctx.el('span', {}, text)))))),
        ctx.el('tbody', {}, ...rows))));

    const pool = ctx.el('section', { class: 'panel stack' }, ctx.el('h2', {}, '未割り当て'));
    if (cohort.unassigned.length) {
      pool.append(ctx.el('ul', { class: 'alpha-import-pool' }, ...cohort.unassigned.map((pages, index) =>
        ctx.el('li', {}, ctx.el('span', {}, `${index + 1} · ${pages.filter(Boolean).length} / ${pages.length}ページ`),
          duplicateNotice(pages), action(ctx, '答案を開く', () => open({ pool: index }))))));
    }
    const progress = ctx.el('p', { 'aria-live': 'polite', class: 'muted' });
    const upload = input(ctx, 'このクラスの答案PDFを追加', '', async (control) => {
      if (busy || !control.files?.length) return;
      const files = fileList(control);
      control.disabled = true;
      busy = true;
      const papers = [];
      try {
        for (const file of files) {
          const pages = await ctx.media.readPdf(file, (done, total) => {
            progress.textContent = `${file.name}（${done}/${total}ページ）`;
          });
          if (!view.isConnected) return;
          papers.push(...groupScanPages(pages.map((page, index) => ({
            ...page, sourceFile: file.name, sourcePage: index + 1,
          })), session.template.pages.length));
        }
        if (!papers.length) throw new Error('答案PDFにページがありません。');
      } catch (error) {
        showImportError(ctx, error, '答案PDFを追加できませんでした。');
        return;
      } finally {
        busy = false;
        control.disabled = false;
        control.value = '';
        progress.textContent = '';
      }
      await commit(() => {
        writePool(cohort, [...currentPool(cohort), ...papers.map((pages) => ({ pages, grades: {} }))]);
        return true;
      }, { invalidate: false });
    }, { type: 'file', accept: '.pdf,application/pdf', multiple: '' });
    const paperControls = active && ctx.sidebar ? ctx.el('section', { class: 'panel stack alpha-import-side-controls' },
      ctx.el('h2', {}, '答案の操作')) : null;
    const editor = active && paperEditor(ctx, session, cohort, active, {
      commit,
      close: () => { active = null; paint(); },
    }, paperControls);

    const title = heading(ctx, '確認と修正', `${session.name} · ${classLabel(cohort)}`);
    if (ctx.sidebar) {
      ctx.sidebar.replaceChildren(ctx.el('section', { class: 'panel stack' }, bar, summary),
        ...(paperControls ? [paperControls] : []), ctx.el('section', { class: 'panel stack' }, upload, progress));
      view.replaceChildren(title, ...(editor ? [editor] : []), roster, pool);
    } else {
      pool.append(upload, progress);
      view.replaceChildren(title, bar, summary, ...(editor ? [editor] : []), roster, pool);
    }
  }

  paint();
}

