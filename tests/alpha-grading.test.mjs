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

test("answer paper follows the question at 300% and edits anchored text before storing it", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const legacy = { kind: "text", x: .6, y: .7, text: "以前の注釈" };
  const input = { written: { points: 0, notes: [legacy] } };
  const source = { ...template, regions: [{ ...written, x: .69, y: .72, w: .18, h: .12 }, choice, vocabulary] };
  const { root, row, byClass } = gradeView(renderGrade, { grades: input, source });

  const cardComment = byClass("grade-card-comments", "button");
  assert.ok(cardComment);
  assert.equal(cardComment.hidden, false);
  assert.equal(cardComment.textContent, "以前の注釈");
  await byClass("grade-card-zoom", "button").fire("click");
  const dialog = byClass("grade-dialog");
  const attr = (key, value) => dialog.find(node => Object.hasOwn(node.attrs, key)
    && (value === undefined || node.attrs[key] === value));
  const toolbar = byClass("grade-paper-header");
  const slider = attr("data-alpha-answer-zoom");
  const sheet = byClass("grade-paper-sheet");
  assert.equal(toolbar.find(node => node === slider), slider);
  assert.equal(toolbar.find(node => node === sheet), null);
  assert.equal(Number(slider.value), 100);
  assert.equal(slider.attrs.max, 300);
  const paper = byClass("grade-paper");
  const canvas = dialog.find(node => node.tag === "canvas");
  paper.getBoundingClientRect = () => ({ left: 50, top: 40, width: 200, height: 200 });
  paper.clientWidth = 200;
  paper.clientHeight = 200;
  const scaledCanvasBounds = () => ({ left: 50 - paper.scrollLeft, top: 40 - paper.scrollTop,
    width: parseInt(sheet.style.width) * 2, height: parseInt(sheet.style.width) * 3 });
  canvas.getBoundingClientRect = scaledCanvasBounds;
  slider.value = "300";
  await slider.fire("input");
  assert.equal(sheet.style.width, "300%");
  assert.equal(attr("data-alpha-answer-zoom-value").textContent, "300%");
  assert.equal(Math.round(paper.scrollLeft), 368);
  assert.equal(Math.round(paper.scrollTop), 602);

  const drawing = attr("data-alpha-annotation-mode", "line");
  const textMode = attr("data-alpha-annotation-mode", "text");
  const viewMode = attr("data-alpha-annotation-mode", "view");
  canvas.getBoundingClientRect = () => ({ left: -100, top: 40, width: 400, height: 300 });
  const pointer = { button: 0, pointerId: 1, isPrimary: true, pointerType: "touch" };
  const place = async (start, end = start) => {
    await canvas.fire("pointerdown", { ...pointer, clientX: start[0], clientY: start[1] });
    await canvas.fire("pointerup", { ...pointer, clientX: end[0], clientY: end[1] });
  };
  await place([0, 100], [100, 130]);
  assert.deepEqual(row.grades.written.notes, [legacy]);

  await drawing.fire("click");
  const style = attr("data-alpha-annotation-line-style");
  const thickness = attr("data-alpha-annotation-line-thickness");
  assert.equal(style.value, "wave");
  assert.equal(thickness.value, "thin");
  assert.ok(style.children.some(node => node.attrs.value === "double"));
  style.value = "wave";
  thickness.value = "thick";
  await style.fire("change");
  await thickness.fire("change");
  await place([0, 100], [100, 130]);
  assert.deepEqual(row.grades.written.notes[1], {
    kind: "line", x: .25, y: .2, x2: .5, y2: .3, style: "wave", thickness: "thick",
  });
  await canvas.fire("pointerdown", { ...pointer, clientX: 0, clientY: 100 });
  await canvas.fire("pointerdown", { ...pointer, pointerId: 2, isPrimary: false, clientX: 50, clientY: 150 });
  await canvas.fire("pointerup", { ...pointer, clientX: 100, clientY: 130 });
  assert.equal(row.grades.written.notes.length, 2);

  await textMode.fire("click");
  const form = attr("data-alpha-annotation-editor");
  const text = attr("data-alpha-annotation-text");
  assert.equal(form.hidden, true);
  assert.equal(text.tag, "textarea");
  assert.equal(form.find(node => node === text), text);
  byClass("grade-paper-workspace").getBoundingClientRect = paper.getBoundingClientRect;
  form.getBoundingClientRect = () => ({ width: 140, height: 110 });
  await place([180, 210]);
  assert.equal(form.hidden, false);
  assert.equal(text.ownerDocument.activeElement, text);
  assert.deepEqual([form.style.left, form.style.top], ["54px", "84px"]);
  assert.equal(row.grades.written.notes.length, 2);
  await form.fire("submit");
  assert.equal(row.grades.written.notes.length, 2);
  text.value = "取り消す文字";
  await attr("data-alpha-annotation-cancel").fire("click");
  assert.equal(form.hidden, true);
  assert.equal(row.grades.written.notes.length, 2);

  await textMode.fire("click");
  await place([180, 210]);
  let cancelledClose = false;
  await dialog.fire("cancel", { preventDefault() { cancelledClose = true; } });
  assert.equal(cancelledClose, true);
  assert.equal(form.hidden, true);
  assert.equal(dialog.open, true);

  await textMode.fire("click");
  await place([180, 210]);
  text.value = "一行目\n二行目";
  const size = attr("data-alpha-annotation-text-size");
  size.value = "large";
  await size.fire("change");
  canvas.getBoundingClientRect = () => ({ left: -198, top: -40, width: 400, height: 300 });
  await paper.fire("scroll");
  assert.deepEqual([form.style.left, form.style.top], ["32px", "84px"]);
  await form.fire("submit");
  assert.equal(form.hidden, true);
  assert.deepEqual(row.grades.written.notes[2], { kind: "text", x: .7, y: 170 / 300, text: "一行目\n二行目", size: "large" });
  assert.match(cardComment.textContent, /以前の注釈.*一行目\s+二行目/su);
  assert.equal(viewMode.attrs["aria-pressed"], "true");
  assert.equal(canvas.style.touchAction, "auto");

  const move = attr("data-alpha-move-text", "2");
  assert.ok(move);
  await move.fire("pointerdown", { ...pointer, clientX: 80, clientY: 120 });
  await move.fire("pointermove", { ...pointer, clientX: 100, clientY: 150 });
  await move.fire("pointerup", { ...pointer, clientX: 100, clientY: 150 });
  assert.ok(Math.abs(row.grades.written.notes[2].x - .75) < 1e-10);
  assert.ok(Math.abs(row.grades.written.notes[2].y - (170 / 300 + .1)) < 1e-10);

  const third = attr("data-alpha-annotation-index", "2");
  const noteSize = third.find(node => Object.hasOwn(node.attrs, "data-alpha-annotation-note-size"));
  noteSize.value = "small";
  await noteSize.fire("change");
  assert.equal(row.grades.written.notes[2].size, "small");
  assert.deepEqual(row.grades.written.notes[0], legacy);

  await attr("data-alpha-answer-page", "1").fire("click");
  assert.equal(drawing.disabled, true);
  assert.equal(textMode.disabled, true);
  assert.equal(slider.value, "300");
  canvas.getBoundingClientRect = scaledCanvasBounds;
  paper.scrollLeft = 80;
  paper.scrollTop = 200;
  slider.value = "200";
  await slider.fire("input");
  assert.equal(Math.round(paper.scrollLeft), 20);
  assert.equal(Math.round(paper.scrollTop), 100);
  assert.equal(root.find(node => node.attrs.id === "alpha-grade-answers").attrs["aria-labelledby"], "alpha-grade-tab-1");
});

