import test from "node:test";
import assert from "node:assert/strict";

const paper = (mmWidth, mmHeight) => ({ width: mmWidth * 5, height: mmHeight * 5, mmWidth, mmHeight });
const template = {
  pages: [paper(257, 364), paper(364, 257)],
  criteria: ["知識・技能", "思考・判断"],
  regions: [
    {id: "q1", kind: "answer", page: 0, label: "1", answer: "花", points: 6, criterion: "知識・技能"},
    {id: "q2", kind: "answer", page: 1, label: "2", answer: "学校", practice: "学ぶ", points: 4, criterion: "思考・判断"},
  ],
};
const makeRow = (studentId, grades, options = {}) => ({
  studentId, name: studentId, no: 1, confirmed: true, absent: false,
  grades: Object.fromEntries(Object.entries(grades).map(([id, grade]) =>
    [id, typeof grade === "string" ? {mark: grade} : grade])),
  pages: template.pages, ...options,
});
const mixed = makeRow("a1", {q1: "ng", q2: {mark: "partial", points: 2.5}});
const zero = makeRow("a2", {q1: "ng", q2: "ng"});
const incomplete = makeRow("a3", {q1: "ok"});
const full = makeRow("b1", {q1: "ok", q2: "ok"});
const cohort = {classId: "a", grade: "3", name: "1組", rows: [
  mixed, zero, incomplete, makeRow("a4", {q1: "ok", q2: "ok"}, {absent: true}),
  makeRow("a5", {q1: "ok", q2: "ok"}, {confirmed: false}),
]};
const peer = {classId: "b", grade: "3", name: "2組", rows: [full]};
const older = {classId: "c", grade: "4", name: "3組", rows: [makeRow("c1", {q1: "ok", q2: "ok"})]};
const session = {template, grade: "3", cohorts: [cohort, peer, older]};

const moduleUnderTest = async () => import("../alpha-return.mjs").catch(error => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("alpha-return.mjs")) {
    assert.fail("返却用のページ構成・集計・PDF生成を実装する");
  }
  throw error;
});

test("2 in 1 puts both original pages on one PDF page per selected student", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const plan = makeReturnPlan(session, {layout: "two-up", paper: "A3", orientation: "landscape", classId: "a"});
  assert.deepEqual(plan.map(page => [page.row.studentId, page.pages, page.widthMm, page.heightMm]), [
    ["a1", [0, 1], 420, 297], ["a2", [0, 1], 420, 297],
  ]);
});

test("original-size duplex preserves the dimensions and order of each side", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const plan = makeReturnPlan(session, {classId: "b"});
  assert.deepEqual(plan.map(page => [page.pages, page.widthMm, page.heightMm]), [
    [[0], 257, 364], [[1], 364, 257],
  ]);
});

test("kanji practice keeps each student's front paired with their own practice or blank back", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const plan = makeReturnPlan({...session, cohorts: [{...cohort, rows: [mixed, full]}]}, {
    practice: true, includePartial: true, paper: "A5", orientation: "portrait",
  });
  assert.deepEqual(plan.map(page => [page.kind, page.row.studentId, page.pages, page.widthMm, page.heightMm]), [
    ["test", "a1", [0, 1], 148, 210], ["practice", "a1", [], 148, 210],
    ["test", "b1", [0, 1], 148, 210], ["blank", "b1", [], 148, 210],
  ]);
  assert.deepEqual(plan[1].practice.map(item => [item.label, item.text]), [["1", "花"], ["2", "学ぶ"]]);
});

test("a single-sided original remains one page unless a practice back is requested", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const single = {
    template: {...template, pages: [template.pages[0]], regions: [template.regions[0]]},
    cohorts: [cohort],
  };
  const plan = makeReturnPlan(single, {model: true, correctRate: true, averages: true});
  assert.deepEqual(plan.map(page => [page.kind, page.pages]), [["test", [0]], ["test", [0]], ["test", [0]]]);
  const practice = makeReturnPlan(single, {practice: true, includePartial: false});
  assert.deepEqual(practice.map(page => page.kind), ["test", "practice", "test", "practice", "test", "blank"]);
});

test("a partial-credit question appears in kanji practice only when requested", async () => {
  const {practiceItems} = await moduleUnderTest();
  assert.deepEqual(practiceItems(template, mixed).map(item => item.id), ["q1"]);
  assert.deepEqual(practiceItems(template, mixed, {includePartial: true, selectedIds: ["q2"]}), [
    {id: "q2", label: "2", text: "学ぶ"},
  ]);
});

test("directly registered spellings form an individual reverse with exact text and optional partial credit", async () => {
  const {makeReturnPlan, practiceItems} = await moduleUnderTest();
  const english = {
    ...template, answerRegistrationMode: "text",
    regions: [
      {...template.regions[0], answer: "Look up", practiceText: "古い画像用の語句"},
      {...template.regions[1], answer: "don't"},
    ],
  };
  const active = {...session, template: english, cohorts: [{...cohort, rows: [mixed, full]}]};
  const plan = makeReturnPlan(active, {practice: true});
  assert.deepEqual(plan.map(page => [page.kind, page.row.studentId, page.side, page.pages]), [
    ["test", "a1", 1, [0, 1]], ["practice", "a1", 2, []],
    ["test", "b1", 1, [0, 1]], ["practice", "b1", 2, []],
  ]);
  assert.equal(plan[1].practiceFormat, "text");
  assert.deepEqual(plan[1].practice, [{id: "q1", label: "問1", text: "Look up", rate: 50}]);
  assert.equal(plan[3].practiceAllCorrect, true);
  assert.deepEqual(practiceItems(english, mixed, {includePartial: true, excludedIds: new Set(["q1"])}), [
    {id: "q2", label: "問2", text: "don't"},
  ]);
});

test("word practice puts high correct-rate questions first without adding another reverse", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const english = {...template, answerRegistrationMode: "text", regions: template.regions.map((question, index) =>
    ({...question, answer: ["weather", "mountain"][index]}))};
  const other = makeRow("other", {q1: "ng", q2: "ok"});
  const active = {...session, template: english, cohorts: [{...cohort, rows: [zero, other]}]};
  const plan = makeReturnPlan(active, {practice: true});
  assert.equal(plan.length, 4);
  assert.deepEqual(plan[1].practice.map(({id, rate}) => [id, rate]), [["q2", 50], ["q1", 0]]);
});

test("an optional practice-back distribution counts completed peers regardless of print selection", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const english = {...template, answerRegistrationMode: "text", regions: template.regions.map((question, index) =>
    ({...question, answer: ["weather", "mountain"][index]}))};
  const active = {...session, template: english};
  const selection = {practice: true, studentKeys: [JSON.stringify(["a", "a1"])]};
  const off = makeReturnPlan(active, selection);
  assert.equal(off[1].scoreDistribution, undefined);
  const classPlan = makeReturnPlan(active, {...selection, scoreDistribution: true});
  assert.equal(classPlan.length, 2);
  assert.equal(classPlan[0].scoreDistribution, undefined);
  const classChart = classPlan[1].scoreDistribution;
  assert.equal(classChart.scope, "class");
  assert.equal(classChart.maximum, 10);
  assert.equal(classChart.count, 2);
  assert.equal(classChart.average, 1.25);
  assert.equal(classChart.ownScore, 2.5);
  assert.deepEqual(classChart.bins.map(({count}) => count), [1, 0, 1, 0, 0, 0, 0, 0, 0, 0]);

  const gradePlan = makeReturnPlan(active, {...selection, scoreDistribution: true, statsScope: "grade",
    studentKeys: [JSON.stringify(["b", "b1"])]});
  const correctBack = gradePlan[1];
  assert.equal(gradePlan.length, 2);
  assert.equal(correctBack.practiceAllCorrect, true);
  assert.equal(correctBack.scoreDistribution.scope, "grade");
  assert.equal(correctBack.scoreDistribution.count, 3);
  assert.equal(correctBack.scoreDistribution.ownScore, 10);
  assert.equal(correctBack.scoreDistribution.bins[9].count, 1);
});

