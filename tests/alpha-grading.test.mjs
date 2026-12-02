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