test("stamp phrases appear as buttons and the selected button controls the next impression", async t => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const phrases = ["よくできました", "式も書きましょう", "もう一度確認"];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: key => key === "yutori-alpha-annotation-stamps-v1" ? JSON.stringify(phrases) : null },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });

  const { byClass, row } = gradeView(renderGrade);
  await byClass("grade-card-zoom", "button").fire("click");
  const dialog = byClass("grade-dialog");
  const stampMode = dialog.find(node => node.attrs["data-alpha-annotation-mode"] === "stamp");
  await stampMode.fire("click");
  const group = dialog.find(node => Object.hasOwn(node.attrs, "data-alpha-annotation-stamps"));
  assert.ok(group);
  assert.equal(group.hidden, false);
  assert.deepEqual(group.children.map(node => [node.tag, node.children[0], node.attrs["aria-pressed"]]),
    [["button", phrases[0], "true"], ["button", phrases[1], "false"], ["button", phrases[2], "false"]]);
  await group.children[1].fire("click");
  assert.deepEqual(group.children.map(node => node.attrs["aria-pressed"]), ["false", "true", "false"]);

  const canvas = dialog.find(node => node.tag === "canvas");
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 250 });
  const pointer = { button: 0, pointerId: 1, clientX: 170, clientY: 90 };
  await canvas.fire("pointerdown", pointer);
  await canvas.fire("pointerup", pointer);
  assert.equal(row.grades.written.notes[0].text, phrases[1]);
  assert.equal(row.grades.written.notes[0].stamp, true);
  assert.equal(group.children[1].attrs["aria-pressed"], "true");
});