test("word practice matches YUTORI's four guides and puts the gray spelling on the red baseline", async () => {
  const {renderReturnPage} = await moduleUnderTest();
  const previousDocument = globalThis.document;
  const print = [];
  const drawn = [];
  const drawing = {
    save() {}, restore() {}, scale() {}, fillRect() {}, strokeRect() {}, beginPath() {},
    setLineDash(dash) { this.dash = dash; },
    measureText(value) { return {width: value.length * 2}; },
    fillText(value, x, y) { print.push({value, x, y, color: this.fillStyle, font: this.font}); },
    lineTo(x, y) { drawn.push({x, y, color: this.strokeStyle, dash: this.dash}); },
    moveTo() {}, stroke() {},
  };
  globalThis.document = {createElement: () => ({getContext: () => drawing})};
  try {
    const {warnings} = await renderReturnPage(
      {media: {crop() { assert.fail("a typed prompt should take precedence over a scan"); }}},
      {template: {...template, name: "英単語", answerRegistrationMode: "text",
        regions: [{...template.regions[0], practicePrompt: "天気"}]}},
      {kind: "practice", practiceFormat: "text", widthMm: 210, heightMm: 297, cohort, row: mixed,
        practice: [{id: "q1", label: "表の大問1 小問2", text: "don't look", rate: 75}]},
    );
    assert.deepEqual(warnings, []);
    assert.ok(print.some(({value}) => value === "個別練習プリント"));
    assert.ok(print.some(({value}) => value === "表の大問1 小問2"));
    assert.ok(print.some(({value}) => value === "天気"));
    assert.ok(print.some(({value}) => value === "正答率 75%"));
    const [model] = print.filter(({value}) => value === "don't look");
    assert.equal(model.color, "#969696");
    assert.match(model.font, /RuRiRu Font/);
    const guides = drawn.filter(({color}) => ["#69BFE5", "#E35B5B"].includes(color));
    assert.deepEqual(guides.map(({color}) => color), ["#69BFE5", "#69BFE5", "#E35B5B", "#69BFE5"]);
    assert.equal(guides[2].y, model.y);
    assert.deepEqual(guides.map(({dash}) => dash.length > 0), [false, true, false, false]);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("a full practice back shortens only the guides beside the bottom-right distribution", async () => {
  const {renderReturnPage} = await moduleUnderTest();
  const {buildDistribution, scoreDistributionBox} = await import("../alpha-score-distribution.mjs");
  const previousDocument = globalThis.document;
  const guides = [];
  const printing = [];
  const drawing = {
    save() {}, restore() {}, translate() {}, scale() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, setLineDash() {}, moveTo() {}, stroke() {}, arc() {}, fill() {},
    measureText(value) { return {width: value.length * 2}; },
    fillText(value) { printing.push(value); },
    lineTo(x, y) {
      if (this.strokeStyle === "#E35B5B") guides.push({x, y});
    },
  };
  globalThis.document = {createElement: () => ({getContext: () => drawing})};
  try {
    const widthMm = 210;
    const heightMm = 297;
    const chart = scoreDistributionBox(widthMm, heightMm);
    const practice = Array.from({length: 15}, (_, index) => ({id: "absent-" + index, label: "問" + (index + 1), text: "book", rate: 70}));
    const descriptor = {kind: "practice", practiceFormat: "text", widthMm, heightMm, cohort, row: mixed, practice};
    await renderReturnPage({}, session, descriptor);
    const unshortened = guides.splice(0);
    assert.equal(printing.includes("得点分布"), false);
    const {warnings} = await renderReturnPage({}, session, {
      ...descriptor, scoreDistribution: {...buildDistribution([0, 2.5, 10], 10, 2.5), scope: "class"},
    });
    assert.deepEqual(warnings, []);
    assert.ok(printing.includes("得点分布"));
    assert.equal(guides.length, 15);
    assert.deepEqual(guides.map(({y}) => y), unshortened.map(({y}) => y));
    assert.equal(guides[0].x, unshortened[0].x);
    assert.ok(guides.at(-1).y >= chart.y);
    assert.ok(guides.at(-1).x < chart.x);
    assert.ok(guides.every(({x, y}) => y < chart.y || x < chart.x));
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("page and criterion selections correctly narrow scores without counting score boxes", async () => {
  const {scoreForRegion} = await moduleUnderTest();
  assert.deepEqual(scoreForRegion(template, mixed, {criterion: "", scope: ""}), {points: 2.5, max: 10});
  assert.deepEqual(scoreForRegion(template, mixed, {criterion: "思考・判断", scope: "1"}), {points: 2.5, max: 4});
  assert.deepEqual(scoreForRegion(template, mixed, {criterion: "", scope: 0}), {points: 0, max: 6});
});

test("statistics count partial marks in the question denominator and real zero in completed averages", async () => {
  const {returnStatistics} = await moduleUnderTest();
  const classStats = returnStatistics(session, cohort, "class");
  assert.deepEqual(classStats.correctRates, {q1: 100 / 3, q2: 0});
  assert.deepEqual(classStats.averages, {"知識・技能": 0, "思考・判断": 1.25});
  const gradeStats = returnStatistics(session, cohort, "grade");
  assert.deepEqual(gradeStats.correctRates, {q1: 50, q2: 100 / 3});
  assert.deepEqual(gradeStats.averages, {"知識・技能": 2, "思考・判断": 6.5 / 3});
  const emptyStats = returnStatistics(session, {...cohort, rows: []}, "class");
  assert.deepEqual(emptyStats, {
    correctRates: {q1: null, q2: null},
    averages: {"知識・技能": null, "思考・判断": null},
    totalAverage: null,
  });
});

test("fit keeps the student image aspect ratio and separates both placements", async () => {
  const {fitImage, pagePlacements} = await moduleUnderTest();
  assert.deepEqual(fitImage(100, 200, {x: 12, y: 5, w: 300, h: 200}), {x: 112, y: 5, w: 100, h: 200});
  const [left, right] = pagePlacements(420, 297, [{width: 210, height: 297}, {width: 210, height: 297}]);
  assert.ok(Math.abs(left.w / left.h - 210 / 297) < 1e-12);
  assert.ok(left.x + left.w < right.x);
  assert.ok(right.x + right.w <= 420);
});

test("PDF declares the real page dimensions and a blank back without an image", async () => {
  const {buildReturnPdf} = await moduleUnderTest();
  const image = new Uint8Array([0xff, 0xd8, 0, 0xff, 0xd9]);
  const file = buildReturnPdf([
    {widthMm: 210, heightMm: 297, width: 1680, height: 2376, jpeg: image},
    {widthMm: 297, heightMm: 210},
  ]);
  const source = Buffer.from(file).toString("latin1");
  assert.match(source, /^%PDF-1\.4\n/);
  assert.match(source, /\/Count 2/);
  assert.match(source, /\/MediaBox \[0 0 595\.276 841\.89\]/);
  assert.match(source, /\/MediaBox \[0 0 841\.89 595\.276\]/);
  assert.equal(source.match(/\/Subtype \/Image/g)?.length, 1);
  assert.ok(source.includes(Buffer.from(image).toString("latin1")));
  const xrefIndex = Number(source.match(/startxref\n(\d+)/)[1]);
  assert.equal(source.slice(xrefIndex, xrefIndex + 4), "xref");
  const entries = source.slice(xrefIndex).split("\n").slice(3).filter(line => line.endsWith(" n "));
  for (const [index, entry] of entries.entries()) {
    const offset = Number(entry.slice(0, 10));
    assert.ok(source.startsWith((index + 1) + " 0 obj", offset));
  }
});

test("model answer labels follow the selected questions without generating extra pages", async () => {
  const {modelAnswerLines} = await moduleUnderTest();
  assert.deepEqual(modelAnswerLines(template, ["q2"]), ["2　学校"]);
  assert.deepEqual(modelAnswerLines(template, []), []);
});

test("statistics lines support either enabled measure and the scope of the registered region", async () => {
  const {statisticsLines, returnStatistics} = await moduleUnderTest();
  const statistics = returnStatistics(session, cohort, "class");
  assert.deepEqual(statisticsLines(template, {scope: "0"}, statistics, {correctRate: true}), [
    "クラスの正答率", "1　33.3%",
  ]);
  assert.deepEqual(statisticsLines(template, {criterion: "思考・判断"}, statistics, {averages: true, statsScope: "grade"}), [
    "学年の平均点", "思考・判断　1.3点",
  ]);
});

test("oversized practice is flagged within the fixed reverse side", async () => {
  const {practiceLayout} = await moduleUnderTest();
  const items = Array.from({length: 70}, (_unused, index) => ({
    id: "q" + index, label: String(index + 1), text: "森",
  }));
  const layout = practiceLayout(148, 210, items);
  assert.ok(layout.rows.length > 0 && layout.rows.length < items.length);
  assert.equal(layout.overflow, true);
  assert.ok(layout.rows.every(row => row.y + row.cell <= 210));
});

test("layout uses the rotated original size and optionally separates odd duplex sets", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const third = {...paper(210, 297), rotation: 90};
  const pages = [...template.pages, third];
  const plan = makeReturnPlan({
    template: {...template, pages},
    cohorts: [{...peer, rows: [{...full, pages}]}],
  }, {pairDuplex: true});
  assert.deepEqual(plan.map(page => [page.kind, page.widthMm, page.heightMm]), [
    ["test", 257, 364], ["test", 364, 257], ["test", 297, 210], ["blank", 297, 210],
  ]);
});

test("comments near the right and bottom edges stay within the original answer sheet", async () => {
  const {noteTextAnchor} = await moduleUnderTest();
  assert.deepEqual(noteTextAnchor({x: 50, y: 25, w: 200, h: 300}, {x: 0.95, y: 0.98}), {
    align: "right", bottom: true, width: 190,
  });
  assert.deepEqual(noteTextAnchor({x: 50, y: 25, w: 200, h: 300}, {x: 0.25, y: 0.5}), {
    align: "left", bottom: false, width: 150,
  });
});

function annotationCanvas() {
  const calls = [];
  const stack = [];
  const drawing = { font: "12px sans-serif", lineWidth: 7, fillStyle: "black", strokeStyle: "blue", lineDash: [] };
  for (const method of ["beginPath", "rect", "clip", "moveTo", "lineTo", "fillRect", "strokeRect", "drawImage"]) {
    drawing[method] = (...args) => calls.push([method, ...args]);
  }
  drawing.measureText = (text) => ({width: [...text].length * Number.parseFloat(drawing.font.match(/[\d.]+(?=px)/u)[0])});
  drawing.setLineDash = (dash) => { drawing.lineDash = dash; };
  drawing.fillText = (text, x, y) => calls.push(["text", text, x, y, drawing.font, drawing.fillStyle]);
  drawing.stroke = () => calls.push(["stroke", drawing.lineWidth, drawing.lineDash, drawing.strokeStyle]);
  drawing.save = () => stack.push(Object.fromEntries(["font", "lineWidth", "lineDash", "fillStyle", "strokeStyle",
    "lineCap", "lineJoin", "textAlign", "textBaseline"].map((key) => [key, drawing[key]])));
  drawing.restore = () => Object.assign(drawing, stack.pop());
  return {drawing, calls, stack};
}

test("answer annotations keep endpoints on the paper and draw real diagonal waves and dashed strokes", async () => {
  const {drawAnswerAnnotation} = await import("../alpha-annotations.mjs");
  const {drawing, calls, stack} = annotationCanvas();
  const bounds = {x: 50, y: 30, width: 200, height: 300};
  const line = {kind: "line", x: .1, y: .1, x2: .8, y2: .8};
  drawAnswerAnnotation(drawing, line, bounds);
  drawAnswerAnnotation(drawing, {...line, style: "wave", thickness: "thin"}, bounds);
  drawAnswerAnnotation(drawing, {...line, style: "dashed", thickness: "thick"}, bounds);
  const strokes = calls.filter(([name]) => name === "stroke");
  assert.equal(strokes.length, 3);
  assert.deepEqual(strokes.map((stroke) => stroke[3]), ["#cc1028", "#cc1028", "#cc1028"]);
  assert.deepEqual(strokes.slice(0, 2).map((stroke) => stroke[2]), [[], []]);
  assert.ok(strokes[2][2].length === 2 && strokes[2][2].every((value) => value > 0));
  assert.ok(strokes[1][1] < strokes[0][1] && strokes[2][1] > strokes[0][1]);
  assert.deepEqual(calls.filter(([name]) => name === "moveTo"), Array(3).fill(["moveTo", 70, 60]));
  const endpoints = calls.filter(([name]) => name === "lineTo");
  assert.deepEqual(endpoints.at(-1), ["lineTo", 210, 270]);
  assert.ok(endpoints.slice(1, -2).some(([, x, y]) => Math.abs(140 * (y - 60) - 210 * (x - 70)) > 1));
  assert.equal(drawing.lineWidth, 7);
  assert.deepEqual(drawing.lineDash, []);
  assert.equal(drawing.strokeStyle, "blue");
  assert.equal(stack.length, 0);
});

test("a wave stays visible with shorter and shallower ripples", async () => {
  const {drawAnswerAnnotation} = await import("../alpha-annotations.mjs");
  const {drawing, calls} = annotationCanvas();
  const result = drawAnswerAnnotation(drawing, {kind: "line", x: .15, y: .5, x2: .75, y2: .5, style: "wave", thickness: "thin"},
    {width: 1000, height: 1200});
  const path = calls.filter(([method]) => method === "lineTo");
  const ripples = path.filter(([, , y], index) => y > path[index - 1]?.[2] && y > path[index + 1]?.[2]);
  const amplitude = Math.max(...path.map(([, , y]) => Math.abs(y - 600)));
  assert.ok(ripples.length > 40, "each ripple spans less than 15 drawing pixels");
  assert.ok(amplitude > 1.5 && amplitude < 3, "the wave remains visible without the old deep peaks");
  assert.deepEqual(path.at(-1), ["lineTo", 750, 600]);
  assert.equal(result, undefined);
});

test("a double underline separates two perpendicular offsets at any angle", async () => {
  const {drawAnswerAnnotation} = await import("../alpha-annotations.mjs");
  const {drawing, calls} = annotationCanvas();
  const result = drawAnswerAnnotation(drawing, {kind: "line", x: .1, y: .2, x2: .4, y2: .4, style: "double", thickness: "thick"},
    {width: 1000, height: 1200});
  const starts = calls.filter(([method]) => method === "moveTo");
  const ends = calls.filter(([method]) => method === "lineTo");
  const [, strokeWidth, dash] = calls.find(([method]) => method === "stroke");
  assert.equal(starts.length, 2);
  assert.equal(ends.length, 2);
  assert.deepEqual(dash, []);
  const [[, ax, ay], [, bx, by]] = starts;
  assert.ok(Math.hypot(ax - bx, ay - by) > strokeWidth);
  assert.ok(Math.abs((ax - bx) * 300 + (ay - by) * 240) < 1e-8);
  assert.deepEqual([(ax + bx) / 2, (ay + by) / 2], [100, 240]);
  ends.forEach(([, x, y], index) => {
    assert.ok(Math.abs(x - starts[index][1] - 300) < 1e-8);
    assert.ok(Math.abs(y - starts[index][2] - 240) < 1e-8);
  });
  assert.equal(result, undefined);
});

test("multiline Japanese comments return their rendered bounds and display without boxes", async () => {
  const {drawAnswerAnnotation} = await import("../alpha-annotations.mjs");
  const {drawing, calls} = annotationCanvas();
  const bounds = {x: 50, y: 30, width: 200, height: 280};
  const note = {kind: "text", x: .995, y: .998, text: "ひとつずつ確認しましょう。\n" + "練習してみよう".repeat(7)};
  drawAnswerAnnotation(drawing, note, bounds);
  assert.equal(calls.some(([method]) => method === "strokeRect"), false);
  const mediumSize = Number.parseFloat(calls.find(([method]) => method === "text")[4].match(/[\d.]+(?=px)/u)[0]);
  calls.length = 0;
  drawAnswerAnnotation(drawing, {...note, size: "small", box: true}, bounds);
  const smallSize = Number.parseFloat(calls.find(([method]) => method === "text")[4].match(/[\d.]+(?=px)/u)[0]);
  calls.length = 0;
  const visible = drawAnswerAnnotation(drawing, {...note, size: "large", box: true}, bounds);
  const sentenceLines = calls.filter(([method]) => method === "text");
  const largeSize = Number.parseFloat(sentenceLines[0][4].match(/[\d.]+(?=px)/u)[0]);
  assert.ok(smallSize < mediumSize && mediumSize < largeSize);
  assert.ok(sentenceLines.length > 2);
  assert.equal(sentenceLines.map(([, text]) => text).join(""), note.text.replace("\n", ""));
  const {x, y, width, height} = visible;
  assert.ok(x > bounds.x && y > bounds.y && x + width < bounds.x + bounds.width && y + height < bounds.y + bounds.height);
  assert.ok(sentenceLines.every(([, text, right, top]) => right <= x + width && right - [...text].length * largeSize >= x && top >= y));
  assert.equal(calls.some(([method]) => method === "strokeRect" || method === "fillRect"), false);
  assert.equal(drawAnswerAnnotation(drawing, {...note, text: "   "}, bounds), undefined);
  assert.equal(drawAnswerAnnotation(drawing, {...note, x: NaN}, bounds), undefined);
  assert.equal(drawing.font, "12px sans-serif");
});

test("return compositor uses the same annotation styles on an offset answer paper", async () => {
  const {renderReturnPage} = await moduleUnderTest();
  const {drawing, calls} = annotationCanvas();
  const original = globalThis.document;
  globalThis.document = {createElement: () => ({getContext: () => drawing})};
  try {
    const testPaper = {width: 200, height: 300};
    const question = {kind: "answer", id: "styled", page: 0, x: .2, y: .2, w: .2, h: .2};
    const row = {pages: [testPaper], grades: {styled: {notes: [
      {kind: "line", x: .2, y: .5, x2: .8, y2: .5, style: "dashed", thickness: "thick"},
      {kind: "text", x: .9, y: .94, text: "見直し", size: "small", box: true},
      {kind: "line", x: .2, y: .6, x2: .8, y2: .6},
      {kind: "text", x: .2, y: .7, text: "以前の注釈"},
    ]}}};
    await renderReturnPage({media: {canvas: async () => ({...testPaper})}}, {template: {regions: [question]}},
      {kind: "test", widthMm: 300, heightMm: 220, row, cohort: {}, pages: [0]});
    const [dashed, legacy] = calls.filter(([method]) => method === "stroke");
    assert.equal(dashed[2].length, 2);
    assert.deepEqual(legacy, ["stroke", 0.35 * 8, [], "#cc1028"]);
    assert.equal(calls.filter(([method]) => method === "strokeRect").length, 0);
    assert.ok(calls.some(([, text]) => text === "見直し"));
    assert.match(calls.find(([, text]) => text === "以前の注釈")[4], /\b20\.8px\b/u);
    const [, left, top, width, height] = calls.find(([method]) => method === "rect");
    const [, x, y] = calls.find(([method]) => method === "moveTo");
    assert.ok(left > 0 && x > left && x < left + width && y > top && y < top + height);
  } finally {
    globalThis.document = original;
  }
});

test("registered practice uses the custom term and respects a disabled question", async () => {
  const {practiceItems} = await moduleUnderTest();
  const registered = {...template, regions: [
    {...template.regions[0], practice: false},
    {...template.regions[1], practice: true, practiceText: "学習"},
  ]};
  assert.deepEqual(practiceItems(registered, zero), [{id: "q2", label: "2", text: "学習"}]);
  const legacy = {...registered, regions: [{...registered.regions[0], practice: true}]};
  assert.deepEqual(practiceItems(legacy, zero), [{id: "q1", label: "1", text: "花"}]);
});

test("averages use the registered statistics page scope", async () => {
  const {returnStatistics} = await moduleUnderTest();
  const bothPages = {...template, regions: [
    template.regions[0],
    {...template.regions[1], criterion: "知識・技能"},
  ]};
  const scopedCohort = {...cohort, rows: [
    {...mixed, grades: {...mixed.grades, q1: {mark: "ok"}}}, zero,
  ]};
  const statistics = returnStatistics({...session, template: bothPages}, scopedCohort, "class", {scope: 1});
  assert.deepEqual(statistics.averages, {"知識・技能": 1.25, "思考・判断": 0});
});
test("a 10 mm grid has one kanji model and exactly three blank repetitions", async () => {
  const {practiceLayout} = await moduleUnderTest();
  const layout = practiceLayout(210, 297, [{id: "q1", label: "1", text: "森林"}], {
    practiceCellMm: 10,
    practiceRepetitions: 3,
  });
  assert.equal(layout.overflow, false);
  assert.deepEqual(layout.rows.map(({cell, chars, copies, showModel}) => [cell, chars.join(""), copies, showModel]), [
    [10, "森林", 4, true],
  ]);
  assert.equal(layout.rows.reduce((total, row) => total + (row.copies - Number(row.showModel)) * row.chars.length, 0), 6);
});

test("custom kanji repetitions wrap in groups and do not repeat the model", async () => {
  const {practiceLayout} = await moduleUnderTest();
  const layout = practiceLayout(148, 210, [{id: "q1", label: "1", text: "森林"}], {
    practiceCellMm: 16,
    practiceRepetitions: 7,
  });
  assert.equal(layout.overflow, false);
  assert.deepEqual(layout.rows.map(({cell, chars, copies, showModel, label}) => [cell, chars.join(""), copies, showModel, label]), [
    [16, "森林", 3, true, "1"], [16, "森林", 3, false, ""], [16, "森林", 2, false, ""],
  ]);
  assert.equal(layout.rows.reduce((total, row) => total + row.copies - Number(row.showModel), 0), 7);
});

test("vertical practice puts two characters top to bottom and four blank columns to their left", async () => {
  const {practiceLayout} = await moduleUnderTest();
  const layout = practiceLayout(210, 297, [{id: "q1", label: "1", text: "森林"}], {
    practiceDirection: "vertical", practiceCellMm: 10, practiceRepetitions: 4,
  });
  assert.equal(layout.direction, "vertical");
  assert.equal(layout.overflow, false);
  assert.deepEqual(layout.rows.map(({x, y, cell, copies, chars, showModel}) =>
    [x, y, cell, copies, chars.join(""), showModel]), [[187, 39, 10, 5, "森林", true]]);
  const {makeReturnPlan} = await moduleUnderTest();
  const plan = makeReturnPlan({...session, cohorts: [{...cohort, rows: [mixed, full]}]}, {
    practice: true, practiceDirection: "vertical", paper: "A4", orientation: "portrait",
  });
  assert.deepEqual(plan.map(({kind, side, widthMm, heightMm}) => [kind, side, widthMm, heightMm]), [
    ["test", 1, 210, 297], ["practice", 2, 210, 297], ["test", 1, 210, 297], ["blank", 2, 210, 297],
  ]);
});

test("vertical repetitions wrap below the current band and keep one model column", async () => {
  const {practiceLayout} = await moduleUnderTest();
  const layout = practiceLayout(148, 210, [{id: "q1", label: "1", text: "森林"}], {
    practiceDirection: "vertical", practiceCellMm: 20, practiceRepetitions: 8,
  });
  assert.equal(layout.overflow, false);
  assert.deepEqual(layout.rows.map(({copies, showModel}) => [copies, showModel]), [[6, true], [3, false]]);
  assert.ok(layout.rows[1].y >= layout.rows[0].y + 40);
});

test("scanned teacher model makes paper transparent and falls back when the scan is missing or unreadable", async () => {
  const {loadPracticeModel} = await moduleUnderTest();
  assert.equal(typeof loadPracticeModel, "function");
  const modelPage = {...paper(210, 297), id: "teacher-model"};
  const originalRegion = {...template.regions[0], x: 0.1, y: 0.2, w: 0.3, h: 0.4};
  const scannedRegion = {page: 0, x: 0.25, y: 0.35, w: 0.15, h: 0.2};
  const active = {...template, practiceModelPages: [modelPage], regions: [originalRegion]};
  const override = {...active, regions: [{...originalRegion, practiceModelRegion: scannedRegion}]};
  const calls = [];
  const pixels = new Uint8ClampedArray(11 * 11 * 4).fill(255);
  pixels.fill(0, (3 * 11 + 4) * 4, (3 * 11 + 4) * 4 + 3);
  pixels.fill(0, (7 * 11 + 5) * 4, (7 * 11 + 5) * 4 + 3);
  let output;
  const priorDocument = globalThis.document;
  globalThis.document = {createElement: () => ({
    getContext: () => ({putImageData: image => { output = image; }}),
  })};
  try {
    const ctx = {media: {async crop(page, region) {
      calls.push({page, region});
      return {width: 11, height: 11, getContext: () => ({getImageData: () => ({data: pixels.slice()})})};
    }}};
    assert.equal(await loadPracticeModel(ctx, template, "q1"), null);
    assert.equal(calls.length, 0);
    const first = await loadPracticeModel(ctx, active, "q1");
    assert.equal(calls[0].page, modelPage);
    assert.deepEqual(calls[0].region, {page: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.4});
    assert.deepEqual(first.bounds, {x: 4, y: 3, w: 2, h: 5});
    assert.equal(output.data[3], 0);
    assert.ok(output.data[(3 * 11 + 4) * 4 + 3] > 0 && output.data[(3 * 11 + 4) * 4 + 3] < 255);
    await loadPracticeModel(ctx, override, "q1");
    assert.deepEqual(calls[1].region, scannedRegion);
    const unreadable = {media: {async crop() { throw new Error("Unreadable scan"); }}};
    assert.equal(await loadPracticeModel(unreadable, override, "q1"), null);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});


test("redo fixes the return to B4 with a paired blank back for an all-correct student", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const registered = {
    ...template,
    regions: template.regions.map(question => ({...question, redoProblemId: question.id})),
    redoProblems: template.regions.map(question => ({
      id: question.id, page: question.page, label: question.label, x: .1, y: .2, w: .3, h: .2,
    })),
  };
  const active = {...session, template: registered, cohorts: [{...cohort, rows: [zero, full]}]};
  const plan = makeReturnPlan(active, {layout: "redo", paper: "A5", orientation: "landscape", practice: true});
  assert.deepEqual(plan.map(({kind, row, pages, widthMm, heightMm}) => [kind, row.studentId, pages, widthMm, heightMm]), [
    ["test", "a2", [0, 1], 364, 257], ["redo", "a2", [], 364, 257],
    ["test", "b1", [0, 1], 364, 257], ["blank", "b1", [], 364, 257],
  ]);
  assert.deepEqual(makeReturnPlan(active, {paper: "A4", orientation: "portrait"})
    .map(({kind, pages, widthMm, heightMm}) => [kind, pages, widthMm, heightMm]), [
    ["test", [0], 210, 297], ["test", [1], 210, 297],
    ["test", [0], 210, 297], ["test", [1], 210, 297],
  ]);
});

test("class and grade correct rates choose different majors, with both outputs in original order", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(257, 364)];
  const redoProblems = [
    {id: "first", label: "1", page: 0, x: .2, y: .1, w: .5, h: .4},
    {id: "second", label: "2", page: 0, x: .2, y: .2, w: .5, h: .4},
    {id: "third", label: "3", page: 0, x: .2, y: .3, w: .5, h: .4},
  ];
  const regions = ["first", "first", "second", "third"].map((redoProblemId, index) =>
    ({id: "a"+index, kind: "answer", page: 0, redoProblemId}));
  const row = (id, marks, options) => makeRow(id, Object.fromEntries(marks.map((mark, index) => ["a"+index, mark])), {pages,...options});
  const a = {classId: "a", grade: "3", rows: [
    row("return", ["ng","ng","ng","ng"]),
    row("classmate", ["ok","ng","ok","ok"]),
    row("classmate-2", ["ok","ng","ng","ok"]),
    row("absent", ["ok","ok","ng","ng"], {absent: true}),
    row("unconfirmed", ["ok","ok","ng","ng"], {confirmed: false}),
  ]};
  const b = {classId: "b", grade: "3", rows: [
    row("peer-1", ["ok","ok","ng","ok"]),
    row("peer-2", ["ok","ok","ng","ng"]),
    row("peer-3", ["ok","ok","ng","ng"]),
  ]};
  const active = {template: {pages, regions: [regions[3], regions[1], regions[2], regions[0]], redoProblems}, cohorts: [a,b]};
  const order = statsScope => makeReturnPlan(active, {layout: "redo", statsScope, classId: "a"})[1].redo.placements
    .map(({problem}) => problem.id);
  assert.deepEqual(order("class"), ["second","third"]);
  assert.deepEqual(order("grade"), ["first","third"]);
});

test("teacher redo priorities choose what fits while printed majors remain in numerical order", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const ids = ["first", "second", "third", "fourth", "unselected", "correct"];
  const redoProblems = ids.map((id, index) => ({
    id, page:0, x:.2, y:.10+index*.08, w:.36, h:.40,
  }));
  const regions = redoProblems.map(({id, ...bounds}) => ({
    ...bounds, x:bounds.x+.01, y:bounds.y+.01, w:.03, h:.02,
    id:"q-"+id, kind:"answer", redoProblemId:id, points:1,
  }));
  const row = (id, marks) => makeRow(id, Object.fromEntries(regions.map((q, index) =>
    [q.id, marks[index]])), {pages});
  const pupil = row("pupil", ["ng","ng","ng","ng","ng","ok"]);
  const peers = [
    row("peer-1", ["ok","ng","ok","ok","ng","ok"]),
    row("peer-2", ["ok","ng","ng","ng","ng","ok"]),
  ];
  const assessment = {template:{pages, regions, redoProblems}, cohorts:[{classId:"a", rows:[pupil, ...peers]}]};
  const options = {layout:"redo", orientation:"landscape", redoSectionIds:ids.filter(id => id !== "unselected")};
  const order = (redoPriorityIds, paper) => makeReturnPlan(assessment, {...options, redoPriorityIds, paper})[1].redo.placements
    .map(({problem}) => problem.id);
  assert.deepEqual(order(), ["first", "third"]);
  assert.deepEqual(order([]), ["first", "third"]);
  const priority = ["correct", "removed", "fourth", "unselected", "second", "fourth"];
  assert.deepEqual(order(priority), ["second", "fourth"]);
  assert.deepEqual(order(priority, "A3"), ["first", "second", "third", "fourth"]);
});


test("number-order repacking never displaces a higher-priority major already selected", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const sizes = [[150,50], [150,106], [30,15], [150,106]];
  const redoProblems = sizes.map(([width, height], index) => ({
    id:"p"+index, page:0, x:.1, y:.1, w:width/420, h:height/297,
  }));
  const regions = redoProblems.map(({id}) => ({id, kind:"answer", page:0, redoProblemId:id}));
  const pupil = makeRow("return", Object.fromEntries(regions.map(({id}) => [id, "ng"])), {pages});
  const active = {template:{pages, regions, redoProblems}, cohorts:[{classId:"a", rows:[pupil]}]};
  const [, back] = makeReturnPlan(active, {layout:"redo", orientation:"landscape",
    redoPriorityIds:["p1", "p3", "p0", "p2"]});

  assert.equal(back.redo.omitted, 1);
  assert.deepEqual(back.redo.noSpace, ["表の大問1"]);
  assert.deepEqual(back.redo.placements.map(({problem, x, y, scale}) => [problem.id, x, y, scale]), [
    ["p1",10,31,1], ["p2",165,31,1], ["p3",200,31,1],
  ]);
});


test("redo picks fitting priority groups and prints number order down each selected column", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(297, 420), paper(297, 420)];
  const widths = [140, 110, 205, 120, 105, 115];
  const redoProblems = widths.map((width, index) => ({
    id:"p"+index, page:index < 3 ? 0 : 1, x:.1, y:.08+index*.05, w:width/297, h:120/420,
  }));
  const regions = redoProblems.map(({id, page}) => ({id, page, kind:"answer", redoProblemId:id}));
  const pupil = makeRow("return", Object.fromEntries(regions.map(({id}) => [id, "ng"])), {pages});
  const active = {template:{pages, regions, redoProblems}, cohorts:[{classId:"a", rows:[pupil]}]};
  const options = {layout:"redo", paper:"A3", orientation:"landscape", redoPriorityIds:["p5","p2","p4","p1","p0","p3"]};
  const [, two] = makeReturnPlan(active, {...options, redoColumns:2});
  assert.deepEqual(two.redo.placements.map(({problem, x, y}) => [problem.id, x, y]), [
    ["p1",10,31], ["p2",10,161], ["p4",212.5,31], ["p5",212.5,161],
  ]);
  assert.deepEqual(two.redo.noSpace, ["表の大問1", "裏の大問4"]);
  assert.deepEqual(two.redo.placements.map(({scale}) => scale), [1, 197.5/205, 1, 1]);

  const [front, three] = makeReturnPlan(active, {...options, redoColumns:3});
  assert.deepEqual([front.kind, front.pages, front.widthMm, front.heightMm], ["test",[0,1],420,297]);
  assert.deepEqual(three.redo.placements.map(({problem, x}) => [problem.id, x]), [
    ["p0",10], ["p1",10], ["p2",145], ["p3",145], ["p4",280], ["p5",280],
  ]);
  assert.deepEqual(three.redo.placements.map(({scale}) => scale), [130/140, 1, 130/205, 1, 1, 1]);
  assert.equal(three.redo.omitted, 0);
});

