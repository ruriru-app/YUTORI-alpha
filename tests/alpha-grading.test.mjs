import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { questionRegions, studentResult } from "../alpha-grading.mjs";

const written = { id: "written", kind: "answer", page: 0, points: 4, criterion: "思考・判断・表現" };
const choice = { id: "choice", kind: "answer", page: 1, points: 2, criterion: "知識・技能" };
const vocabulary = { id: "vocabulary", kind: "answer", page: 1, points: 3, criterion: "知識・技能" };
const template = {
  pages: [{ id: "front" }, { id: "back" }],
  criteria: ["知識・技能", "思考・判断・表現", "主体的に学習に取り組む態度"],
  regions: [written, { id: "name", kind: "identity" }, choice, { id: "key", kind: "model" }, vocabulary],
};

const submitted = {
  confirmed: true,
  pages: [{ id: "answer-front" }, { id: "answer-back" }],
  grades: {},
};

describe("questionRegions", () => {
  test("keeps only answer regions in the template order", () => {
    assert.deepEqual(questionRegions(template), [written, choice, vocabulary]);
  });
});

describe("studentResult", () => {
  test("scores all three marks and includes every registered criterion", () => {
    const row = {
      ...submitted,
      grades: {
        written: { mark: "partial", points: 2.5 },
        choice: { mark: "ok", points: 0 },
        vocabulary: { mark: "ng", points: 3 },
        unexpected: { mark: "ok", points: 100 },
      },
    };
    assert.deepEqual(studentResult(template, row), {
      status: "complete",
      points: 4.5,
      max: 9,
      byCriterion: {
        "知識・技能": { points: 2, max: 5 },
        "思考・判断・表現": { points: 2.5, max: 4 },
        "主体的に学習に取り組む態度": { points: 0, max: 0 },
      },
    });
  });

  test("counts a scored zero while an annotated-only answer remains ungraded", () => {
    const result = studentResult(template, {
      ...submitted,
      grades: { written: { mark: "ng", points: 0 }, choice: { notes: [{ kind: "text", text: "再確認" }] } },
    });
    assert.equal(result.status, "partial");
    assert.equal(result.points, 0);
    assert.equal(studentResult(template, submitted).status, "ungraded");
  });

  test("reports missing for an incomplete or unconfirmed submission despite old marks", () => {
    const grades = {
      written: { mark: "ok", points: 4 },
      choice: { mark: "ok", points: 2 },
      vocabulary: { mark: "ok", points: 3 },
    };
    const incomplete = studentResult(template, { ...submitted, pages: [submitted.pages[0]], grades });
    assert.equal(incomplete.status, "missing");
    assert.equal(incomplete.points, 4);
    const unconfirmed = studentResult(template, { ...submitted, confirmed: false, grades });
    assert.equal(unconfirmed.status, "missing");
    assert.equal(unconfirmed.points, 0);
  });

  test("reports absent without awarding stale marks", () => {
    const result = studentResult(template, { absent: true, grades: { written: { mark: "ok" } } });
    assert.equal(result.status, "absent");
    assert.equal(result.points, 0);
    assert.equal(result.max, 9);
  });

  test("bounds partial credit and uses the rubric record for unusual criterion names", () => {
    const rubric = {
      criteria: ["__proto__"],
      pages: [submitted.pages[0]],
      regions: [{ ...written, criterion: "__proto__" }],
    };
    const run = points => studentResult(rubric, { ...submitted, grades: { written: { mark: "partial", points } } });
    assert.equal(run(-1).points, 0);
    assert.equal(run(Infinity).points, 0);
    assert.equal(run(99).points, 4);
    assert.deepEqual(run(2).byCriterion, { ["__proto__"]: { points: 2, max: 4 } });
  });
});

test("changing or clearing a mark preserves its annotations", async () => {
  const { setQuestionGrade } = await import("../alpha-grading.mjs");
  const notes = [{ kind: "line", x: 0.22, y: 0.41, x2: 0.32, y2: 0.41 }];
  const row = { grades: { written: { mark: "ng", points: 0, notes } } };

  setQuestionGrade(row, written, "partial", 1.5);
  assert.deepEqual(row.grades.written, { mark: "partial", points: 1.5, notes });
  setQuestionGrade(row, written, "");
  assert.deepEqual(row.grades.written, { points: 0, notes });
});

