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
test("pending bulk grading locks the question controls and a failed save restores their previous state", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const ownerDocument = { defaultView: { innerWidth: 1200, innerHeight: 800 }, querySelector: () => null };
  class GradeNode {
    constructor(tag, attrs = {}, children = []) {
      this.tag = tag;
      this.attrs = attrs;
      this.children = children;
      this.handlers = {};
      this.style = { setProperty() {} };
      this.dataset = {};
      this.ownerDocument = ownerDocument;
      this.isConnected = true;
    }
    addEventListener(event, callback) { this.handlers[event] = callback; }
    setAttribute(key, value) { this.attrs[key] = value; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    getBoundingClientRect() { return { width: 300, height: 100, top: 80, left: 892 }; }
    async fire(event) { await this.handlers[event]?.({ target: this }); }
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
  const row = { ...structuredClone(submitted), no: 1, name: "架空児童" };
  const session = { id: "session", name: "架空テスト", template, cohorts: [{ classId: "class", name: "1組", rows: [row] }] };
  const root = el("main", {});
  let rejectSave;
  let saves = 0;
  const save = () => {
    saves += 1;
    return new Promise((resolve, reject) => { rejectSave = reject; });
  };
  renderGrade({ root, el, state: { sessions: [session] }, save, message() {}, media: { crop: async () => el("canvas", {}) } },
    "session", "class");
  const byLabel = (label) => root.find(node => node.attrs["aria-label"] === label);
  const byText = (label) => root.find(node => node.tag === "button" && node.children[0] === label);
  const picker = byLabel("採点する設問");
  const initial = byLabel("この設問の部分点初期値");
  const previous = byText("前の設問");
  const next = byText("次の設問");
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, false);
  const pending = root.find(node => node.attrs["data-alpha-palette-fill"] === "ok").fire("click");
  assert.equal(row.grades.written.mark, "ok");
  assert.deepEqual([picker.disabled, initial.disabled, previous.disabled, next.disabled], [true, true, true, true]);

  picker.value = "1";
  await picker.fire("change");
  initial.valueAsNumber = 1;
  await initial.fire("change");
  assert.equal(picker.value, "0");
  assert.equal(initial.value, 2);
  assert.equal(saves, 1);

  rejectSave(new Error("保存失敗"));
  await pending;
  assert.equal(row.grades.written, undefined);
  assert.deepEqual([picker.disabled, initial.disabled, previous.disabled, next.disabled], [false, false, true, false]);
});