test("column width fits the whole group and additional height reduction remains optional", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(297, 420)];
  const redoProblems = [
    {id:"wide", page:0, x:.02, y:.1, w:210/297, h:80/420},
    {id:"tall", page:0, x:.02, y:.1, w:90/297, h:350/420},
  ];
  const regions = redoProblems.map(({id, page}) => ({id, page, kind:"answer", redoProblemId:id}));
  const pupil = makeRow("return", {wide:"ng", tall:"ng"}, {pages});
  const active = {template:{pages, regions, redoProblems}, cohorts:[{classId:"a", rows:[pupil]}]};
  const options = {layout:"redo", paper:"A3", orientation:"landscape", redoColumns:3};
  const [, defaultBack] = makeReturnPlan(active, options);
  assert.deepEqual(defaultBack.redo.placements.map(({problem, scale}) => [problem.id, scale]), [["wide", 130/210]]);
  assert.deepEqual(defaultBack.redo.reduced, ["表の大問1"]);
  assert.deepEqual(defaultBack.redo.oversized, ["表の大問2"]);

  const [, fitted] = makeReturnPlan(active, {...options, redoFitOversized:true});
  assert.deepEqual(fitted.redo.placements.map(({problem, x, y, scale}) => [problem.id, x, y, scale]), [
    ["wide",10,31,130/210], ["tall",145,31,261/355],
  ]);
  assert.equal(fitted.redo.omitted, 0);
});