test("completion of all confirmed present rows is required across classes", async () => {
  const { gradingProgress } = await import("../alpha-grading.mjs");
  const grades = { written: { mark: "ok" }, choice: { mark: "ok" }, vocabulary: { mark: "ng" } };
  const session = {
    template,
    cohorts: [
      { rows: [{ ...submitted, grades }, { absent: true }] },
      { rows: [{ ...submitted }, { ...submitted, grades, confirmed: false }] },
    ],
  };
  assert.deepEqual(gradingProgress(session), { complete: 1, partial: 0, ungraded: 1, absent: 1, missing: 1, ready: false });
  session.cohorts[1].rows = [{ ...submitted, grades }];
  assert.deepEqual(gradingProgress(session), { complete: 2, partial: 0, ungraded: 0, absent: 1, missing: 0, ready: true });
});

test("annotation positions use fractions of the displayed answer page", async () => {
  const { pagePoint } = await import("../alpha-grading.mjs");
  const screenBounds = { left: 300, top: 50, width: 200, height: 400 };
  assert.deepEqual(pagePoint(350, 350, screenBounds), { x: 0.25, y: 0.75 });
  assert.deepEqual(pagePoint(501, 20, screenBounds), { x: 1, y: 0 });
});

test("keeps valid small fractional scores when adding points", () => {
  const tiny = { ...written, points: 0.000000001 };
  const more = { ...choice, page: 0, points: 0.000000002 };
  const rubric = { pages: [submitted.pages[0]], regions: [tiny, more] };
  const result = studentResult(rubric, { ...submitted, grades: {
    written: { mark: "ok" }, choice: { mark: "ok" },
  } });
  assert.equal(result.points, 0.000000003);
  assert.equal(result.max, 0.000000003);
});

test("the palette toggles only the current matching pen mark and replaces a different mark", async () => {
  const { paletteStroke } = await import("../alpha-grading.mjs");
  assert.equal(paletteStroke(undefined, "ok"), "ok");
  assert.equal(paletteStroke({ mark: "ok" }, "ok"), "");
  assert.equal(paletteStroke({ mark: "ng" }, "partial"), "partial");
});

test("palette bulk marking selects only confirmed present answers without a mark on that question", async () => {
  const { unmarkedPaletteRows } = await import("../alpha-grading.mjs");
  const blank = structuredClone(submitted);
  const notesOnly = { ...submitted, grades: { written: { notes: [{ kind: "text", text: "再確認" }] } } };
  const partiallyMarked = { ...submitted, grades: { written: { mark: "partial", points: 0 } } };
  const otherQuestion = { ...submitted, grades: { choice: { mark: "ok", points: 2 } } };
  const absent = { ...submitted, absent: true };
  const pending = { ...submitted, confirmed: false };
  const missing = { ...submitted, pages: [null, submitted.pages[1]] };
  assert.deepEqual(unmarkedPaletteRows([blank, notesOnly, partiallyMarked, otherQuestion, absent, pending, missing], written),
    [blank, notesOnly, otherQuestion]);
});

test("the drag bounds leave the palette below the header and inside the viewport", async () => {
  const { boundPalettePosition } = await import("../alpha-grading.mjs");
  const viewport = { width: 1000, height: 700, headerBottom: 90 };
  assert.deepEqual(boundPalettePosition({ left: -20, top: 0 }, { width: 280, height: 112 }, viewport),
    { left: 8, top: 98 });
  assert.deepEqual(boundPalettePosition({ left: 900, top: 697 }, { width: 280, height: 112 }, viewport),
    { left: 712, top: 580 });
});
function gradeView(renderGrade, { grades = {}, save = async () => {}, active, additionalRows = [] } = {}) {
  const ownerDocument = { defaultView: { innerWidth: 1200, innerHeight: 800 }, querySelector: () => null };
  class GradeNode {
    constructor(tag, attrs = {}, children = []) {
      this.tag = tag;
      this.attrs = attrs;
      this.children = children;
      this.handlers = {};
      this.style = { setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } };
      this.dataset = {};
      this.ownerDocument = ownerDocument;
      this.isConnected = true;
    }
    addEventListener(event, callback) { this.handlers[event] = callback; }
    setAttribute(key, value) { this.attrs[key] = value; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    getBoundingClientRect() { return { width: 300, height: 100, top: 80, left: 892, right: 1192 }; }
    focus() { ownerDocument.activeElement = this; }
    select() {}
    async fire(event, extras = {}) { await this.handlers[event]?.({ target: this, preventDefault() {}, ...extras }); }
    find(match) {
      if (match(this)) return this;
      for (const child of this.children) {
        if (!(child instanceof GradeNode)) continue;
        const found = child.find(match);
        if (found) return found;
      }
      return null;
    }
  }
  const el = (tag, attrs, ...children) => new GradeNode(tag, attrs, children);
  const row = { ...structuredClone(submitted), grades, no: 1, name: "架空児童" };
  const session = { id: "session", name: "架空テスト", template, currentQuestions: { class: active },
    cohorts: [{ classId: "class", name: "1組", rows: [row, ...additionalRows] }] };
  const root = el("main", {});
  renderGrade({ root, el, state: { sessions: [session] }, save, message() {}, media: { crop: async () => el("canvas", {}) } },
    "session", "class");
  return { root, row, session, byLabel: (label) => root.find(node => node.attrs["aria-label"] === label),
    tab: (number) => root.find(node => node.attrs.role === "tab" && node.children[0] === String(number)),
    byClass: (className, tag) => root.find(node => (!tag || node.tag === tag) && node.attrs.class?.split(" ").includes(className)) };
}