test("annotation tools can be pinned independently and selected from the pinned controls", async t => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const saved = new Map([["yutori-alpha-annotation-stamps-v1", '["確認しましょう"]']]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });

  const { byClass, render } = gradeView(renderGrade);
  const open = () => byClass("grade-card-zoom", "button").fire("click");
  await open();
  let dialog = byClass("grade-dialog");
  const attr = (key, value) => dialog.find(node => Object.hasOwn(node.attrs, key)
    && (value === undefined || node.attrs[key] === value));
  assert.deepEqual(byClass("grade-paper-modes").children.map(node => node.children[0]),
    ["スタンプ", "赤線", "文字", "閲覧"]);
  const stampPin = attr("data-alpha-pin-tools", "stamp");
  const linePin = attr("data-alpha-pin-tools", "line");
  const stamps = attr("data-alpha-annotation-stamps");
  const lines = attr("data-alpha-line-options");
  assert.equal(stamps.hidden, true);
  assert.equal(lines.hidden, true);

  stampPin.checked = true;
  await stampPin.fire("change");
  assert.equal(stamps.hidden, false);
  assert.equal(lines.hidden, true);
  linePin.checked = true;
  await linePin.fire("change");
  assert.equal(lines.hidden, false);

  await attr("data-alpha-annotation-stamp", "0").fire("click");
  assert.equal(attr("data-alpha-annotation-mode", "stamp").attrs["aria-pressed"], "true");
  const style = attr("data-alpha-annotation-line-style");
  style.value = "double";
  await style.fire("change");
  assert.equal(attr("data-alpha-annotation-mode", "line").attrs["aria-pressed"], "true");
  assert.equal(style.value, "double");
  await attr("data-alpha-annotation-mode", "view").fire("click");
  assert.equal(stamps.hidden, false);
  assert.equal(lines.hidden, false);
  await attr("data-alpha-answer-page", "1").fire("click");
  assert.equal(stamps.hidden, false);
  assert.equal(attr("data-alpha-annotation-stamp", "0").disabled, true);
  assert.equal(style.disabled, true);

  render("class");
  await open();
  dialog = byClass("grade-dialog");
  assert.equal(attr("data-alpha-pin-tools", "stamp").checked, true);
  assert.equal(attr("data-alpha-pin-tools", "line").checked, true);
  assert.equal(attr("data-alpha-annotation-stamps").hidden, false);
  assert.equal(attr("data-alpha-line-options").hidden, false);
});