test("redo keeps crop dimensions and considers later problems when a higher-priority block cannot fit", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420,297)];
  const sizes = [[130,65],[150,75],[150,80],[190,160],[35,10]];
  const redoProblems = sizes.map(([width,height], index) =>
    ({id: "p"+index, label: String(index+1), page: 0, x: .1, y: .1, w: width/420, h: height/297}));
  const regions = redoProblems.map(({id}) => ({id,kind:"answer",page:0,redoProblemId:id}));
  const pupil = makeRow("return", Object.fromEntries(regions.map(({id})=>[id,"ng"])), {pages});
  const active = {template: {pages,regions,redoProblems}, cohorts:[{classId:"a",rows:[pupil]}]};
  const back = makeReturnPlan(active,{layout:"redo"})[1];
  assert.deepEqual(back.redo.placements.map(({problem,x,y,w,h})=>[problem.id,x,y,w,h]), [
    ["p0",10,31,130,65], ["p1",145,31,150,75], ["p2",10,116,150,80], ["p4",165,116,35,10],
  ]);
  assert.equal(back.redo.omitted,1);
  assert.deepEqual(back.redo.noSpace, ["表の大問4"]);
});

test("redo overflow names only omitted target small questions in registration order", async () => {
  const {makeReturnPlan, renderReturnPage} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const smallQuestions = prefix => ["x", "y", "z"].map(id => ({id:prefix+id, label:"任意のラベル"}));
  const redoProblems = [
    {id:"capacity", page:0, x:.05, y:.05, w:355/420, h:210/297},
    ...["reserved2","reserved3","reserved4"].map(id => ({id, page:0})),
    {id:"legacy", page:0, x:.08, y:.1, w:40/420, h:20/297},
    {id:"no-space", page:0, x:.08, y:.1, w:40/420, h:20/297, subquestions:smallQuestions("a")},
    {id:"too-tall", page:0, x:.08, y:.1, w:70/420, h:230/297, subquestions:smallQuestions("b")},
  ];
  const regions = [
    ["b3","too-tall","bz"], ["a3","no-space","az"], ["a1","no-space","ax"], ["b1","too-tall","bx"],
    ["a2","no-space","ay"], ["capacity","capacity"], ["legacy","legacy"],
  ].map(([id, redoProblemId, redoSubquestionId]) =>
    ({id, redoProblemId, redoSubquestionId, kind:"answer", page:0, points:2}));
  const grades = {capacity:"ng", legacy:"ng", a1:"ng", a2:"ok", a3:{mark:"partial", points:1}, b1:"ok", b3:"ng"};
  const pupil = makeRow("return", grades, {pages});
  const active = {template:{pages, regions, redoProblems}, cohorts:[{classId:"a", rows:[pupil]}]};
  const options = {layout:"redo", orientation:"landscape", redoPriorityIds:["too-tall","capacity","no-space","legacy"],
    redoSectionIds:["capacity","no-space","too-tall"]};
  const [, back] = makeReturnPlan(active, options);
  assert.deepEqual(back.redo.noSpace, ["表の大問6"]);
  assert.deepEqual(back.redo.oversized, ["表の大問7"]);
  assert.deepEqual(back.redo.omittedQuestions, ["大問6小問1", "大問7小問3"]);
  const [, partialBack] = makeReturnPlan(active, {...options, redoIncludePartial:true});
  assert.deepEqual(partialBack.redo.omittedQuestions, ["大問6小問1", "大問6小問3", "大問7小問3"]);
  const [, legacyBack] = makeReturnPlan(active, {...options, redoSectionIds:["capacity","legacy"]});
  assert.deepEqual(legacyBack.redo.omittedQuestions, ["大問5"]);
  const [, clear] = makeReturnPlan(active, {...options, redoSectionIds:[]});
  assert.deepEqual(clear.redo.omittedQuestions, []);

  const drawing = {save() {}, restore() {}, fillRect() {}, fillText() {}, scale() {}, translate() {}, strokeRect() {}, drawImage() {}};
  const oldDocument = globalThis.document;
  globalThis.document = {createElement:() => ({getContext:() => drawing})};
  const ctx = {media:{crop:async () => ({width:42, height:30})}};
  try {
    const full = await renderReturnPage(ctx, active, back);
    assert.ok(full.warnings.some(text => text.includes("高さに収まりません")));
    assert.ok(full.warnings.some(text => text.includes("残りのスペースに収まりません")));
    const preview = await renderReturnPage(ctx, active, back, {suppressRedoOverflowWarnings:true});
    assert.deepEqual(preview.warnings, ["表の大問1は裏面に収まるよう縮小しました。"]);
  } finally {
    globalThis.document = oldDocument;
  }
});