test("pending bulk grading locks numeric tabs and the partial default, then restores them after a failed save", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  let rejectSave;
  let saves = 0;
  const save = () => {
    saves += 1;
    return new Promise((resolve, reject) => { rejectSave = reject; });
  };
  const { root, row, session, byLabel, tab } = gradeView(renderGrade, { save });
  const initial = byLabel("この設問の部分点初期値");
  const columns = byLabel("横方向の答案数");
  assert.equal(tab(1).attrs["aria-selected"], "true");
  assert.equal(tab(2).disabled, false);
  const pending = root.find(node => node.attrs["data-alpha-palette-fill"] === "ok").fire("click");
  assert.equal(row.grades.written.mark, "ok");
  assert.deepEqual([tab(1).disabled, tab(2).disabled, tab(3).disabled, initial.disabled, columns.disabled],
    [true, true, true, true, true]);

  await tab(2).fire("click");
  initial.valueAsNumber = 1;
  await initial.fire("change");
  assert.equal(tab(1).attrs["aria-selected"], "true");
  assert.equal(session.currentQuestions.class, undefined);
  assert.equal(initial.value, 2);
  columns.value = "8";
  await columns.fire("change");
  assert.equal(columns.value, "");
  assert.equal(session.gradingColumns, undefined);
  assert.equal(saves, 1);

  rejectSave(new Error("保存失敗"));
  await pending;
  assert.equal(row.grades.written, undefined);
  assert.deepEqual([tab(1).disabled, tab(2).disabled, tab(3).disabled, initial.disabled, columns.disabled],
    [false, false, false, false, false]);
});

