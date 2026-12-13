import test from "node:test";
import assert from "node:assert/strict";
import { scoreForRegion } from "../alpha-return.mjs";
import { moveTemplatePage } from "../alpha-import.mjs";
import { planOriginalScoreSettings } from "../alpha-score-settings.mjs";

const frontPage = { id: "front-page" };
const backPage = { id: "back-page" };
const front = { id: "front", kind: "answer", page: 0, points: 6, criterion: "観点1" };
const back = { id: "back", kind: "answer", page: 1, points: 9, criterion: "観点2" };
const total = { id: "total", kind: "score", page: 0, scope: "all", x: .8, y: .1 };
const otherBox = { id: "back-total", kind: "score", page: 1, scope: 1 };
const statistics = { id: "stats", kind: "stats", scope: "all" };
const original = { id: "test", pages: [frontPage, backPage], regions: [front, back, total, otherBox, statistics] };
const pupil = { confirmed: true, pages: [{ id: "scan-front" }, { id: "scan-back" }], grades: {
  front: { mark: "ok", points: 6, notes: [{ kind: "text", text: "確認済み" }] },
  back: { mark: "ok", points: 9 },
} };
const completed = { id: "completed", finished: true, finishedAt: 123, cohorts: [{ rows: [pupil] }], template: original };
const changeTotal = (changes) => ({ ...original, regions: [front, back, { ...total, ...changes }, otherBox, statistics] });

test("editing an original's printed total updates the linked completed score without altering marked answers", () => {
  const edited = changeTotal({ scope: 0, criterion: "観点1", x: .2 });
  const { sessions, skipped } = planOriginalScoreSettings(original, edited, [completed]);
  const [updated] = sessions;
  const target = updated.template.regions[2];
  assert.equal(skipped, 0);
  assert.equal(scoreForRegion(completed.template, pupil, total).points, 15);
  assert.equal(scoreForRegion(updated.template, pupil, target).points, 6);
  assert.deepEqual(target, { ...total, scope: 0, criterion: "観点1" });
  assert.equal(updated.template.regions[0], front);
  assert.equal(updated.template.regions[3], otherBox);
  assert.equal(updated.template.regions[4], statistics);
  assert.equal(updated.cohorts, completed.cohorts);
  assert.equal(updated.finished, true);
  assert.equal(updated.finishedAt, 123);
});

test("scope follows the page ID when an older completed assessment has a different page order", () => {
  const edited = structuredClone(original);
  moveTemplatePage(edited, 0, 1);
  edited.regions[2].scope = 1;
  const { sessions } = planOriginalScoreSettings(original, edited, [completed]);
  assert.equal(sessions[0].template.regions[2].scope, 0);
  assert.equal(sessions[0].template.pages, original.pages);
});

test("reordering or equivalently writing all pages does not overwrite prior score settings", () => {
  const scoped = changeTotal({ scope: "0" });
  const reordered = structuredClone(scoped);
  moveTemplatePage(reordered, 0, 1);
  const records = [completed];
  assert.equal(planOriginalScoreSettings(scoped, reordered, records).sessions, records);
  for (const scope of [undefined, "", "all"]) {
    assert.equal(planOriginalScoreSettings(original, changeTotal({ scope }), records).sessions, records);
  }
});

test("replacing images keeps historical score scopes tied to their original pages", () => {
  const historical = changeTotal({ scope: 0 });
  const records = [{ ...completed, template: historical }];
  const replaced = { ...historical, pages: [
    { id: "replaced-front", scoreScopePageId: frontPage.id },
    { id: "replaced-back", scoreScopePageId: backPage.id },
  ] };
  assert.deepEqual(planOriginalScoreSettings(historical, replaced, records), { sessions: records, skipped: 0 });
  const edited = { ...replaced, regions: [front, back, { ...total, scope: 1 }, otherBox, statistics] };
  const { sessions, skipped } = planOriginalScoreSettings(replaced, edited, records);
  assert.equal(skipped, 0);
  assert.equal(sessions[0].template.regions[2].scope, 1);
  assert.equal(sessions[0].template.pages, historical.pages);
});

test("unrelated or ambiguous regions, pages and unavailable criteria are left untouched", () => {
  const invalidRegion = { ...completed, template: { ...original, regions: [...original.regions, total] } };
  const unavailable = { ...completed, template: { ...original, pages: [frontPage], regions: [front, total] } };
  const unrelated = { ...completed, template: { ...original, id: "copy" } };
  const records = [invalidRegion, unavailable, unrelated];
  const result = planOriginalScoreSettings(original, changeTotal({ scope: 1, criterion: "観点2" }), records);
  assert.equal(result.sessions, records);
  assert.equal(result.skipped, 4);
});

test("a scope and a criterion edited in the original are applied independently when only one can be mapped", () => {
  const partial = { ...completed, template: { ...original, pages: [frontPage], regions: [front, total] } };
  const { sessions, skipped } = planOriginalScoreSettings(original, changeTotal({ scope: 1, criterion: "観点1" }), [partial]);
  assert.deepEqual(sessions[0].template.regions[1], { ...total, criterion: "観点1" });
  assert.equal(skipped, 1);
});
