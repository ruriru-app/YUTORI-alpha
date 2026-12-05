import test from "node:test";
import assert from "node:assert/strict";
import { studentResult } from "../alpha-grading.mjs";
import { scoreForRegion } from "../alpha-return.mjs";

test("applying original criteria redistributes saved points across the existing grading record", async () => {
  const { planOriginalCriteria } = await import("../alpha-criteria-sync.mjs");
  const pages = [{id: "front"}, {id: "back"}];
  const q1 = {id: "q1", kind: "answer", page: 0, points: 6, criterion: "知識", x: .1};
  const q2 = {id: "q2", kind: "answer", page: 1, points: 4, criterion: "知識"};
  const q3 = {id: "q3", kind: "answer", page: 1, points: 5, criterion: "思考"};
  const retired = {id: "retired", kind: "answer", page: 1, points: 3, criterion: "表現"};
  const score = {id: "thought", kind: "score", criterion: "思考", page: 0, scope: "all"};
  const row = {confirmed: true, pages, grades: {
    q1: {mark: "ok", points: 6, notes: [{kind: "text", text: "確認済み"}]},
    q2: {mark: "partial", points: 2}, q3: {mark: "ok", points: 5}, retired: {mark: "ng", points: 0},
  }};
  const snapshot = {id: "template", pages, criteria: ["知識", "思考", "表現"], regions: [q1, q2, q3, retired, score]};
  const record = {id: "graded", finished: true, cohorts: [{rows: [row]}], template: snapshot};
  const original = {...snapshot, criteria: ["知識", "思考"], regions: [
    q3, q2, {...q1, criterion: "思考", points: 12, x: .6},
    {...retired, id: "replacement", criterion: "思考"}, score,
  ]};
  const {updated, changes, missing} = planOriginalCriteria(original, record);
  assert.deepEqual(changes.map(change => [change.from, change.to]), [["知識", "思考"]]);
  assert.equal(missing, 1);
  assert.deepEqual(updated.template.regions[0], {...q1, criterion: "思考"});
  assert.equal(updated.template.regions[3], retired);
  assert.equal(updated.template.regions[4], score);
  assert.equal(updated.cohorts, record.cohorts);
  assert.equal(updated.finished, true);
  assert.deepEqual(updated.template.criteria, ["知識", "思考", "表現"]);
  assert.deepEqual(studentResult(updated.template, row).byCriterion,
    {知識: {points: 2, max: 4}, 思考: {points: 11, max: 11}, 表現: {points: 0, max: 3}});
  assert.equal(studentResult(updated.template, row).points, studentResult(snapshot, row).points);
  assert.equal(scoreForRegion(updated.template, row, score).points, 11);
  assert.equal(planOriginalCriteria({...original, id: "copy"}, record).updated, record);
});

test("duplicate question IDs are skipped, and mixed assigned and unassigned criteria are flagged", async () => {
  const { planOriginalCriteria } = await import("../alpha-criteria-sync.mjs");
  const first = {id: "one", kind: "answer", criterion: "A"};
  const second = {id: "two", kind: "answer", criterion: "A"};
  const record = {template: {id: "template", criteria: ["A"], regions: [first, second]}};
  const original = {id: "template", criteria: ["A"], regions: [{...first, criterion: ""}, second, second]};
  const result = planOriginalCriteria(original, record);
  assert.equal(result.missing, 1);
  assert.equal(result.unassigned, 1);
  assert.equal(result.updated, record);

  const allCleared = planOriginalCriteria({...original, criteria: [],
    regions: [{...first, criterion: ""}, {...second, criterion: ""}]}, record);
  assert.equal(allCleared.unassigned, 0);
  assert.deepEqual(allCleared.updated.template.criteria, []);
});
