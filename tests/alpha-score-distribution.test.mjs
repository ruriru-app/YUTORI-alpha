import assert from "node:assert/strict";
import {test} from "node:test";
import {buildDistribution, drawScoreDistribution, scoreDistributionBox} from "../alpha-score-distribution.mjs";

test("the card keeps the YUTORI margins and width in both orientations", () => {
  const portrait = scoreDistributionBox(210, 297);
  const landscape = scoreDistributionBox(297, 210);
  assert.equal(portrait.w, 63);
  assert.equal(landscape.w, 63);
  assert.ok(Math.abs(210 - portrait.x - portrait.w - 210 * .06) < 1e-8);
  assert.ok(Math.abs(297 - portrait.y - portrait.h - 297 * .046) < 1e-8);
  assert.ok(Math.abs(297 - landscape.x - landscape.w - 297 * .05) < 1e-8);
  assert.ok(Math.abs(210 - landscape.y - landscape.h - 210 * .057) < 1e-8);
  assert.ok(scoreDistributionBox(148, 210).w < 63);
});

test("the canvas slip prints the comparison scores and marks the pupil's exact position", () => {
  const distribution = buildDistribution([0, 2, 6.3, 8, 10], 10, 6.3);
  const texts = [];
  const bars = [];
  const markers = [];
  const drawing = {
    save() {}, restore() {}, translate() {}, scale() {}, strokeRect() {}, setLineDash() {},
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    fillText(value) { texts.push(String(value)); },
    fillRect(x, y, w, h) { if (this.fillStyle === "#FCCC8E") bars.push({x, y, w, h}); },
    arc(x, y) { markers.push({x, y}); },
  };
  drawScoreDistribution(drawing, scoreDistributionBox(210, 297), distribution, "grade");
  assert.ok(texts.includes("得点分布"));
  assert.ok(texts.includes("学年・5人"));
  assert.ok(texts.includes("あなた 6.3点"));
  assert.ok(texts.includes("平均 5.3点"));
  assert.ok(texts.includes("10点"));
  assert.ok(texts.includes("棒：人数　線：あなた"));
  assert.equal(bars.length, 1);
  assert.equal(markers.length, 1);
  assert.ok(Math.abs(markers[0].x - (14 + .63 * 127)) < 1e-8);
  assert.equal(markers[0].y, 13);
});