test("redo keeps unmarked rotated crops at actual size unless their width requires automatic reduction", async () => {
  const {makeReturnPlan, renderReturnPage} = await moduleUnderTest();
  const original = {...paper(297,420), rotation: 90, id: "original"};
  const redoProblems = [
    {id: "p1", label: "1", page: 0, x: .1, y: .2, w: .5, h: .25},
    {id: "p2", label: "2", page: 0, x: 0, y: 0, w: 1, h: .1},
  ];
  const regions = redoProblems.map(({id}) => ({id, kind: "answer", page: 0, redoProblemId: id}));
  const pupil = makeRow("return", {p1: "ng", p2: "ng"}, {pages: [{...original, id: "pupil"}]});
  const active = {template: {pages: [original], regions, redoProblems}, cohorts: [{classId: "a", rows: [pupil]}]};
  const descriptor = makeReturnPlan(active, {layout: "redo"})[1];
  const crops = [];
  const drawn = [];
  const drawing = {save() {}, restore() {}, fillRect() {}, fillText() {}, scale() {}, translate() {}, strokeRect() {},
    drawImage(crop, ...bounds) { drawn.push([crop.id, ...bounds]); }};
  const priorDocument = globalThis.document;
  globalThis.document = {createElement: () => ({getContext: () => drawing})};
  try {
    const {canvas, warnings} = await renderReturnPage({
      media: {crop(source, problem) {
        crops.push([source, problem]); return {id:problem.id, width:210, height:74};
      }},
    }, active, descriptor);
    assert.deepEqual([canvas.width, canvas.height], [2912, 2056]);
    assert.deepEqual(crops, redoProblems.map(problem => [original, problem]));
    assert.deepEqual(drawn[0], ["p1", 10, 31, 210, 74.25]);
    assert.deepEqual(drawn[1].slice(0, 4), ["p2", 10, 115.25, 420]);
    assert.ok(Math.abs(drawn[1][4] - 29.7) < .000001);
    assert.deepEqual(descriptor.redo.placements.map(({scale}) => scale), [1, 344/420]);
    assert.match(warnings[0], /表の大問2.*縮小しました/);
  } finally {
    globalThis.document = priorDocument;
  }
});

test("redo can print A4 with both averages and one scoped rate per printed small question", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const regions = template.regions.map((r, index) => ({...r, redoProblemId: "p"+index, redoSubquestionId: "s"+index}));
  const active = {...session, template: {...template, regions, redoProblems: [
    {id: "p0", label: "表の大問1", page: 0, x: .1, y: .1, w: .3, h: .12,
      subquestions: [{id: "s0", label: "小問1"}]},
    {id: "p1", label: "裏の大問2", page: 1, x: .1, y: .1, w: .2, h: .12,
      subquestions: [{id: "s1", label: "小問1"}]},
  ]}};
  const options = {layout: "redo", redoPaper: "A4", statsScope: "grade",
    redoClassAverage: true, redoGradeAverage: true, redoCorrectRate: true};
  const pages = makeReturnPlan(active, options);
  const back = pages.find(page => page.row === mixed && page.side === 2);
  assert.equal(back.kind, "redo");
  assert.deepEqual([back.widthMm, back.heightMm], [210, 297]);
  assert.equal(back.redo.placements[0].w, .3 * 257);
  assert.deepEqual(back.redo.placements[0].rateLines, ["小問1 50%"]);
  assert.match(back.redo.averages[0], /クラス平均.*合計 1\.3点/);
  assert.match(back.redo.averages[1], /学年平均.*合計 4\.2点/);
  const allCorrect = pages.find(page => page.row === full && page.side === 2);
  assert.equal(allCorrect.kind, "redo");
  assert.equal(allCorrect.redo.placements.length, 0);
  assert.match(allCorrect.redo.averages[0], /クラス平均.*合計 10点/);
  const unprinted = makeReturnPlan(active, {layout: "redo", statsScope: "grade", redoCorrectRate: true});
  assert.equal(unprinted.find(page => page.row === full && page.side === 2).kind, "blank");
});