test("the answer dialog moves among available students on the same question", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const makeRow = (no, name, fields) => ({ ...structuredClone(submitted), no, name, ...fields });
  const { byClass, tab } = gradeView(renderGrade, {
    grades: { written: { notes: [{ kind: "text", text: "最初の児童", x: .3, y: .3 }] } },
    additionalRows: [makeRow(2, "欠席児童", { absent: true }), makeRow(3, "架空二人目", {})],
  });
  await byClass("grade-card-zoom", "button").fire("click");
  const dialog = byClass("grade-dialog");
  const title = dialog.find(node => node.tag === "h2");
  const button = value => dialog.find(node => node.attrs["data-alpha-answer-student"] === value);
  const note = () => dialog.find(node => node.attrs["data-alpha-annotation-index"] === "0");
  assert.ok(button("previous"));
  assert.equal(button("previous").disabled, true);
  assert.ok(note());
  await button("next").fire("click");
  assert.equal(byClass("grade-dialog"), dialog);
  assert.equal(title.textContent, "3番 架空二人目");
  assert.equal(tab(1).attrs["aria-selected"], "true");
  assert.equal(button("next").disabled, true);
  assert.equal(note(), null);

  await button("previous").fire("click");
  assert.equal(title.textContent, "1番 架空児童");
  assert.ok(note());

  const attr = (key, value) => dialog.find(node => Object.hasOwn(node.attrs, key)
    && (value === undefined || value === node.attrs[key]));
  const canvas = dialog.find(node => node.tag === "canvas");
  const preview = byClass("grade-paper");
  preview.getBoundingClientRect = () => ({ left: 50, top: 40, width: 200, height: 200 });
  canvas.getBoundingClientRect = () => ({
    left: 50 - preview.scrollLeft, top: 40 - preview.scrollTop, width: 600, height: 900,
  });
  const zoom = attr("data-alpha-answer-zoom");
  zoom.value = "275";
  await zoom.fire("input");
  await attr("data-alpha-answer-page", "1").fire("click");
  preview.scrollLeft = 213;
  preview.scrollTop = 347;

  await button("next").fire("click");
  assert.equal(zoom.value, "275");
  assert.equal(attr("data-alpha-answer-page", "1").attrs["aria-pressed"], "true");
  assert.deepEqual([preview.scrollLeft, preview.scrollTop].map(Math.round), [213, 347]);
  await button("previous").fire("click");
  assert.deepEqual([preview.scrollLeft, preview.scrollTop].map(Math.round), [213, 347]);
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
function gradeView(renderGrade, { grades = {}, save = async () => {}, active, nameKana, additionalRows = [], source = template, partial = {}, message = () => {}, cohorts = [], selection = "class", go = () => {} } = {}) {
  const ownerDocument = { defaultView: { innerWidth: 1200, innerHeight: 800 }, querySelector: () => null };
  class GradeNode {
    constructor(tag, attrs = {}, children = []) {
      this.tag = tag;
      this.attrs = attrs;
      this.children = [];
      this.append(...children);
      this.handlers = {};
      this.style = { setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } };
      this.dataset = {};
      this.ownerDocument = ownerDocument;
      this.isConnected = true;
    }
    addEventListener(event, callback) { this.handlers[event] = callback; }
    setAttribute(key, value) { this.attrs[key] = value; }
    append(...children) {
      this.children.push(...children);
      for (const child of children) if (child instanceof GradeNode) child.parent = this;
    }
    replaceChildren(...children) {
      for (const child of this.children) if (child instanceof GradeNode) child.parent = null;
      this.children = [];
      this.append(...children);
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
      this.parent = null;
    }
    getBoundingClientRect() { return { width: 300, height: 100, top: 80, left: 892, right: 1192 }; }
    focus() { ownerDocument.activeElement = this; }
    select() {}
    showModal() { this.open = true; }
    setPointerCapture() {}
    getContext() {
      return new Proxy({ measureText: text => ({ width: text.length * 10 }) }, {
        get: (target, key) => target[key] ?? (() => {}),
      });
    }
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
  const row = { ...structuredClone(submitted), grades, no: 1, name: "架空児童", nameKana };
  const session = { id: "session", name: "架空テスト", template: structuredClone(source), partial, currentQuestions: { class: active },
    cohorts: [{ classId: "class", name: "1組", rows: [row, ...additionalRows] }, ...cohorts] };
  const root = el("main", {});
  const render = (classIds) => renderGrade({
    root, el, state: { sessions: [session] }, save, go, message, media: { crop: async () => el("canvas", {}), canvas: async () => ({ width: 2000, height: 1000 }) },
  }, "session", classIds);
  render(selection);
  return { root, row, session, render, byLabel: (label) => root.find(node => node.attrs["aria-label"] === label),
    tab: (number) => root.find(node => node.attrs.role === "tab" && node.children[0] === String(number)),
    byClass: (className, tag) => root.find(node => (!tag || node.tag === tag) && node.attrs.class?.split(" ").includes(className)) };
}

test("the last grading tab opens results without saving and returns to the previous question", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  let saves = 0;
  const { root, session, tab } = gradeView(renderGrade, {
    active: "choice", grades: { choice: { mark: "ok", points: 2 } },
    save: async () => { saves += 1; },
  });
  const answerPanel = root.find(node => node.attrs.id === "alpha-grade-answers");
  const resultsPanel = root.find(node => node.attrs.id === "alpha-grade-results");
  assert.ok(resultsPanel);
  assert.equal(tab(2).attrs["aria-selected"], "true");
  await tab(2).fire("keydown", { key: "End" });
  assert.equal(tab("結果の確認").attrs["aria-selected"], "true");
  assert.equal(answerPanel.hidden, true);
  assert.equal(resultsPanel.hidden, false);
  assert.equal(saves, 0);
  assert.equal(session.currentQuestions.class, "choice");
  await resultsPanel.find(node => node.tag === "button" && node.children[0] === "採点へ戻る").fire("click");
  assert.equal(tab(2).attrs["aria-selected"], "true");
  assert.equal(answerPanel.hidden, false);
  assert.equal(saves, 0);
});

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
test("grading switches between the roster name and its reading without rebuilding the answer cards", async t => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const values = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });

  const { byClass, byLabel, render } = gradeView(renderGrade, {
    nameKana: "かくう じどう",
    additionalRows: [{ ...structuredClone(submitted), no: 2, name: "読みのない児童" }],
  });
  const choice = byLabel("氏名の表示");
  assert.equal(choice.value, "name");
  const card = byClass("grade-card");
  const zoom = byLabel("1番 架空児童の答案全体を開く");
  assert.ok(zoom);
  assert.ok(byLabel("2番 読みのない児童の答案全体を開く"));

  choice.value = "kana";
  await choice.fire("change");
  assert.equal(byClass("grade-card"), card);
  assert.equal(card.find(node => node.tag === "strong").textContent, "1番 かくう じどう");
  assert.equal(byLabel("1番 かくう じどうの答案全体を開く"), zoom);
  assert.ok(byLabel("2番 読みのない児童の答案全体を開く"));

  render("class");
  assert.equal(byLabel("氏名の表示").value, "kana");
  assert.ok(byLabel("1番 かくう じどうの答案全体を開く"));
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
test("combined grading groups unique selected classes and shares navigation and layout without losing single-class position", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const secondRow = { ...structuredClone(submitted), no: 1, name: "架空児童" };
  const other = { ...structuredClone(submitted), no: 2, name: "対象外" };
  const destinations = [];
  const { root, byClass, byLabel, tab, render } = gradeView(renderGrade, {
    active: "choice", selection: ["grade3", "class", "grade3"],
    cohorts: [{ classId: "grade2", name: "2組", rows: [other] }, { classId: "grade3", name: "3組", rows: [secondRow] }],
    go: (...args) => destinations.push(args),
  });

  const panel = root.find(node => node.attrs.id === "alpha-grade-answers");
  assert.deepEqual(panel.children.map(group => group.attrs["data-alpha-grade-class"]), ["class", "grade3"]);
  assert.deepEqual(panel.children.map(group => group.children[0].children[0]), ["1組", "3組"]);
  assert.equal(byClass("grade-session-info").children[0].children[0], "架空テスト · 1組・3組");
  assert.match(byClass("grade-session-info").children[1].textContent, /0 \/ 2人/);
  const grids = panel.children.map(group => group.children[1]);
  assert.ok(grids[0].find(node => node.attrs["aria-label"] === "1組 1番 架空児童の答案全体を開く"));
  assert.ok(grids[1].find(node => node.attrs["aria-label"] === "3組 1番 架空児童の答案全体を開く"));
  await root.find(node => node.tag === "button" && node.children[0] === "3組の答案の割り当て").fire("click");
  assert.deepEqual(destinations, [["assign", { sessionId: "session", classId: "grade3" }]]);
  assert.equal(tab(1).attrs["aria-selected"], "true");
  const columns = byLabel("横方向の答案数");
  columns.value = "4";
  await columns.fire("change");
  assert.deepEqual(grids.map(grid => grid.dataset.columns), ["4", "4"]);

  const cropCard = grids.map(grid => grid.find(node => node.attrs.class === "grade-card"));
  await cropCard[0].fire("focusin");
  await grids[0].fire("keydown", { target: cropCard[0], key: "ArrowDown" });
  assert.equal(cropCard[0].ownerDocument.activeElement, cropCard[1]);

  await tab(3).fire("click");
  render(["class", "grade3"]);
  assert.equal(tab(3).attrs["aria-selected"], "true");
  render("class");
  assert.equal(tab(2).attrs["aria-selected"], "true");
  assert.equal(byClass("grade-class-group"), null);
  assert.ok(byLabel("1番 架空児童の答案全体を開く"));

  render(["class", "missing"]);
  assert.equal(byClass("grade-screen"), null);
});

