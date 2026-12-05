import test from "node:test";
import assert from "node:assert/strict";
import { scoreForRegion } from "../alpha-return.mjs";

test("repairing a printed total keeps the marked answers and other boxes intact", async () => {
  const { updateSessionScoreScopes } = await import("../alpha-score-settings.mjs");
  const front = { id: "front", kind: "answer", page: 0, points: 6, criterion: "観点1" };
  const back = { id: "back", kind: "answer", page: 1, points: 9, criterion: "観点2" };
  const frontTotal = { id: "front-total", kind: "score", page: 0, scope: "all", x: .8, y: .1 };
  const backTotal = { id: "back-total", kind: "score", page: 1, scope: 1 };
  const legacy = { id: "legacy", kind: "score", page: 1, criterion: "観点1" };
  const statistics = { id: "stats", kind: "stats", scope: "all" };
  const row = { confirmed: true, pages: [{ id: "scan-front" }, { id: "scan-back" }], grades: {
    front: { mark: "ok", points: 6, notes: [{ kind: "text", text: "確認済み" }] },
    back: { mark: "ok", points: 9 },
  } };
  const session = { id: "completed", finished: true, cohorts: [{ rows: [row] }],
    template: { pages: [{}, {}], criteria: ["観点1", "観点2"], regions: [front, back, frontTotal, backTotal, legacy, statistics] } };

  const updated = updateSessionScoreScopes(session, new Map([
    [2, { scope: "0", criterion: "観点1" }],
    [3, { scope: "1" }],
    [4, { scope: "all", criterion: "観点2" }],
    [5, { scope: "0" }],
  ]));
  const boxes = updated.template.regions;
  assert.equal(scoreForRegion(session.template, row, frontTotal).points, 15);
  assert.equal(scoreForRegion(updated.template, row, boxes[2]).points, 6);
  assert.equal(boxes[2].scope, 0);
  assert.equal(boxes[2].x, frontTotal.x);
  assert.equal(boxes[3], backTotal);
  assert.equal(scoreForRegion(updated.template, row, boxes[4]).points, 9);
  assert.equal(Object.hasOwn(boxes[4], "scope"), false);
  assert.equal(boxes[5], statistics);
  assert.equal(boxes[0], front);
  assert.equal(boxes[1], back);
  assert.equal(updated.cohorts, session.cohorts);
  assert.equal(updated.finished, true);
});

test("keeping a legacy total as all pages does not rewrite the score field", async () => {
  const { updateSessionScoreScopes } = await import("../alpha-score-settings.mjs");
  for (const scope of [undefined, "", "all"]) {
    const session = { template: { pages: [{}, {}], regions: [{ kind: "score", scope }] } };
    assert.equal(updateSessionScoreScopes(session, new Map([[0, { scope: "all", criterion: "" }]])), session);
    assert.equal(updateSessionScoreScopes(session, new Map([[0, { scope: "5" }]])), session);
  }
});

test("reflecting an edited score scope updates the corresponding original page by id", async () => {
  const { createSession } = await import("../alpha-import.mjs");
  const { updateSessionScoreScopes, prepareOriginalScoreScopes } = await import("../alpha-score-settings.mjs");
  const pages = [{ id: "front" }, { id: "back" }];
  const total = { id: "total", kind: "score", page: 0, scope: "all", x: .2, criterion: "観点1" };
  const back = { id: "back-total", kind: "score", page: 1, scope: 1 };
  const template = { id: "test", pages, criteria: ["観点1", "観点2"], regions: [total, back] };
  const session = { id: "graded", template };
  const original = { ...template, pages: [...pages].reverse(), regions: [
    { ...back, page: 0, scope: 0 }, { ...total, page: 1, x: .7, criterion: "観点2" },
  ] };
  const corrected = updateSessionScoreScopes(session, new Map([[0, { scope: "0" }]]));
  const sync = prepareOriginalScoreScopes(original, template, corrected.template);
  assert.equal(sync.changes.length, 1);
  assert.equal(sync.skipped, 0);
  assert.deepEqual(sync.original.regions[1], { ...original.regions[1], scope: 1 });
  assert.equal(sync.original.regions[0], original.regions[0]);
  assert.equal(original.regions[1].scope, "all");
  assert.equal(template.regions[0].scope, "all");
  assert.equal(createSession("next", sync.original, {}, []).template.regions[1].scope, 1);
});

test("a previously corrected record can update the original and unavailable mappings are skipped", async () => {
  const { prepareOriginalScoreScopes } = await import("../alpha-score-settings.mjs");
  const original = { id: "test", pages: [{ id: "front" }], criteria: ["観点1"],
    regions: [{ id: "keep", kind: "score", scope: "all", criterion: "観点1" }, { id: "missing-page", kind: "score", scope: "all" }] };
  const correctedBefore = { id: "test", pages: [{ id: "front" }, { id: "removed-page" }], criteria: ["観点1", "観点2"],
    regions: [{ id: "keep", kind: "score", scope: 0, criterion: "観点1" },
      { id: "missing-page", kind: "score", scope: 1, criterion: "観点2" },
      { id: "removed-box", kind: "score", scope: 0 }] };
  const plan = prepareOriginalScoreScopes(original, correctedBefore, correctedBefore);
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.original.regions[0].scope, 0);
  assert.equal(plan.skipped, 3);
  assert.equal(plan.original.regions[1], original.regions[1]);
  assert.equal(prepareOriginalScoreScopes({ ...original, id: "copy" }, correctedBefore, correctedBefore).changes.length, 0);
});

test("reflecting an edited criterion uses the current original's configured choices", async () => {
  const { updateSessionScoreScopes, prepareOriginalScoreScopes } = await import("../alpha-score-settings.mjs");
  const region = { id: "total", kind: "score", page: 0, scope: "all", criterion: "観点1" };
  const template = { id: "test", pages: [{ id: "front" }], criteria: ["観点1"],
    criterionOptions: ["観点1", "観点2"], regions: [region] };
  const original = { ...template, regions: [{ ...region, scope: 0 }] };
  const corrected = updateSessionScoreScopes({ template }, new Map([[0, { criterion: "観点2" }]]));
  const result = prepareOriginalScoreScopes(original, template, corrected.template);
  assert.deepEqual(result.original.regions[0], { ...original.regions[0], criterion: "観点2" });
  assert.equal(result.skipped, 0);
});