test("redo outlines contained answers and appends only linked original answer crops as one group", async () => {
  const {makeReturnPlan, renderReturnPage} = await moduleUnderTest();
  const front = {...paper(400, 300), id:"original-front"};
  const reverse = {...paper(200, 300), id:"original-reverse", rotation:90};
  const pages = [front, reverse];
  const redoProblems = [
    {id:"p1", label:"小問1", page:0, x:.1, y:.1, w:.25, h:.2},
    {id:"p2", label:"小問2", page:0, x:.1, y:.4, w:.65, h:.14},
    {id:"p3", label:"小問3", page:0, x:.1, y:.7, w:.1, h:.1},
  ];
  const regions = [
    {id:"inside", kind:"answer", redoProblemId:"p1", page:0, x:.125, y:.12, w:.1, h:.1},
    {id:"outside", kind:"answer", redoProblemId:"p1", page:0, x:.55, y:.2, w:.05, h:.1},
    {id:"over-page", kind:"answer", redoProblemId:"p1", page:1, x:.2, y:.2, w:.1, h:.1},
    {id:"invalid", kind:"answer", redoProblemId:"p1", page:1, x:.95, y:.2, w:.1, h:.1},
    {id:"neighbor", kind:"answer", page:0, x:.38, y:.24, w:.1, h:.1},
    {id:"too-tall", kind:"answer", redoProblemId:"p2", page:1, x:.1, y:.1, w:.3, h:.7},
    {id:"smaller", kind:"answer", redoProblemId:"p3", page:0, x:.12, y:.72, w:.02, h:.02},
  ];
  const pupil = {...makeRow("pupil", Object.fromEntries(regions.map(({id}) => [id, "ng"])),
    {pages:pages.map(page => ({...page, id:"marked-" + page.id}))}), no:7, name:"児童"};
  const session = {template:{pages, regions, redoProblems}, cohorts:[{classId:"group", name:"3組", rows:[pupil]}]};
  const plan = makeReturnPlan(session, {layout:"redo", orientation:"landscape"});
  assert.equal(plan.length, 2);
  const back = plan[1];
  assert.deepEqual(back.redo.placements.map(({problem}) => problem.id), ["p1", "p3"]);
  assert.equal(back.redo.omitted, 1);

  const crops = [];
  const images = [];
  const outlines = [];
  const text = [];
  const drawing = {
    save() {}, restore() {}, scale() {}, fillRect() {},
    fillText(...args) { text.push(args); },
    strokeRect(...bounds) { outlines.push(bounds); },
    drawImage(canvas, ...bounds) { images.push([canvas.id, ...bounds]); },
  };
  const original = globalThis.document;
  globalThis.document = {createElement:() => ({getContext:() => drawing})};
  try {
    await renderReturnPage({media:{crop(page, rect) {
      crops.push([page.id, rect.id]);
      return {id:rect.id, width:60, height:40};
    }}}, session, back);
  } finally {
    globalThis.document = original;
  }

  assert.deepEqual(crops, [["original-front", "p1"], ["original-front", "outside"], ["original-reverse", "over-page"], ["original-front", "p3"]]);
  assert.deepEqual(images[0], ["p1", 10, 31, 100, 60]);
  const [outside, otherPage] = images.slice(1);
  assert.deepEqual(outside.slice(3), [20, 30]);
  assert.deepEqual(otherPage.slice(3), [30, 20]);
  assert.ok(outside[2] > 91 && outside[2] < 96);
  assert.equal(otherPage[2], outside[2]);
  assert.ok(otherPage[1] > outside[1] + 20);
  assert.deepEqual(outlines[0].slice(2), [5.5, 5.5]);
  assert.deepEqual(outlines[1].map(n => Math.round(n * 100) / 100), [20, 37, 40, 30]);
  assert.deepEqual(outlines.slice(2, 4), [outside.slice(1), otherPage.slice(1)]);
  assert.equal(outlines.length, 5);

  const titles = text.filter(([label]) => ["解き直し", "に解き直しをしましょう", "3組　7番　児童"].includes(label));
  assert.equal(titles.length, 3);
  assert.ok(titles.every(([, , y]) => y === titles[0][2]));
  assert.ok(titles[0][1] + titles[0][3] < titles[1][1]);
  assert.ok(titles[1][1] + titles[1][3] < titles[2][1] - titles[2][3]);
});

test("an A4 statistics-only redo back keeps the name and heading without a writing instruction", async () => {
  const {renderReturnPage} = await moduleUnderTest();
  const text = [];
  const boxes = [];
  const drawing = {
    save() {}, restore() {}, scale() {}, fillRect() {},
    fillText(value, x, y, width) { text.push({value, x, y, width, align:this.textAlign, font:this.font, ink:this.fillStyle}); },
    strokeRect(x, y, width, height) { boxes.push({x, y, width, height, ink:this.strokeStyle}); },
  };
  const original = globalThis.document;
  globalThis.document = {createElement:() => ({getContext:() => drawing})};
  const session = {template:{pages:[]}};
  const descriptor = {kind:"redo", widthMm:210, heightMm:297, row:{no:17, name:"長い氏名が右側に入ります"},
    cohort:{name:"6年1組"}, redo:{placements:[], omitted:0, averages:["クラス平均 9.1点", "学年平均 9.5点"]}};
  try {
    await renderReturnPage({}, session, descriptor);
    assert.deepEqual(text.map(({value}) => value), ["解き直し", "6年1組　17番　長い氏名が右側に入ります", "クラス平均 9.1点", "学年平均 9.5点"]);
    assert.deepEqual(text.slice(2).map(({y}) => y), [17, 21]);
    assert.equal(text[1].font, text[0].font);
    assert.equal(boxes.length, 0);

    text.length = 0;
    await renderReturnPage({}, session, {...descriptor, redo:{...descriptor.redo, omitted:1}});
    const [heading, instruction, identity] = text;
    assert.equal(instruction.value, "に解き直しをしましょう");
    assert.equal(instruction.ink, "#222c33");
    assert.match(instruction.font, /^4\.8px /);
    assert.equal(identity.align, "right");
    assert.equal(identity.font, heading.font);
    assert.equal(boxes.length, 1);
    const [square] = boxes;
    assert.deepEqual([square.width, square.height, square.ink], [5.5, 5.5, "#c91e32"]);
    assert.equal(square.y + 2.75, heading.y);
    assert.ok(square.x > heading.x + heading.width && square.x + square.width < instruction.x);
    assert.equal(identity.x, 200);
    assert.deepEqual([instruction.y, identity.y], [heading.y, heading.y]);
    assert.ok(heading.x + heading.width < instruction.x && instruction.x + instruction.width < identity.x - identity.width);
  } finally {
    globalThis.document = original;
  }
});

test("redo prints only the wrong registered small question beneath its common problem", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const subquestions = [
    {id: "s1", label: "小問1", x: .06, y: .22, w: .20, h: .10},
    {id: "s2", label: "小問2", x: .06, y: .34, w: .20, h: .10},
    {id: "s3", label: "小問3", x: .50, y: .20, w: .22, h: .16},
  ];
  const problem = {id: "major", label: "大問1", page: 0, x: .08, y: .1, w: .26, h: .34, subquestions};
  const regions = subquestions.map((small, index) => ({
    id: "a"+index, kind: "answer", page: 0, redoProblemId: problem.id, redoSubquestionId: small.id,
    x: small.x + .01, y: small.y + .05, w: .08, h: .035, points: 2,
  }));
  const pupil = makeRow("return", {a0: "ok", a1: "ok", a2: "ng"}, {pages});
  const active = {template: {pages, regions, redoProblems: [problem]}, cohorts: [{classId: "a", rows: [pupil]}]};
  const plan = makeReturnPlan(active, {layout: "redo", redoPaper: "A4", redoCorrectRate: true});
  assert.equal(plan.length, 2);
  const [major] = plan[1].redo.placements;
  assert.deepEqual(major.rateLines, ["小問3 0%"]);
  assert.deepEqual(major.subquestionCrops.map(crop => crop.region.id), ["s3"]);
  assert.equal(major.subquestionCrops[0].w, subquestions[2].w * 420);
  assert.equal(major.subquestionCrops[0].answerOutlines.length, 1);
  assert.equal(major.answerOutlines.length, 0);
  assert.equal(major.answerCrops.length, 0);
  assert.ok(major.masks.some(mask => mask.id === "s1"));
  assert.ok(major.masks.some(mask => mask.id === "s2"));
  assert.ok(major.subquestionCrops[0].y > major.y + major.h);

  const {renderReturnPage} = await moduleUnderTest();
  const fills = [];
  const drawing = {save() {}, restore() {}, scale() {}, drawImage() {}, fillText() {}, strokeRect() {},
    fillRect(...bounds) { fills.push(bounds); }};
  const priorDocument = globalThis.document;
  globalThis.document = {createElement: () => ({getContext: () => drawing})};
  try {
    await renderReturnPage({media: {crop: async () => ({width: 200, height: 100})}}, active, plan[1]);
    const maskedTop = fills[1][1];
    const originalTop = major.y + (subquestions[0].y - problem.y) * 297;
    assert.ok(maskedTop < originalTop - .5, "mask includes the visible edge of the printed frame");
  } finally {
    globalThis.document = priorDocument;
  }
});

test("redo uses one shared prompt and marks only the included answers of its three slots", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(210, 297)];
  const subquestions = [
    {id:"s1", label:"小問1", x:.12, y:.35, w:.55, h:.18},
    {id:"s2", label:"小問2", usePreviousPrompt:true},
    {id:"s3", label:"小問3", usePreviousPrompt:true},
  ];
  const problem = {id:"major", label:"大問1", page:0, x:.05, y:.1, w:.7, h:.12, subquestions};
  const regions = subquestions.map((slot, i) => ({id:"a"+i, kind:"answer", page:0, points:i+1,
    redoProblemId:problem.id, redoSubquestionId:slot.id, x:.15+i*.15, y:.4, w:.1, h:.05}));
  const pupil = makeRow("pupil", {a0:"ok", a1:"ng", a2:{mark:"partial", points:1}}, {pages});
  const session = {template:{pages, regions, redoProblems:[problem]}, cohorts:[{classId:"a", rows:[pupil]}]};
  function redo(includePartial) {
    return makeReturnPlan(session, {layout:"redo", redoIncludePartial:includePartial, redoCorrectRate:true})[1].redo;
  }
  for (const includePartial of [false, true]) {
    const back = redo(includePartial);
    const [placement] = back.placements;
    assert.equal(back.missing, 0);
    assert.equal(placement.subquestionCrops.length, 1);
    const [crop] = placement.subquestionCrops;
    assert.equal(crop.region.id, "s1");
    assert.equal(crop.answerOutlines.length, includePartial ? 2 : 1);
    assert.ok(Math.abs(crop.answerOutlines[0].x - (regions[1].x - crop.region.x) * 210) < 1e-7);
    assert.ok(!crop.masks.some(mask => mask.id === "s1"));
    assert.equal(placement.answerCrops.length, 0);
    assert.deepEqual(placement.rateLines, [includePartial ? "小問2 0%　小問3 0%" : "小問2 0%"]);
  }
  problem.h = .5;
  const [inside] = redo(true).placements;
  assert.equal(inside.subquestionCrops.length, 0);
  assert.equal(inside.answerOutlines.length, 2);
  assert.equal(inside.preserve.filter(region => region.id === "s1").length, 1);
});