test("combined palette, reset and completion only cover the selected classes", async t => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const notes = [{ text: "確認" }];
  const secondRow = { ...structuredClone(submitted), no: 1, name: "架空児童", grades: {} };
  const third = { ...structuredClone(submitted), no: 1, name: "対象外", grades: { written: { mark: "partial", points: 3 } } };
  const selectedPool = { written: { mark: "ok", points: 4 } };
  const excludedPool = { written: { mark: "ng", points: 0 } };
  const oldConfirm = globalThis.confirm;
  const prompts = [];
  globalThis.confirm = text => { prompts.push(text); return true; };
  t.after(() => { if (oldConfirm === undefined) delete globalThis.confirm; else globalThis.confirm = oldConfirm; });

  const { root, row, byClass, tab } = gradeView(renderGrade, {
    selection: ["class", "grade2"], grades: { written: { mark: "ok", points: 4, notes }, choice: { mark: "ok", points: 2 } },
    cohorts: [{ classId: "grade2", name: "2組", rows: [secondRow], unassignedGrades: [selectedPool] },
      { classId: "grade3", name: "3組", rows: [third], unassignedGrades: [excludedPool] }],
  });
  const fill = root.find(node => node.attrs["data-alpha-palette-fill"] === "ng");
  const undo = root.find(node => Object.hasOwn(node.attrs, "data-alpha-palette-undo"));
  assert.equal(tab(1).attrs["data-complete"], "false");
  await fill.fire("click");
  assert.equal(tab(1).attrs["data-complete"], "true");
  assert.equal(secondRow.grades.written.mark, "ng");
  assert.equal(third.grades.written.mark, "partial");
  await undo.fire("click");
  assert.equal(secondRow.grades.written, undefined);
  assert.equal(tab(1).attrs["data-complete"], "false");
  await fill.fire("click");

  await byClass("grade-question-reset").fire("click");
  assert.match(prompts[0], /1組・2組.*設問1/);
  assert.match(prompts[0], /2人.*未割り当て1件/);
  assert.deepEqual(row.grades.written, { points: 0, notes });
  assert.equal(row.grades.choice.mark, "ok");
  assert.equal(secondRow.grades.written, undefined);
  assert.equal(selectedPool.written, undefined);
  assert.deepEqual(third.grades.written, { mark: "partial", points: 3 });
  assert.deepEqual(excludedPool.written, { mark: "ng", points: 0 });
  assert.equal(tab(1).attrs["data-complete"], "false");
  assert.equal(undo.disabled, true);
});