test("number tabs preserve the current question and only the partial score is individually editable", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const grades = { choice: { mark: "partial", points: 1.25, notes: [] } };
  const { root, row, session, tab, byLabel, byClass } = gradeView(renderGrade, { active: "choice", grades });
  assert.deepEqual([tab(1).attrs["aria-selected"], tab(2).attrs["aria-selected"]], ["false", "true"]);
  assert.equal(byClass("grade-model"), null);
  assert.ok(byClass("grade-card-zoom", "button"));
  assert.equal(byClass("grade-controls"), null);

  const initial = byLabel("この設問の部分点初期値");
  initial.valueAsNumber = 1.5;
  await initial.fire("change");
  assert.equal(row.grades.choice.points, 1.25);
  const points = byClass("grade-card-points", "button");
  const field = byClass("grade-card-points", "input");
  assert.equal(points.hidden, false);
  assert.equal(points.textContent, "1.25");
  assert.equal(field.hidden, true);
  await points.fire("click");
  assert.equal(field.hidden, false);
  field.valueAsNumber = 1.75;
  await field.fire("keydown", { key: "Enter" });
  assert.equal(field.hidden, true);
  assert.equal(points.textContent, "1.75");
  assert.equal(row.grades.choice.points, 1.75);
  await points.fire("click");
  field.valueAsNumber = 0.5;
  await field.fire("keydown", { key: "Escape" });
  assert.equal(row.grades.choice.points, 1.75);
  assert.equal(field.hidden, true);

  await root.find(node => node.attrs["data-alpha-palette-mark"] === "partial").fire("click");
  await byClass("grade-crop", "button").fire("click");
  assert.equal(row.grades.choice.mark, undefined);
  await byClass("grade-crop", "button").fire("click");
  assert.deepEqual([row.grades.choice.mark, row.grades.choice.points], ["partial", 1.5]);

  await tab(2).fire("keydown", { key: "ArrowRight" });
  assert.equal(session.currentQuestions.class, "vocabulary");
  assert.equal(tab(3).attrs["aria-selected"], "true");
  await root.find(node => node.attrs["data-alpha-palette-mark"] === "ok").fire("click");
  await byClass("grade-crop", "button").fire("click");
  assert.equal(row.grades.vocabulary.mark, "ok");
  const card = byClass("grade-card");
  await card.fire("click", { target: { closest: () => byClass("grade-card-zoom", "button") } });
  assert.equal(row.grades.vocabulary.mark, "ok");
  await card.fire("click", { target: byClass("grade-card-head") });
  assert.equal(row.grades.vocabulary.mark, undefined);
  await card.fire("keydown", { key: "Enter" });
  assert.equal(row.grades.vocabulary.mark, "ok");
  assert.equal(byClass("grade-card-points", "button").hidden, true);
  assert.equal(byClass("grade-card-points", "input").hidden, true);
  await byClass("grade-crop", "button").fire("click");
  assert.equal(row.grades.vocabulary.mark, undefined);
});
test("manual grading columns match 1–14, persist across questions, and update existing cards", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const { row, session, tab, byLabel, byClass } = gradeView(renderGrade, { grades: { written: { mark: "ok", points: 4 } } });
  const columns = byLabel("横方向の答案数");
  const firstGrid = byClass("grade-grid");
  assert.equal(columns.children.length, 15);
  assert.equal(columns.children.at(-1).children[0], "14");
  assert.equal(firstGrid.dataset.columns, undefined);
  columns.value = "14";
  await columns.fire("change");
  assert.equal(session.gradingColumns, 14);
  assert.equal(firstGrid.dataset.columns, "14");
  assert.equal(firstGrid.style["--grade-chosen-columns"], "14");
  assert.equal(byClass("grade-grid"), firstGrid);
  assert.equal(row.grades.written.mark, "ok");

  await tab(2).fire("click");
  const nextGrid = byClass("grade-grid");
  assert.equal(nextGrid.dataset.columns, "14");
  columns.value = "";
  await columns.fire("change");
  assert.equal(nextGrid.dataset.columns, undefined);
  assert.equal(nextGrid.style["--grade-chosen-columns"], undefined);
  assert.equal(Object.hasOwn(session, "gradingColumns"), false);
  assert.equal(tab(2).attrs["aria-selected"], "true");
});
test("question tabs show completed grading and update through mark, bulk undo and missing answers", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const absent = { no: 2, name: "架空児童2", absent: true, confirmed: false, pages: [null, null] };
  const { root, row, tab, byClass } = gradeView(renderGrade, { active: "choice",
    grades: { written: { mark: "ok", points: 4 } }, additionalRows: [absent] });
  assert.equal(tab(1).attrs["data-complete"], "true");
  assert.equal(tab(1).children[1].textContent ?? tab(1).children[1].children[0], "✓");
  assert.equal(tab(1).children[1].hidden, false);
  assert.match(tab(1).attrs["aria-label"], /採点済み/);
  assert.equal(tab(2).attrs["data-complete"], "false");
  assert.equal(tab(2).children[1].hidden, true);

  await root.find(node => node.attrs["data-alpha-palette-fill"] === "ng").fire("click");
  assert.equal(tab(2).attrs["data-complete"], "true");
  await root.find(node => Object.hasOwn(node.attrs, "data-alpha-palette-undo")).fire("click");
  assert.equal(tab(2).attrs["data-complete"], "false");
  await byClass("grade-crop", "button").fire("click");
  assert.equal(row.grades.choice.mark, "ok");
  assert.equal(tab(2).attrs["data-complete"], "true");
  await byClass("grade-crop", "button").fire("click");
  assert.equal(tab(2).attrs["data-complete"], "false");

  const missing = { ...structuredClone(submitted), no: 2, name: "架空児童2", pages: [submitted.pages[0], null],
    grades: { written: { mark: "ok" }, choice: { mark: "ok" } } };
  const saved = gradeView(renderGrade, { grades: { written: { mark: "ok" }, choice: { mark: "ok" } }, additionalRows: [missing] });
  assert.equal(saved.tab(1).attrs["data-complete"], "true");
  assert.equal(saved.tab(2).attrs["data-complete"], "false");
});