test("redo without a registered small prompt keeps only the incorrect answer as a fallback", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const problem = {id: "major", label: "大問1", page: 0, x: .08, y: .1, w: .30, h: .14,
    subquestions: [{id: "s1", label: "小問1"}, {id: "s2", label: "小問2"}, {id: "s3", label: "小問3"}]};
  const regions = problem.subquestions.map((small, index) => ({
    id: "a"+index, kind: "answer", page: 0, redoProblemId: problem.id, redoSubquestionId: small.id,
    x: index === 1 ? .5 : .2, y: .15, w: .06, h: .035, points: 2,
  }));
  const pupil = makeRow("return", {a0: "ok", a1: "ng", a2: {mark: "partial", points: 1}}, {pages});
  const active = {template: {pages, regions, redoProblems: [problem]}, cohorts: [{classId: "a", rows: [pupil]}]};
  const back = makeReturnPlan(active, {layout: "redo"})[1];
  assert.equal(back.redo.missing, 1);
  assert.equal(back.redo.placements[0].subquestionCrops.length, 0);
  assert.deepEqual(back.redo.placements[0].answerCrops.map(crop => crop.region.id), ["a1"]);
  assert.deepEqual(back.redo.placements[0].masks.map(mask => mask.id), ["a0", "a2"]);
});

test("redo keeps each answer once when a registered prompt and an answer cross crop boundaries", async () => {
  const {makeReturnPlan, renderReturnPage} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const problem = {id:"major", label:"大問1", page:0, x:.05, y:.08, w:.35, h:.23, subquestions:[
    {id:"inside", label:"小問1", x:.29, y:.12, w:.09, h:.10},
    {id:"outside", label:"小問2", x:.36, y:.19, w:.23, h:.10},
  ]};
  const answer = (id, redoSubquestionId, x, y, w, h) => ({
    id, kind:"answer", page:0, redoProblemId:"major", redoSubquestionId, x, y, w, h, points:2,
  });
  const regions = [
    answer("crosses-major", "inside", .34, .16, .09, .03),
    answer("crosses-small", "outside", .57, .22, .08, .03),
    answer("stays-in-major", "outside", .345, .24, .04, .02),
    answer("stays-in-small", "outside", .49, .24, .025, .02),
  ];
  const pupil = makeRow("return", Object.fromEntries(regions.map(({id}) => [id, "ng"])), {pages});
  const session = {template:{pages, regions, redoProblems:[problem]}, cohorts:[{classId:"a", rows:[pupil]}]};
  const [, back] = makeReturnPlan(session, {layout:"redo", orientation:"landscape"});
  const [major] = back.redo.placements;
  const [small] = major.subquestionCrops;
  assert.deepEqual(major.answerCrops.map(crop => crop.region.id), ["crosses-major", "crosses-small"]);
  assert.equal(major.answerOutlines.length, 1);
  assert.equal(small.answerOutlines.length, 1);
  assert.ok(major.answerCrops.every(crop => crop.y > small.y + small.h));
  assert.ok(major.preserve.some(region => region.id === "stays-in-major"));
  assert.ok(small.masks.some(region => region.id === "crosses-small"));
  assert.ok(small.masks.some(region => region.id === "stays-in-major"));

  const operations = [];
  const drawing = {
    save() {}, restore() {}, scale() {}, fillText() {}, strokeRect() {},
    drawImage(crop, ...bounds) { operations.push({crop:crop.id, bounds}); },
    fillRect(...bounds) { operations.push({fill:true, bounds}); },
  };
  const previous = globalThis.document;
  globalThis.document = {createElement:() => ({getContext:() => drawing})};
  try {
    await renderReturnPage({media:{crop:async (_source, region) => ({id:region.id, width:100, height:100})}}, session, back);
  } finally {
    globalThis.document = previous;
  }
  const redraw = operations.findLastIndex(({crop, bounds}) => crop === "major" && bounds.length === 8);
  const fileX = major.x + (.35 - problem.x) * 420;
  const fileY = major.y + (.17 - problem.y) * 297;
  const hiddenAfterRedraw = operations.findIndex(({fill, bounds:[x, y, w, h]}, index) =>
    index > redraw && fill && fileX >= x && fileX <= x + w && fileY >= y && fileY <= y + h);
  assert.ok(redraw >= 0 && hiddenAfterRedraw > redraw, "the fragment of the moved answer stays hidden after common content is restored");
});

test("redo includes partial-credit slots only when enabled without counting them as correct", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const problem = {id:"major", label:"大問1", page:0, x:.08, y:.10, w:.34, h:.25, subquestions:[
    {id:"a", label:"小問1", x:.12, y:.14, w:.13, h:.08},
    {id:"b", label:"小問2", x:.48, y:.19, w:.10, h:.08},
  ]};
  const regions = [
    {id:"inside", redoSubquestionId:"a", x:.14, y:.17, w:.04, h:.02},
    {id:"outside", redoSubquestionId:"b", x:.49, y:.22, w:.04, h:.02},
  ].map(region => ({...region, kind:"answer", page:0, redoProblemId:"major", points:4}));
  const pupil = makeRow("return", {inside:{mark:"partial", points:2}, outside:{mark:"partial", points:1}}, {pages});
  const correct = makeRow("peer", {inside:"ok", outside:"ok"}, {pages});
  const session = {template:{pages, regions, redoProblems:[problem]}, cohorts:[{classId:"a", rows:[pupil, correct]}]};
  const options = {layout:"redo", orientation:"landscape", redoCorrectRate:true};
  assert.equal(makeReturnPlan(session, options)[1].kind, "blank");
  const included = makeReturnPlan(session, {...options, redoIncludePartial:true})[1];
  assert.equal(included.kind, "redo");
  const [major] = included.redo.placements;
  assert.match(major.rateLines.join(" "), /小問1 50%.*小問2 50%/);
  assert.equal(major.answerOutlines.length, 1);
  assert.equal(major.subquestionCrops[0].answerOutlines.length, 1);
  assert.equal(major.answerCrops.length, 0);
});


test("redo keeps small questions inside the major crop and adds red outlines only to mistakes", async () => {
  const {makeReturnPlan, renderReturnPage} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const problem = {id: "major", label: "大問1", page: 0, x: .05, y: .08, w: .47, h: .35, subquestions: [
    {id: "s1", label: "小問1", x: .08, y: .13, w: .16, h: .09},
    {id: "s2", label: "小問2", x: .27, y: .13, w: .16, h: .09},
    {id: "s3", label: "小問3", x: .41, y: .17, w: .20, h: .12},
  ]};
  const regions = problem.subquestions.map((small, index) => ({
    id: "a"+index, kind: "answer", page: 0, redoProblemId: problem.id, redoSubquestionId: small.id,
    x: small.x + .03, y: small.y + .05, w: .06, h: .025, points: 2,
  }));
  const pupil = makeRow("return", {a0: "ok", a1: "ng", a2: "ng"}, {pages});
  const active = {template: {pages, regions, redoProblems: [problem]}, cohorts: [{classId: "a", rows: [pupil]}]};
  const [,back] = makeReturnPlan(active, {layout: "redo", redoPaper: "A4", redoCorrectRate: true});
  const [major] = back.redo.placements;
  assert.deepEqual(major.subquestionCrops.map(crop => crop.region.id), ["s3"]);
  assert.ok(major.subquestionCrops[0].masks.some(mask => mask.id === "s2"));
  assert.equal(major.answerCrops.length, 0);
  assert.equal(major.answerOutlines.length, 1);
  assert.ok(major.answerOutlines[0].x > major.x + (regions[0].x - problem.x) * 420);
  assert.ok(major.masks.every(mask => mask.id !== "s1" && mask.id !== "s2" && mask.id !== "a0" && mask.id !== "a1"));
  assert.match(major.rateLines.join(), /小問2 .*小問3/);
  assert.doesNotMatch(major.rateLines.join(), /小問1/);

  const cropIds = [];
  const images = [];
  const outlines = [];
  const drawing = {save() {}, restore() {}, scale() {}, fillRect() {}, fillText() {},
    drawImage(...args) { images.push(args); },
    strokeRect(...bounds) { outlines.push([this.strokeStyle, ...bounds]); }};
  const previous = globalThis.document;
  globalThis.document = {createElement: () => ({getContext: () => drawing})};
  try {
    await renderReturnPage({media: {crop: async (_source, region) => {
      cropIds.push(region.id);
      return {width: 100, height: 100, id: region.id};
    }}}, active, back);
  } finally {
    globalThis.document = previous;
  }
  assert.deepEqual(cropIds, ["major", "s3"]);
  assert.ok(images.some(([crop, ...bounds]) => crop.id === "major" && bounds.length === 8));
  assert.deepEqual(outlines[0].slice(3), [5.5, 5.5]);
  assert.deepEqual(outlines.map(outline => outline[0]), ["#c91e32", "#c91e32", "#c91e32"]);
});