test("the sticky grading header groups session info and question controls without wrapping the answers", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const { root, byClass, byLabel } = gradeView(renderGrade);
  const sticky = byClass("grade-sticky");
  const info = byClass("grade-session-info");
  assert.ok(sticky);
  assert.equal(sticky.children[0], info);
  assert.equal(sticky.find(node => node.attrs.id === "alpha-grade-answers"), null);
  assert.ok(root.find(node => node.attrs.id === "alpha-grade-answers"));
  assert.deepEqual(info.children.map(child => child.tag), ["h1", "p"]);
  assert.equal(info.children[0].children[0], "架空テスト · 1組");
  assert.match(info.children[1].textContent, /採点済み 0.*未採点 1/);

  const toolbar = byClass("grade-question-toolbar");
  const settings = byClass("grade-question-settings");
  assert.deepEqual(sticky.children, [info, toolbar]);
  assert.deepEqual(toolbar.children, [settings, byClass("grade-tabs")]);
  assert.deepEqual(settings.children, [byClass("grade-rubric-settings"), byClass("grade-column-setting"), byClass("grade-name-setting"), byClass("grade-question-reset")]);
  assert.deepEqual(settings.children[0].children.map(label => label.children[0]), ["〇配点", "△配点"]);
  assert.equal(byLabel("横方向の答案数"), settings.children[1].children[1]);
  assert.equal(settings.children[3].children[0], "この問題の採点をリセット");
  assert.equal(settings.children[3].disabled, true);
});

test("focus scrolls the active grading control fully into the settings strip", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const { byClass } = gradeView(renderGrade, { grades: { written: { mark: "ok", points: 4 } } });
  const settings = byClass("grade-question-settings");
  const reset = byClass("grade-question-reset");
  settings.scrollLeft = 20;
  settings.getBoundingClientRect = () => ({ left: 10, width: 160 });
  reset.getBoundingClientRect = () => ({ left: 100, right: 210 });
  await settings.fire("focusin", { target: reset });
  assert.equal(settings.scrollLeft, 60);
});

test("question reset confirms and clears only this class and question while keeping notes and the rubric", async t => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const notes = [{ text: "書き方を確認" }];
  const other = { ...structuredClone(submitted), no: 2, name: "架空児童2" };
  const absent = { no: 3, name: "架空児童3", absent: true, confirmed: false, pages: [] };
  const confirm = globalThis.confirm;
  const prompts = [];
  let accepted = false;
  globalThis.confirm = text => { prompts.push(text); return accepted; };
  t.after(() => { if (confirm === undefined) delete globalThis.confirm; else globalThis.confirm = confirm; });
  let saves = 0;
  const { root, row, session, tab, byClass } = gradeView(renderGrade, {
    source: { ...template, regions: [{ ...written, label: "作文" }, choice, vocabulary] },
    grades: { written: { mark: "partial", points: 3, notes }, choice: { mark: "ok", points: 2 } },
    additionalRows: [other, absent], partial: { written: 2 }, save: async () => { saves += 1; },
  });
  const originalPages = row.pages;
  const pool = { written: { mark: "ok", points: 4 }, choice: { mark: "ng", points: 0 } };
  const anotherClass = { classId: "other", name: "2組", rows: [{
    ...structuredClone(submitted), grades: { written: { mark: "ok", points: 4 } },
  }] };
  const unchangedClass = structuredClone(anotherClass);
  session.cohorts[0].unassignedGrades = [pool];
  session.cohorts.push(anotherClass);

  await root.find(node => node.attrs["data-alpha-palette-fill"] === "ng").fire("click");
  const undo = root.find(node => Object.hasOwn(node.attrs, "data-alpha-palette-undo"));
  const reset = byClass("grade-question-reset");
  assert.equal(reset.disabled, false);
  assert.equal(undo.disabled, false);
  assert.equal(tab(1).attrs["data-complete"], "true");
  await reset.fire("click");
  assert.equal(saves, 1);
  assert.equal(row.grades.written.mark, "partial");
  assert.equal(other.grades.written.mark, "ng");
  assert.equal(tab(1).attrs["data-complete"], "true");
  assert.match(prompts[0], /1組/);
  assert.match(prompts[0], /設問1.*作文/);
  assert.match(prompts[0], /2人.*未割り当て1件/);

  accepted = true;
  reset.focus();
  await reset.fire("click", { detail: 0 });
  assert.equal(reset.ownerDocument.activeElement, tab(1));
  assert.equal(saves, 2);
  assert.deepEqual(row.grades.written, { points: 0, notes });
  assert.equal(row.grades.written.notes, notes);
  assert.equal(row.pages, originalPages);
  assert.equal(row.confirmed, true);
  assert.equal(other.grades.written, undefined);
  assert.deepEqual(row.grades.choice, { mark: "ok", points: 2 });
  assert.deepEqual(pool, { choice: { mark: "ng", points: 0 } });
  assert.deepEqual(anotherClass, unchangedClass);
  assert.equal(session.template.regions[0].points, 4);
  assert.equal(session.partial.written, 2);
  assert.equal(tab(1).attrs["data-complete"], "false");
  assert.equal(reset.disabled, true);
  assert.equal(undo.disabled, true);
});

test("failed question reset restores grades, completion and prior bulk undo", async t => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const confirm = globalThis.confirm;
  globalThis.confirm = () => true;
  t.after(() => { if (confirm === undefined) delete globalThis.confirm; else globalThis.confirm = confirm; });
  let rejectSave;
  let saves = 0;
  const save = () => ++saves === 1 ? Promise.resolve() : new Promise((_resolve, reject) => { rejectSave = reject; });
  const { root, row, tab, byClass } = gradeView(renderGrade, { save });
  await root.find(node => node.attrs["data-alpha-palette-fill"] === "ok").fire("click");
  const grade = row.grades.written;
  const reset = byClass("grade-question-reset");
  const undo = root.find(node => Object.hasOwn(node.attrs, "data-alpha-palette-undo"));
  const pending = reset.fire("click");
  assert.equal(row.grades.written, undefined);
  assert.equal(reset.disabled, true);
  assert.equal(undo.disabled, true);
  assert.equal(tab(1).attrs["data-complete"], "false");
  rejectSave(new Error("保存失敗"));
  await pending;
  assert.equal(row.grades.written, grade);
  assert.equal(reset.disabled, false);
  assert.equal(undo.disabled, false);
  assert.equal(tab(1).attrs["data-complete"], "true");
});