test("printed mark ink fills answer height, with aspect ratio and opacity preserved in narrow fields", async () => {
  const {renderReturnPage} = await import("../alpha-return.mjs?printed-mark-ink");
  const assets = {
    "grade-circle-hand.svg": {width:60, height:100, ink:[10, 20, 40, 60]},
    "grade-triangle-hand.svg": {width:80, height:80, ink:[8, 20, 48, 40]},
    "grade-cross-hand.svg": {width:90, height:80, ink:[20, 10, 60, 60]},
  };
  const calls = [];
  const stack = [];
  const drawing = {
    globalAlpha:1,
    save() { stack.push(this.globalAlpha); },
    restore() { this.globalAlpha = stack.pop(); },
    beginPath() {}, rect() {}, clip() {}, fillRect() {},
    drawImage(image, ...bounds) {
      if (image.asset) calls.push([image.asset, this.globalAlpha, ...bounds.map(value => Math.round(value))]);
    },
  };
  const before = {document:globalThis.document, Image:globalThis.Image};
  globalThis.Image = class {
    set src(url) {
      this.asset = url.split("/").at(-1);
      const source = assets[this.asset];
      this.naturalWidth = source.width;
      this.naturalHeight = source.height;
      queueMicrotask(() => this.onload());
    }
  };
  globalThis.document = {createElement:() => ({getContext(_type, options) {
    if (!options.willReadFrequently) return drawing;
    let image;
    return {
      drawImage(input) { image = input; },
      getImageData(_x, _y, width, height) {
        const data = new Uint8ClampedArray(width * height * 4);
        const [left, top, w, h] = assets[image.asset].ink;
        for (let y = top; y < top + h; y++) {
          for (let x = left; x < left + w; x++) data[(y * width + x) * 4 + 3] = 255;
        }
        return {data};
      },
    };
  }})};
  try {
    const regions = [
      {id:"q1", kind:"answer", page:0, x:.1, y:.1, w:.4, h:.2},
      {id:"q2", kind:"answer", page:0, x:.55, y:.1, w:.4, h:.2},
      {id:"q3", kind:"answer", page:0, x:.8, y:.55, w:.1, h:.3},
    ];
    const row = {pages:[{}], grades:{q1:{mark:"ok"}, q2:{mark:"partial"}, q3:{mark:"ng"}}};
    await renderReturnPage({media:{canvas:async () => ({width:100, height:150})}}, {template:{regions}},
      {kind:"test", widthMm:100, heightMm:150, row, cohort:{}, pages:[0]});
    assert.deepEqual(calls, [
      ["grade-circle-hand.svg", .55, 10, 20, 40, 60, 160, 120, 160, 240],
      ["grade-triangle-hand.svg", .55, 8, 20, 48, 40, 456, 120, 288, 240],
      ["grade-cross-hand.svg", .55, 20, 10, 60, 60, 640, 800, 80, 80],
    ]);
    assert.equal(drawing.globalAlpha, 1);
  } finally {
    if (before.document === undefined) delete globalThis.document; else globalThis.document = before.document;
    if (before.Image === undefined) delete globalThis.Image; else globalThis.Image = before.Image;
  }
});

test("redo section choices match the registration numbers and omit unusable sections", async () => {
  const {redoSectionChoices} = await moduleUnderTest();
  const pages = [paper(257, 364), paper(257, 364)];
  const reachable = {x:.1, y:.2, w:.25, h:.1};
  const redoProblems = [
    {id:"back", page:1, label:"裏の問1", ...reachable},
    {id:"missing", page:0, label:"旧データ"},
    {id:"front", page:0, label:"表の問2", ...reachable},
    {id:"no-links", page:1, label:"裏の問2", ...reachable},
  ];
  const regions = [
    {id:"f", page:0, kind:"answer", redoProblemId:"front", ...reachable},
    {id:"b", page:1, kind:"answer", redoProblemId:"back", ...reachable},
    {id:"m", page:0, kind:"answer", redoProblemId:"missing", ...reachable},
    {id:"s", page:1, kind:"score", redoProblemId:"no-links", ...reachable},
  ];
  const registered = {pages, regions, redoProblems};
  assert.deepEqual(redoSectionChoices(registered), [
    {id:"front", label:"表の大問2"},
    {id:"back", label:"裏の大問3"},
  ]);
  assert.deepEqual(redoSectionChoices({pages, regions}), []);
  assert.deepEqual(redoSectionChoices({...registered, pages:[...pages, paper(257, 364)]}), []);
});

test("selecting redo sections filters the reverse while retaining paired paper and statistics", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(257, 364), paper(257, 364)];
  const redoProblems = [
    {id:"back", page:1, x:.1, y:.2, w:.2, h:.1},
    {id:"front", page:0, x:.1, y:.2, w:.2, h:.1},
  ];
  const regions = [
    {id:"f", page:0, kind:"answer", points:2, redoProblemId:"front", x:.15, y:.22, w:.1, h:.04},
    {id:"b", page:1, kind:"answer", points:3, redoProblemId:"back", x:.15, y:.22, w:.1, h:.04},
  ];
  const row = makeRow("pupil", {f:"ng", b:"ng"}, {pages});
  const academicTest = {template:{pages, redoProblems, regions}, cohorts:[{classId:"group", name:"1組", rows:[row]}]};
  const options = {layout:"redo", redoPaper:"A4"};
  const selected = makeReturnPlan(academicTest, {...options, redoSectionIds:["back", "removed"]});
  const outputIds = plan => plan[1].redo.placements.map(({problem}) => problem.id);
  assert.deepEqual(outputIds(selected), ["back"]);
  assert.deepEqual(selected.map(({kind, side, pages, widthMm, heightMm}) =>
    [kind, side, pages, widthMm, heightMm]), [
    ["test", 1, [0, 1], 210, 297], ["redo", 2, [], 210, 297],
  ]);
  assert.deepEqual(outputIds(makeReturnPlan(academicTest, options)), ["front", "back"]);
  assert.deepEqual(outputIds(makeReturnPlan(academicTest, {...options, redoSectionIds:null})), ["front", "back"]);
  assert.deepEqual(outputIds(makeReturnPlan(academicTest, {...options, redoSectionIds:new Set(["front"])})), ["front"]);

  const empty = makeReturnPlan(academicTest, {...options, redoSectionIds:[]});
  assert.deepEqual(empty.map(({kind, side, pages}) => [kind, side, pages]), [["test", 1, [0, 1]], ["blank", 2, []]]);
  assert.deepEqual(outputIds(empty), []);
  const dimensions = plan => [plan[0].widthMm, plan[0].heightMm];
  assert.deepEqual(dimensions(makeReturnPlan(academicTest, {layout:"redo", paper:"A4"})), [210, 297]);
  assert.deepEqual(dimensions(makeReturnPlan(academicTest, {layout:"redo", paper:"A3"})), [297, 420]);
  assert.deepEqual(dimensions(makeReturnPlan(academicTest, {layout:"redo", paper:"B5", orientation:"landscape"})), [257, 182]);
  assert.deepEqual(dimensions(makeReturnPlan(academicTest, {layout:"redo", paper:"A3", redoPaper:"A4"})), [210, 297]);

  const averagesOnly = makeReturnPlan(academicTest, {...options, redoSectionIds:[], redoClassAverage:true});
  assert.equal(averagesOnly[1].kind, "redo");
  assert.deepEqual(outputIds(averagesOnly), []);
  assert.match(averagesOnly[1].redo.averages[0], /クラス平均.*合計 0点/);
});

test("width fitting includes the widest registered small problem or separate answer crop", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297)];
  const problem = {id:"major", page:0, x:.05, y:.1, w:.2, h:.12, subquestions:[
    {id:"large", label:"小問1", x:.05, y:.3, w:.8, h:.12},
    {id:"fallback", label:"小問2"},
  ]};
  const regions = [
    {id:"a", redoSubquestionId:"large", x:.1, y:.34, w:.25, h:.04},
    {id:"b", redoSubquestionId:"fallback", x:.025, y:.65, w:.94, h:.06},
  ].map(region => ({...region, kind:"answer", page:0, redoProblemId:"major", points:2}));
  const pupils = [makeRow("small", {a:"ng", b:"ok"}, {pages}), makeRow("answer", {a:"ng", b:"ng"}, {pages})];
  const active = {template:{pages, regions, redoProblems:[problem]}, cohorts:[{classId:"c", rows:pupils}]};
  const plans = makeReturnPlan(active, {layout:"redo", paper:"A4", orientation:"landscape"})
    .filter(page => page.side === 2).map(page => page.redo);
  assert.deepEqual(plans.map(({oversized, reduced}) => [oversized, reduced]), [
    [[], ["表の大問1"]], [[], ["表の大問1"]],
  ]);
  const [smallOnly, withAnswer] = plans.map(({placements}) => placements[0]);
  assert.ok(Math.abs(smallOnly.scale * smallOnly.subquestionCrops[0].w - 277) < .000001);
  assert.ok(Math.abs(withAnswer.scale * withAnswer.answerCrops[0].w - 277) < .000001);
  assert.ok(withAnswer.scale < smallOnly.scale);
});


test("wide written problems fit automatically but reducing excess height is optional", async () => {
  const {makeReturnPlan} = await moduleUnderTest();
  const pages = [paper(420, 297), paper(420, 297)];
  const redoProblems = [
    {id:"choice", page:0, x:.05, y:.10, w:100/420, h:50/297},
    {id:"written", page:1, x:.10, y:.20, w:300/420, h:90/297},
    {id:"later", page:1, x:.05, y:.70, w:120/420, h:40/297},
  ];
  const regions = redoProblems.map(problem => ({id:problem.id, kind:"answer", page:problem.page,
    redoProblemId:problem.id, x:problem.x+.02, y:problem.y+.02, w:.15, h:.05, points:5}));
  const pupil = makeRow("return", {choice:"ng", written:"ng", later:"ng"}, {pages});
  const active = {template:{pages, regions, redoProblems}, cohorts:[{classId:"group", rows:[pupil]}]};
  const options = {layout:"redo", paper:"A4", orientation:"landscape", redoSectionIds:["written", "later"]};
  const output = settings => makeReturnPlan(active, {...options, ...settings})[1].redo;

  const original = output({});
  assert.deepEqual(original.oversized, []);
  assert.equal(original.omitted, 0);
  assert.deepEqual(original.placements.map(({problem, scale}) => [problem.id, scale]), [
    ["written", 277/300], ["later", 1],
  ]);
  assert.deepEqual(original.reduced, ["裏の大問2"]);
  assert.deepEqual(output({redoFitOversized:true}), original);

  const larger = output({paper:"B4", redoFitOversized:true});
  assert.equal(larger.placements[0].scale, 1);
  assert.equal(larger.placements[0].w, 300);

  const taller = {...active, template:{...active.template, redoProblems:redoProblems.map(problem =>
    problem.id === "written" ? {...problem, h:220/297} : problem)}};
  const unscaledTall = makeReturnPlan(taller, options)[1].redo;
  assert.deepEqual(unscaledTall.oversized, ["裏の大問2"]);
  assert.deepEqual(unscaledTall.placements.map(({problem}) => problem.id), ["later"]);

  const scaledTall = makeReturnPlan(taller, {...options, redoSectionIds:["written"], redoFitOversized:true})[1].redo.placements[0];
  assert.ok(Math.abs(scaledTall.scale - 174/225) < .000001);
});