test("grading maximum and partial defaults commit with Enter or blur within the rubric", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const source = { ...template, regions: [{ ...written, points: 1 }, { ...choice, points: 10 }] };
  const messages = [];
  const other = { ...structuredClone(submitted), no: 2, name: "架空児童2",
    grades: { written: { mark: "partial", points: .75, notes: [] } } };
  const { row, session, byLabel, tab, byClass } = gradeView(renderGrade, {
    source, partial: { choice: .5 }, grades: { written: { mark: "ok", points: 1, notes: [{ text: "既存" }] } },
    additionalRows: [other], message: text => messages.push(text),
  });
  const maximum = byLabel("この設問の満点");
  const initial = byLabel("この設問の部分点初期値");
  assert.equal(maximum.value, 1);
  assert.equal(initial.value, .5);
  initial.valueAsNumber = 5;
  await initial.fire("keydown", { key: "Enter" });
  assert.equal(initial.value, .5);
  assert.match(messages.at(-1), /満点.*1点/);
  assert.match(messages.at(-1), /先に「〇配点」/);

  maximum.valueAsNumber = 10;
  await maximum.fire("keydown", { key: "Enter" });
  assert.equal(session.template.regions[0].points, 10);
  assert.equal(source.regions[0].points, 1);
  assert.deepEqual(row.grades.written, { mark: "ok", points: 10, notes: [{ text: "既存" }] });
  assert.equal(other.grades.written.points, .75);
  assert.equal(studentResult(session.template, row).points, 10);
  assert.equal(initial.value, 5);
  assert.equal(initial.max, "10");
  assert.equal(byClass("grade-card-points", "input").max, "10");
  initial.valueAsNumber = 5;
  await initial.fire("keydown", { key: "Enter" });
  assert.equal(session.partial.written, 5);
  maximum.valueAsNumber = 4;
  await maximum.fire("change");
  assert.equal(session.template.regions[0].points, 10);
  assert.match(messages.at(-1), /△配点（初期値）は5点/);

  await tab(2).fire("click");
  const nextInitial = byLabel("この設問の部分点初期値");
  assert.equal(nextInitial.value, .5);
  nextInitial.valueAsNumber = 5;
  await nextInitial.fire("keydown", { key: "Enter", isComposing: true });
  assert.equal(session.partial.choice, .5);
  await nextInitial.fire("blur");
  assert.equal(session.partial.choice, 5);

  const selectPartial = byClass("alpha-grade-palette-pens")
    .find(node => node.attrs["data-alpha-palette-mark"] === "partial");
  await selectPartial.fire("click");
  await byClass("grade-crop", "button").fire("click");
  const individual = byClass("grade-card-points", "input");
  assert.equal(row.grades.choice.points, 5);
  await byClass("grade-card-points", "button").fire("click");
  individual.valueAsNumber = 6.5;
  await individual.fire("keydown", { key: "Enter" });
  assert.equal(row.grades.choice.points, 6.5);

  const nextMaximum = byLabel("この設問の満点");
  nextMaximum.valueAsNumber = 6;
  await nextMaximum.fire("blur");
  assert.equal(nextMaximum.value, 10);
  assert.equal(row.grades.choice.points, 6.5);
  assert.match(messages.at(-1), /6\.5点.*満点/);
});

test("a rejected rubric save restores the question maximum, correct grade and displayed initial value", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const { row, session, byLabel } = gradeView(renderGrade, {
    grades: { written: { mark: "ok", points: 4 } }, save: async () => { throw new Error("保存失敗"); },
  });
  const maximum = byLabel("この設問の満点");
  maximum.valueAsNumber = 8;
  await maximum.fire("change");
  assert.equal(session.template.regions[0].points, 4);
  assert.equal(row.grades.written.points, 4);
  assert.equal(maximum.value, 4);
  assert.equal(byLabel("この設問の部分点初期値").value, 2);
});
test("grading maximum holds the partial scores of temporarily unassigned papers", async () => {
  const { renderGrade } = await import("../alpha-grading.mjs");
  const messages = [];
  const { session, byLabel } = gradeView(renderGrade, { message: text => messages.push(text) });
  const partial = { mark: "partial", points: 3.25 };
  const correct = { mark: "ok", points: 4 };
  session.cohorts[0].unassignedGrades = [{ written: partial }, { written: correct }];
  const maximum = byLabel("この設問の満点");
  maximum.valueAsNumber = 3;
  await maximum.fire("keydown", { key: "Enter" });
  assert.equal(maximum.value, 4);
  assert.match(messages.at(-1), /3\.25点/);
  maximum.valueAsNumber = 8;
  await maximum.fire("keydown", { key: "Enter" });
  assert.equal(correct.points, 8);
  assert.equal(partial.points, 3.25);
});
test("crop annotations use the same clipped frame as the rotated answer image", async () => {
  const { cropPageBounds } = await import("../alpha-media.mjs");
  assert.deepEqual(
    cropPageBounds({ width: 1200, height: 800, rotation: 90, shiftX: .04, angle: -2 },
      { x: .75, y: .25, w: .4, h: .5 }, { width: 100, height: 300 }),
    { x: -300, y: -150, width: 400, height: 600 },
  );
});
