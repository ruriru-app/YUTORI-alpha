import { drawAnswerAnnotation } from "./alpha-annotations.mjs";
import { cropPageBounds } from "./alpha-media.mjs";
import { annotationStampMaxLength, loadAnnotationStamps } from "./alpha-stamp-settings.mjs";
import { loadPaletteSettings, loadPalettePosition, savePalettePosition } from "./alpha-palette-settings.mjs";

const gradeColumnLimit = 14;
const gradingNamePreference = "yutori-alpha-grading-name-v1";
const annotationPinPreference = "yutori-alpha-annotation-pins-v1";

function gradingColumns(value) {
  return Number.isInteger(value) && value >= 1 && value <= gradeColumnLimit ? value : null;
}

const marks = {
  ok: { symbol: "○", label: "正解" },
  ng: { symbol: "×", label: "不正解" },
  partial: { symbol: "△", label: "部分点" },
};

export function questionRegions(template) {
  return (template?.regions ?? []).filter(region => region.kind === "answer");
}

function scoreLimit(value) {
  const points = Number(value);
  return Number.isFinite(points) ? Math.max(0, points) : 0;
}

function addPoints(left, right) {
  return left && right ? Number((left + right).toPrecision(15)) : left + right;
}

function questionPage(question) {
  return Number(question.page ?? 0);
}

function hasMark(grade) {
  return Object.hasOwn(marks, grade?.mark);
}

function hasGradingResult(grade) {
  return hasMark(grade) || scoreLimit(grade?.points) > 0;
}

function awarded(grade, max) {
  if (grade?.mark === "ok") return max;
  if (grade?.mark === "partial") return Math.min(max, scoreLimit(grade.points));
  return 0;
}

export function studentResult(template, row) {
  const questions = questionRegions(template);
  const requiredPages = new Set((template?.pages ?? []).map((_page, index) => index));
  const criteria = new Set(template?.criteria ?? []);
  for (const question of questions) {
    requiredPages.add(questionPage(question));
    if (question.criterion) criteria.add(question.criterion);
  }
  const byCriterion = Object.fromEntries([...criteria].map(name => [name, { points: 0, max: 0 }]));
  const usable = row?.confirmed && !row.absent;
  let max = 0;
  let points = 0;
  let graded = 0;
  for (const question of questions) {
    const limit = scoreLimit(question.points);
    const grade = usable && row.pages?.[questionPage(question)] ? row.grades?.[question.id] : undefined;
    const earned = awarded(grade, limit);
    if (hasMark(grade)) graded += 1;
    max = addPoints(max, limit);
    points = addPoints(points, earned);
    if (question.criterion) {
      const criterion = byCriterion[question.criterion];
      criterion.max = addPoints(criterion.max, limit);
      criterion.points = addPoints(criterion.points, earned);
    }
  }

  let status = "ungraded";
  if (row?.absent) status = "absent";
  else if (!usable || [...requiredPages].some(index => !row.pages?.[index])) status = "missing";
  else if (graded && graded === questions.length) status = "complete";
  else if (graded) status = "partial";

  return { status, points, max, byCriterion };
}

function questionGradeValue(row, question, mark, points) {
  const notes = row.grades?.[question.id]?.notes ?? [];
  const grade = { points: awarded({ mark, points }, scoreLimit(question.points)), notes };
  if (Object.hasOwn(marks, mark)) grade.mark = mark;
  return grade;
}

export function setQuestionGrade(row, question, mark, points) {
  const grade = questionGradeValue(row, question, mark, points);
  writePaletteGrade(row, question.id, grade);
  return grade;
}

export function gradingProgress(session) {
  const progress = { complete: 0, partial: 0, ungraded: 0, absent: 0, missing: 0 };
  for (const { rows } of session.cohorts) {
    for (const row of rows) progress[studentResult(session.template, row).status] += 1;
  }
  return {
    ...progress,
    ready: progress.complete + progress.absent > 0 && !progress.partial && !progress.ungraded && !progress.missing,
  };
}

function makeButton(el, text, onClick, attrs = {}) {
  const button = el("button", { type: "button", ...attrs }, text);
  button.addEventListener("click", onClick);
  return button;
}

function numberField(el, max, value, label, attrs = {}) {
  const input = el("input", { type: "number", min: 0, max, step: "any", class: "grade-points", "aria-label": label, ...attrs });
  input.value = value;
  return input;
}

function enteredPoints(input, max) {
  const value = input.valueAsNumber;
  return Number.isFinite(value) && value >= 0 && value <= max ? value : null;
}

function bindPointCommit(input, commit) {
  input.addEventListener("change", () => commit(false, true));
  input.addEventListener("blur", () => commit(false, false));
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    return commit(true, true);
  });
}

function rosterName(row, style) {
  const name = style === "kana" ? row.nameKana || row.name : row.name;
  return `${row.no}番 ${name}`;
}

export function paletteStroke(grade, pen) {
  return grade?.mark === pen ? "" : pen;
}

export function unmarkedPaletteRows(rows, question) {
  const page = questionPage(question);
  return rows.filter(row => row.confirmed && !row.absent && row.pages?.[page] && !hasMark(row.grades?.[question.id]));
}

const paletteGutter = 8;

export function boundPalettePosition({ left, top }, size, viewport) {
  const topEdge = viewport.headerBottom + paletteGutter;
  const clamp = (value, start, end) => Math.round(Math.max(start, Math.min(value, end)));
  return {
    left: clamp(left, paletteGutter, viewport.width - size.width - paletteGutter),
    top: clamp(top, topEdge, viewport.height - size.height - paletteGutter),
  };
}

function attachPaletteDrag(palette, handle) {
  const doc = palette.ownerDocument;
  const viewport = doc.defaultView;
  const header = doc.querySelector(".topbar");
  const headerBottom = () => Math.max(0, header?.getBoundingClientRect().bottom ?? 0);

  function measure() {
    const bounds = palette.getBoundingClientRect();
    palette.style.setProperty("--palette-header", headerBottom() + "px");
    palette.style.setProperty("--palette-width-measured", bounds.width + "px");
    palette.style.setProperty("--palette-height-measured", bounds.height + "px");
  }

  function place(position, persist = false) {
    palette.dataset.dragged = "true";
    palette.style.setProperty("--palette-left", position.left + "px");
    palette.style.setProperty("--palette-top", position.top + "px");
    if (persist) savePalettePosition(position);
  }

  function move(left, top, persist) {
    const size = palette.getBoundingClientRect();
    const bounds = {
      width: doc.documentElement.clientWidth || viewport.innerWidth,
      height: viewport.innerHeight,
      headerBottom: headerBottom() + handle.offsetHeight,
    };
    const position = boundPalettePosition({ left, top }, size, bounds);
    place(position, persist);
    return position;
  }

  let drag = null;
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    const { left, top } = palette.getBoundingClientRect();
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left, top, last: null };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", event => {
    if (event.pointerId !== drag?.pointer) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.last && Math.hypot(dx, dy) < 3) return;
    drag.last = move(drag.left + dx, drag.top + dy);
  });
  function finishDrag(event) {
    if (event.pointerId !== drag?.pointer) return;
    if (drag.last) savePalettePosition(drag.last);
    drag = null;
  }
  handle.addEventListener("pointerup", finishDrag);
  handle.addEventListener("pointercancel", finishDrag);
  handle.addEventListener("lostpointercapture", finishDrag);
  handle.addEventListener("keydown", event => {
    const shift = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!shift || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const { left, top } = palette.getBoundingClientRect();
    const step = event.shiftKey ? 32 : 12;
    move(left + shift[0] * step, top + shift[1] * step, true);
  });

  measure();
  const stored = loadPalettePosition();
  if (stored) place(stored);
  if (viewport.ResizeObserver) {
    const observer = new viewport.ResizeObserver(() => {
      if (palette.isConnected) measure();
      else observer.disconnect();
    });
    observer.observe(palette);
    if (header) observer.observe(header);
  }
}

function createGradingPalette(el, choosePen, fill, undo) {
  const settings = loadPaletteSettings();
  const handle = makeButton(el, "移動 ⋮⋮", () => {}, {
    class: "alpha-grade-palette-grip", "data-alpha-palette-drag": "",
    "aria-label": "採点パレットを移動", title: "ドラッグまたは矢印キーで移動",
  });
  const markButtons = Object.keys(marks).map(mark => [mark, makeButton(el, marks[mark].symbol, () => choosePen(mark), {
    "data-alpha-palette-mark": mark,
    "aria-label": marks[mark].label + "のペンを選択", title: marks[mark].label + "のペンを選択",
  })]);
  const fillButtons = ["ok", "ng"].map(mark => makeButton(el, "残りを" + marks[mark].symbol, () => fill(mark), {
    "data-alpha-palette-fill": mark,
  }));
  const clear = makeButton(el, "ペンを解除", () => choosePen(""), { "data-alpha-palette-clear": "" });
  const undoButton = makeButton(el, "一括を取り消す", undo, { "data-alpha-palette-undo": "" });
  const extra = el("div", { class: "grade-actions" }, clear, undoButton);
  const art = el("img", {
    class: "alpha-grade-palette-art", alt: "", draggable: "false",
    src: new URL("./assets/grading-palette.svg", import.meta.url).href,
  });
  const selections = Object.keys(marks).map(mark => [mark, el("img", {
    class: "alpha-grade-palette-selection", alt: "", draggable: "false", hidden: true, "data-mark": mark,
    src: new URL(`./assets/grading-palette-${mark}.svg`, import.meta.url).href,
  })]);
  const palette = el("aside", {
    class: "alpha-grade-palette", "aria-label": "採点パレット",
    "data-position": settings.position, "data-size": settings.size, "data-direction": settings.direction,
  }, handle, el("div", { class: "alpha-grade-palette-actions" }, art, ...selections.map(([, image]) => image),
    el("div", { class: "alpha-grade-palette-pens" }, ...markButtons.map(([, button]) => button)),
    el("div", { class: "alpha-grade-palette-fill" }, ...fillButtons)));

  function refresh(pen, canFill, canUndo, busy) {
    for (const [mark, button] of markButtons) {
      button.setAttribute("aria-pressed", String(pen === mark));
      button.disabled = busy;
    }
    for (const [mark, image] of selections) image.hidden = pen !== mark;
    clear.disabled = !pen || busy;
    for (const button of fillButtons) button.disabled = !canFill || busy;
    undoButton.disabled = !canUndo || busy;
  }
  return { palette, handle, extra, refresh };
}

function writePaletteGrade(row, id, grade) {
  if (grade) (row.grades ??= {})[id] = grade;
  else if (row.grades) delete row.grades[id];
}

function revealHorizontally(scroller, target) {
  const bounds = target.getBoundingClientRect();
  const viewport = scroller.getBoundingClientRect();
  const left = viewport.left + (scroller.clientLeft ?? 0);
  const right = left + (scroller.clientWidth ?? viewport.width);
  if (bounds.left < left) scroller.scrollLeft -= Math.ceil(left - bounds.left);
  else if (bounds.right > right) scroller.scrollLeft += Math.ceil(bounds.right - right);
}

function createGradeResults(el, session, initialClassId, { openQuestion, back, download, getNameStyle }) {
  const { template, cohorts } = session;
  const questions = questionRegions(template);
  const usedCriteria = new Set(questions.map(question => question.criterion).filter(Boolean));
  const criteria = [...new Set([...(template.criteria ?? []), ...usedCriteria])].filter(name => usedCriteria.has(name));
  const numberOrder = new Intl.Collator("ja", { numeric: true });
  const statuses = { absent: "欠席", missing: "答案未確認・不足", ungraded: "未採点", partial: "採点途中" };
  const summary = el("section", { class: "grade-results-summary", "aria-live": "polite" });
  const tableWrap = el("div", {
    class: "grade-results-table-wrap", tabindex: "0", role: "region", "aria-label": "採点結果の一覧",
  });
  const goBack = makeButton(el, "採点へ戻る", () => { rememberScroll(); back(); });
  const panel = el("div", {
    id: "alpha-grade-results", class: "grade-results", role: "tabpanel",
    "aria-labelledby": "alpha-grade-tab-results", hidden: true,
  }, summary, tableWrap, el("div", { class: "grade-results-footer" }, goBack));
  let scrollTop = 0;
  let scrollLeft = 0;

  function rememberScroll() {
    if (panel.hidden) return;
    scrollTop = tableWrap.scrollTop;
    scrollLeft = tableWrap.scrollLeft;
  }

  tableWrap.addEventListener("scroll", rememberScroll);

  function select(label, options, value) {
    const control = el("select", { "aria-label": label },
      ...options.map(([key, caption]) => el("option", { value: key }, caption)));
    control.value = value || options[0]?.[0] || "";
    control.addEventListener("change", refresh);
    return { control, field: el("label", { class: "field" }, el("span", {}, label), control) };
  }

  const classOptions = cohorts.map(cohort => [String(cohort.classId),
    cohorts.some(other => other !== cohort && other.name === cohort.name)
      ? [cohort.school, cohort.name].filter(Boolean).join(" ") : cohort.name]);
  const classSelect = select("表示クラス", classOptions,
    classOptions.find(([id]) => id === String(initialClassId))?.[0]);
  const sort = select("並び順", [["number", "出席番号順"], ["score", "合計点順"]]);
  const scope = select("集計範囲", [["class", "表示クラス（正答率・平均点）"], ["grade", "同学年（正答率・平均点）"]]);
  const controls = el("div", { class: "grade-results-controls", hidden: true },
    el("section", { class: "panel stack" }, el("h3", {}, "表示"), classSelect.field, sort.field, scope.field),
    download ? el("section", { class: "panel stack" }, el("h3", {}, "結果を書き出す"),
      makeButton(el, "CSVを書き出す", exportCsv, { class: "primary" })) : null);

  function markFor(row, question) {
    if (row.absent || !row.confirmed || !row.pages?.[questionPage(question)]) return "";
    const grade = row.grades?.[question.id];
    return hasMark(grade) ? grade.mark : "";
  }

  const pointsShown = result => result.status === "complete" || result.status === "partial";
  const pointText = points => Number.isInteger(points) ? points.toFixed(1) : String(points);
  const questionNumber = index => String(index + 1).padStart(2, "0");
  const percentage = questionMarks => {
    const assessed = questionMarks.filter(Boolean);
    return assessed.length ? Math.round(100 * assessed.filter(mark => mark === "ok").length / assessed.length) : 0;
  };
  const cohortGrade = cohort => String(cohort.grade || session.grade || "").normalize("NFKC").trim().replace(/年(生)?$/, "");

  function resultsData() {
    const position = Math.max(0, classOptions.findIndex(([id]) => id === classSelect.control.value));
    const cohort = cohorts[position];
    if (!cohort) return null;
    const className = classOptions[position][1];
    const grade = cohortGrade(cohort);
    const acrossGrade = scope.control.value === "grade";
    const scopeLabel = acrossGrade ? "同学年" : "表示クラス";
    const gradeRows = acrossGrade && grade ? cohorts.filter(item => cohortGrade(item) === grade).flatMap(item => item.rows) : cohort.rows;
    const rows = cohort.rows.map(row => ({
      row, result: studentResult(template, row), questionMarks: questions.map(question => markFor(row, question)),
    }));
    const scopedResults = gradeRows === cohort.rows ? rows.map(item => item.result) : gradeRows.map(row => studentResult(template, row));
    const completed = scopedResults.filter(result => result.status === "complete");
    const average = completed.length ? completed.reduce((sum, result) => addPoints(sum, result.points), 0) / completed.length : 0;
    const rates = questions.map(question => percentage(gradeRows.map(row => markFor(row, question))));
    return { className, scopeLabel, rows, average, rates };
  }

  function head(className, ...children) {
    return el("th", { class: "grade-results-" + className, scope: "col" }, ...children);
  }

  function cell(className, ...children) {
    return el("td", { class: "grade-results-" + className }, ...children);
  }

  function refresh() {
    rememberScroll();
    const data = resultsData();
    if (!data) return;
    const { className, scopeLabel, rows, average, rates } = data;
    const complete = rows.filter(({ result }) => result.status === "complete").length;
    const absent = rows.filter(({ result }) => result.status === "absent").length;
    summary.replaceChildren(el("h2", {}, className), el("div", { class: "grade-results-meta" },
      el("span", {}, "人数：" + rows.length + "人"), el("span", {}, "採点完了人数：" + complete + "人"),
      absent ? el("span", {}, "欠席：" + absent + "人") : null,
      el("span", {}, scopeLabel + "の平均点：" + (Math.round(average * 10) / 10).toFixed(1) + "点"),
      el("span", {}, "問題別正答率：" + scopeLabel)));
    const heading = el("tr", {}, head("number", "番号"), head("name", "氏名"),
      head("score", el("span", {}, "合計点"), el("small", { class: "grade-results-rate-label" }, "正答率(%)")),
      ...criteria.map(criterion => head("criterion", criterion)),
      ...questions.map((question, index) => {
        const number = questionNumber(index);
        const maximum = scoreLimit(question.points);
        const partial = Math.min(maximum, scoreLimit(session.partial?.[question.id] ?? maximum / 2));
        const detail = ["問題：" + (question.label || number), "模範解答：" + (question.answer || "未登録"),
          "○配点：" + pointText(maximum), "△配点：" + pointText(partial)].join("\n");
        const open = makeButton(el, number, () => { rememberScroll(); openQuestion(index); }, {
          class: "grade-results-question-button", title: detail,
          "aria-label": "設問 " + number + "（正答率 " + rates[index] + "%）を採点",
        });
        open.append(el("span", { class: "grade-results-rate" }, rates[index] + "%"));
        return head("question", open);
      }));
    const scoreForSort = ({ result }) => pointsShown(result) ? result.points : 0;
    const sorted = rows.toSorted((a, b) =>
      (sort.control.value === "score" ? scoreForSort(b) - scoreForSort(a) : 0)
      || numberOrder.compare(String(a.row.no), String(b.row.no)));
    const body = sorted.map(({ row, result, questionMarks }) => {
      const name = getNameStyle?.() === "kana" ? row.nameKana || row.name : row.name;
      return el("tr", { "data-status": result.status }, cell("number", String(row.no).padStart(2, "0")),
        el("td", { class: "grade-results-name", title: name }, name),
        cell("score", pointsShown(result) ? pointText(result.points) : statuses[result.status],
          result.status === "partial" ? el("small", { class: "grade-results-state" }, statuses.partial) : null),
        ...criteria.map(criterion => cell("criterion", pointsShown(result) ? pointText(result.byCriterion[criterion].points) : "—")),
        ...questionMarks.map(mark => cell("question", el("span", {
          class: "grade-results-mark", "data-mark": mark || "blank", "aria-label": marks[mark]?.label ?? "未採点",
        }, marks[mark]?.symbol ?? "—"))));
    });
    tableWrap.replaceChildren(el("table", { class: "grade-results-table", "aria-label": session.name + "の採点結果" },
      el("thead", {}, heading), el("tbody", {}, ...body)));
    tableWrap.scrollTop = scrollTop;
    tableWrap.scrollLeft = scrollLeft;
  }

  function exportCsv() {
    const data = resultsData();
    if (!data) return;
    const { className, scopeLabel, rows, rates } = data;
    const header = ["出席番号", "氏名", "合計点", "正答率(%)", ...criteria,
      ...questions.map((question, index) => (questionNumber(index) + " " + (question.label || "")).trim())];
    const records = rows.map(({ row, result, questionMarks }) => [row.no, row.name,
      pointsShown(result) ? result.points : statuses[result.status], result.status === "absent" ? "" : percentage(questionMarks),
      ...criteria.map(criterion => pointsShown(result) ? result.byCriterion[criterion].points : ""),
      ...questionMarks.map(mark => marks[mark]?.symbol ?? "")]);
    const max = questions.reduce((sum, question) => addPoints(sum, scoreLimit(question.points)), 0);
    const summaryRow = [scopeLabel + "の問題別正答率(%)", "", "満点 " + max, "", ...criteria.map(() => ""), ...rates];
    const escapeCell = value => '"' + String(value ?? "").replaceAll('"', '""') + '"';
    const csv = "\uFEFF" + [header, ...records, [], summaryRow].map(row => row.map(escapeCell).join(",")).join("\r\n");
    const filename = [session.name, className, "採点結果"].filter(Boolean).join("_").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    download(csv, filename + ".csv", "text/csv;charset=utf-8");
  }

  return { panel, controls, refresh };
}

export function renderGrade(ctx, sessionId, classId) {
  const { root, state, el, media, sidebar } = ctx;
  const session = state.sessions.find(item => item.id === sessionId);
  const classIds = new Set(Array.isArray(classId) ? classId : [classId]);
  const cohorts = session?.cohorts.filter(item => classIds.has(item.classId)) ?? [];
  if (!cohorts.length || cohorts.length !== classIds.size) {
    root.replaceChildren(el("section", { class: "panel stack" },
      el("p", {}, "採点するクラスが見つかりません。"),
      makeButton(el, "採点一覧へ", () => ctx.go("grading"))));
    return;
  }

  const combined = cohorts.length > 1;
  const classNames = cohorts.map(cohort => {
    const duplicated = cohorts.some(other => other !== cohort && other.name === cohort.name);
    return duplicated && cohort.school ? cohort.school + " " + cohort.name : cohort.name;
  });
  const scopeName = classNames.join("・");
  const rows = cohorts.flatMap(cohort => cohort.rows);
  const selectionKey = combined ? "classes:" + JSON.stringify([...classIds].sort()) : cohorts[0].classId;
  const questions = questionRegions(session.template);
  const selectedQuestions = session.currentQuestions ??= {};
  let index = Math.max(0, questions.findIndex(question => question.id === selectedQuestions[selectionKey]));
  let selectedRow = 0;
  let showingResults = false;
  let pen = session.paletteMark === "" || Object.hasOwn(marks, session.paletteMark) ? session.paletteMark : "ok";
  let paletteBusy = false;
  let lastBulk = null;
  let markViews = [];
  let cropLabels = [];
  let nameViews = [];
  let nameStyle = "name";
  try {
    if (globalThis.localStorage?.getItem(gradingNamePreference) === "kana") nameStyle = "kana";
  } catch { /* The name setting is also available without browser storage. */ }
  let refreshQuestionTools = () => {};
  let currentCards = [];
  const screen = el("section", { class: "grade-screen", "aria-label": "設問別採点" });
  const tools = questions.length ? createGradingPalette(el, choosePen, fillRemaining, undoBulk) : null;
  const summary = el("p", { "aria-live": "polite" });
  const remaining = el("p", { class: "muted" });
  const editor = el("div", { class: "grade-layout" });
  const questionTools = sidebar && questions.length
    ? el("section", { class: "panel grade-layout", "aria-label": "キーボード操作" }) : null;
  const tabChecks = questions.map(() => el("span", { class: "grade-tab-check", "aria-hidden": "true", hidden: true }, "✓"));
  const tabButtons = questions.map((_, position) => {
    const tab = makeButton(el, String(position + 1), () => navigate(position, true), {
      id: "alpha-grade-tab-" + (position + 1), class: "grade-tab", role: "tab",
      "aria-label": "設問 " + (position + 1), "aria-controls": "alpha-grade-answers",
    });
    tab.append(tabChecks[position]);
    return tab;
  });
  const resultIndex = questions.length;
  const resultsTab = makeButton(el, "結果の確認", () => navigate(resultIndex, true), {
    id: "alpha-grade-tab-results", class: "grade-tab grade-results-tab", role: "tab",
    "aria-controls": "alpha-grade-results",
  });
  const allTabs = [...tabButtons, resultsTab];
  allTabs.forEach((tab, position) => tab.addEventListener("keydown", event => {
    if (paletteBusy || event.altKey || event.ctrlKey || event.metaKey) return;
    const destination = {
      ArrowLeft: (position + allTabs.length - 1) % allTabs.length,
      ArrowRight: (position + 1) % allTabs.length,
      Home: 0, End: resultIndex,
    }[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    navigate(destination, true);
  }));
  const tabs = el("div", { class: "grade-tabs", role: "tablist", "aria-label": "採点する設問と結果" }, ...allTabs);
  tabButtons.forEach((_, position) => updateTabCompletion(position));
  const fullPointsField = el("label", { class: "grade-full-points" });
  const initialPoints = el("label", { class: "grade-initial-points" });
  const rubricSettings = el("div", { class: "grade-rubric-settings" }, fullPointsField, initialPoints);
  const columnSelect = el("select", { "aria-label": "横方向の答案数" }, el("option", { value: "" }, "自動"),
    ...Array.from({ length: gradeColumnLimit }, (_, index) => el("option", { value: String(index + 1) }, String(index + 1))));
  columnSelect.value = String(gradingColumns(session.gradingColumns) ?? "");
  columnSelect.addEventListener("change", () => {
    const previous = gradingColumns(session.gradingColumns);
    if (paletteBusy) {
      columnSelect.value = String(previous ?? "");
      return;
    }
    const next = gradingColumns(Number(columnSelect.value));
    if (next === previous) return;
    if (next === null) delete session.gradingColumns;
    else session.gradingColumns = next;
    applyGridColumns();
    void store();
  });
  const columnsSetting = el("label", { class: "grade-column-setting" }, "横方向の答案数", columnSelect);
  const nameSelect = el("select", { "aria-label": "氏名の表示" },
    el("option", { value: "name" }, "漢字"),
    el("option", { value: "kana" }, "ひらがな"));
  nameSelect.value = nameStyle;
  nameSelect.addEventListener("change", () => {
    nameStyle = nameSelect.value;
    for (const refreshName of nameViews) refreshName();
    try { globalThis.localStorage?.setItem(gradingNamePreference, nameStyle); }
    catch { /* Keep the selection for this grading screen. */ }
  });
  const nameSetting = el("label", { class: "grade-name-setting" }, "氏名の表示", nameSelect);
  const reset = makeButton(el, "この問題の採点をリセット", resetQuestion, {
    class: "danger grade-question-reset", "data-alpha-reset-question": "",
  });
  const answerPanel = el("div", { id: "alpha-grade-answers", role: "tabpanel" });
  const keyboardTools = questionTools ?? el("div", { class: "grade-layout" });
  const settings = questions.length
    ? el("div", { class: "grade-question-settings" }, rubricSettings, columnsSetting, nameSetting, reset) : null;
  settings?.addEventListener("focusin", ({ target }) => {
    const doc = settings.ownerDocument;
    if (doc?.defaultView?.requestAnimationFrame) {
      doc.defaultView.requestAnimationFrame(() => {
        if (settings.isConnected && doc.activeElement === target) revealHorizontally(settings, target);
      });
    } else revealHorizontally(settings, target);
  });
  const questionToolbar = el("section", { class: "panel grade-question-toolbar" }, settings, tabs);
  const results = createGradeResults(el, session, cohorts[0].classId, {
    openQuestion: position => navigate(position, true),
    back: () => questions.length ? navigate(index, true) : ctx.go("grading"),
    download: ctx.download,
    getNameStyle: () => nameStyle,
  });
  const finish = makeButton(el, "全クラスの採点を完了", finishSession, { class: "primary" });
  const navigation = el("div", { class: "grade-actions" },
    makeButton(el, "採点一覧", () => ctx.go("grading")),
    ...cohorts.map((cohort, position) => makeButton(el, combined ? classNames[position] + "の答案の割り当て" : "答案の割り当て",
      () => ctx.go("assign", { sessionId, classId: cohort.classId }))),
    makeButton(el, "個票を確認", () => ctx.go("individual", { sessionId })));
  const completion = el("div", { class: "grade-actions" }, finish, remaining);
  const title = el("h1", {}, session.name + " · " + scopeName);
  const header = el("section", { class: "panel grade-layout grade-session-info" }, title, summary);
  const gradeNavigation = el("section", { class: "panel grade-layout", "aria-label": "採点の操作" }, navigation, completion);
  const paletteTools = tools ? el("section", { class: "panel", "aria-label": "採点パレットの補助操作" }, tools.extra) : null;
  const sidebarTitle = ctx.sidebarHeading?.querySelector("h2");
  if (sidebar) {
    sidebar.replaceChildren(gradeNavigation);
    if (questionTools) sidebar.append(questionTools);
    if (paletteTools) sidebar.append(paletteTools);
    sidebar.append(results.controls);
  }
  const sticky = el("div", { class: "grade-sticky" }, header, questionToolbar);
  editor.append(sticky);
  if (!sidebar) {
    editor.append(gradeNavigation, results.controls);
    if (paletteTools) editor.append(paletteTools);
  }
  if (questions.length) {
    editor.append(answerPanel);
    if (!questionTools) editor.append(keyboardTools);
  }
  editor.append(results.panel);
  screen.append(editor);
  if (tools) screen.append(tools.palette);
  root.replaceChildren(screen);
  if (tools) attachPaletteDrag(tools.palette, tools.handle);
  const browser = screen.ownerDocument?.defaultView;
  const pageHeader = screen.ownerDocument?.querySelector(".topbar");
  const measureSticky = () => {
    screen.style.setProperty("--grade-page-header", (pageHeader?.getBoundingClientRect().height ?? 0) + "px");
    screen.style.setProperty("--grade-sticky-height", sticky.getBoundingClientRect().height + "px");
  };
  measureSticky();
  if (browser?.ResizeObserver) {
    const headerResize = new browser.ResizeObserver(() => {
      if (!screen.isConnected) {
        headerResize.disconnect();
        return;
      }
      measureSticky();
      revealActiveTab(false);
    });
    if (pageHeader) headerResize.observe(pageHeader);
    headerResize.observe(sticky);
    headerResize.observe(tabs);
  }
  updateProgress();

  updateVisiblePanel();
  if (questions.length) drawQuestion();
  else navigate(resultIndex, false);

  async function store(options) {
    try {
      await ctx.save(session, options);
      return true;
    } catch (error) {
      ctx.message(`保存できませんでした。${error.message}`, true);
      return false;
    }
  }

  function choosePen(next) {
    if (paletteBusy || pen === next) return;
    pen = next;
    session.paletteMark = next;
    cropLabels.forEach(refresh => refresh());
    refreshPalette();
    void store();
  }

  function undoableEntries(question) {
    return lastBulk?.questionId === question.id
      ? lastBulk.entries.filter(({ row, after }) => row.grades?.[question.id] === after) : [];
  }

  function refreshPalette() {
    if (!tools) return;
    const question = questions[index];
    tools.refresh(pen, unmarkedPaletteRows(rows, question).length > 0, undoableEntries(question).length > 0, paletteBusy);
    const hasSavedResult = rows.some(row => hasGradingResult(row.grades?.[question.id]))
      || cohorts.some(cohort => cohort.unassignedGrades?.some(grades => hasGradingResult(grades?.[question.id])));
    reset.disabled = paletteBusy || !hasSavedResult;
  }

  function refreshBatch() {
    refreshQuestionTools();
    markViews.forEach(refresh => refresh());
    updateProgress();
    refreshPalette();
  }

  async function commitGradingChange(apply, restore) {
    paletteBusy = true;
    apply();
    refreshBatch();
    const saved = await store();
    if (!saved) restore();
    paletteBusy = false;
    refreshBatch();
    return saved;
  }

  function commitBatch(question, entries) {
    const finished = session.finished;
    return commitGradingChange(() => {
      for (const { row, after } of entries) writePaletteGrade(row, question.id, after);
      session.finished = false;
    }, () => {
      for (const { row, before } of entries) writePaletteGrade(row, question.id, before);
      session.finished = finished;
    });
  }

  async function resetQuestion(event) {
    if (paletteBusy) return;
    const question = questions[index];
    function entriesFor(rows) {
      return rows.filter(row => hasGradingResult(row.grades?.[question.id])).map(row => {
        const before = row.grades[question.id];
        return { row, before, after: before.notes?.length ? questionGradeValue(row, question, "", 0) : undefined };
      });
    }
    const assigned = entriesFor(rows);
    const unassigned = entriesFor(cohorts.flatMap(cohort => (cohort.unassignedGrades ?? []).map(grades => ({ grades }))));
    const entries = [...assigned, ...unassigned];
    if (!entries.length) return;

    const ordinal = `設問${index + 1}`;
    const label = question.label && question.label !== ordinal ? `${ordinal}（${question.label}）` : ordinal;
    const count = `${assigned.length}人${unassigned.length ? `・未割り当て${unassigned.length}件` : ""}`;
    const prompt = `「${scopeName}」の${label}の採点をリセットしますか？\n対象は${count}です。採点の印と得点を消去し、答案と注釈は残します。`;
    const doc = reset.ownerDocument;
    const keyboardReset = event.detail === 0 && doc?.activeElement === reset;
    if (!globalThis.confirm(prompt) || !await commitBatch(question, entries)) return;
    if (lastBulk?.questionId === question.id) lastBulk = null;
    refreshPalette();
    if (keyboardReset && reset.isConnected && (doc.activeElement === doc.body || doc.activeElement === reset)) {
      revealActiveTab(true);
    }
    ctx.message(`「${scopeName}」の${label}を未採点に戻しました。`);
  }

  async function fillRemaining(mark) {
    if (paletteBusy) return;
    const question = questions[index];
    const entries = unmarkedPaletteRows(rows, question).map(row => ({
      row, before: row.grades?.[question.id], after: questionGradeValue(row, question, mark),
    }));
    if (!entries.length || !await commitBatch(question, entries)) return;
    lastBulk = { questionId: question.id, entries };
    refreshPalette();
    ctx.message(entries.length + "人を一括採点しました。");
  }

  async function undoBulk() {
    if (paletteBusy) return;
    const question = questions[index];
    const entries = undoableEntries(question).map(({ row, before, after }) => {
      const notes = after.notes;
      const restored = notes !== before?.notes && (before || notes?.length) ? { points: 0, ...before, notes } : before;
      return { row, before: after, after: restored };
    });
    if (!entries.length || !await commitBatch(question, entries)) return;
    lastBulk = null;
    refreshPalette();
    ctx.message(entries.length + "人の一括採点を取り消しました。");
  }

  function updateTabCompletion(position) {
    const question = questions[position];
    if (!question) return;
    const students = rows.filter(row => !row.absent);
    const page = questionPage(question);
    const complete = students.length > 0 && students.every(row =>
      row.confirmed && row.pages?.[page] && hasMark(row.grades?.[question.id]));
    tabChecks[position].hidden = !complete;
    tabButtons[position].setAttribute("data-complete", String(complete));
    tabButtons[position].setAttribute("aria-label", "設問 " + (position + 1) + (complete ? "、採点済み" : "、採点未完了"));
  }

  function updateProgress() {
    updateTabCompletion(index);
    const current = gradingProgress({ template: session.template, cohorts });
    summary.textContent = `採点済み ${current.complete} / ${rows.length}人 ・ 採点途中 ${current.partial} ・ 未採点 ${current.ungraded} ・ 答案未確認・不足 ${current.missing} ・ 欠席 ${current.absent}`;
    const progress = cohorts.length === session.cohorts.length ? current : gradingProgress(session);
    const finished = session.finished && progress.ready;
    finish.disabled = paletteBusy || Boolean(finished) || !progress.ready;
    finish.textContent = finished ? "採点完了" : "全クラスの採点を完了";
    remaining.hidden = progress.ready || cohorts.length === session.cohorts.length;
    remaining.textContent = `全クラスの残り　採点途中・未採点 ${progress.partial + progress.ungraded}人、答案未確認・不足 ${progress.missing}人`;
  }

  async function finishSession() {
    if (paletteBusy || !gradingProgress(session).ready) return;
    session.finished = true;
    updateProgress();
    if (await store({ finishedNow: true })) ctx.message("すべてのクラスの採点を完了しました。");
    else {
      session.finished = false;
      updateProgress();
    }
  }

  function applyGridColumns() {
    const count = gradingColumns(session.gradingColumns);
    for (const cards of currentCards) {
      if (count === null) {
        delete cards.dataset.columns;
        cards.style.removeProperty("--grade-chosen-columns");
      } else {
        cards.dataset.columns = String(count);
        cards.style.setProperty("--grade-chosen-columns", String(count));
      }
    }
  }

  function refreshTabSelection() {
    const selected = showingResults ? resultIndex : index;
    for (const [position, tab] of allTabs.entries()) {
      tab.disabled = paletteBusy;
      tab.tabIndex = position === selected ? 0 : -1;
      tab.setAttribute("aria-selected", String(position === selected));
    }
  }

  function updateVisiblePanel() {
    answerPanel.hidden = showingResults;
    results.panel.hidden = results.controls.hidden = !showingResults;
    gradeNavigation.hidden = keyboardTools.hidden = showingResults;
    if (settings) settings.hidden = showingResults;
    if (paletteTools) paletteTools.hidden = showingResults;
    if (tools) tools.palette.hidden = showingResults;
    title.textContent = showingResults ? session.name : session.name + " · " + scopeName;
    summary.hidden = showingResults;
    if (sidebarTitle) {
      const label = showingResults ? "結果確認メニュー" : "採点の操作";
      sidebarTitle.textContent = label;
      ctx.sidebarHeading.parentElement?.setAttribute("aria-label", label);
    }
    refreshTabSelection();
  }

  function revealActiveTab(focus) {
    const activeTab = showingResults ? resultsTab : tabButtons[index];
    if (!activeTab) return;
    if (focus) activeTab.focus({ preventScroll: true });
    revealHorizontally(tabs, activeTab);
  }

  function navigate(nextIndex, focus) {
    if (paletteBusy) return;
    if (nextIndex === resultIndex) {
      if (!showingResults) {
        showingResults = true;
        updateVisiblePanel();
        results.refresh();
      }
      revealActiveTab(focus);
      return;
    }
    if (!questions[nextIndex]) return;
    if (showingResults) {
      showingResults = false;
      updateVisiblePanel();
    }
    if (nextIndex === index) {
      if (focus) revealActiveTab(true);
      return;
    }
    index = nextIndex;
    selectedQuestions[selectionKey] = questions[index].id;
    drawQuestion(focus);
    void store();
  }

  function drawQuestion(focus = false) {
    const question = questions[index];
    let max = scoreLimit(question.points);
    const defaultPoints = () => Math.min(max, scoreLimit(session.partial?.[question.id] ?? max / 2));
    const fullPoints = numberField(el, undefined, max, "この設問の満点", { inputmode: "decimal" });
    const initialPartial = numberField(el, max, defaultPoints(), "この設問の部分点初期値", { inputmode: "decimal" });

    function reportPartialLimit(attempt) {
      const explanation = attempt > max
        ? `この設問の満点は${max}点です。${attempt}点の部分点を付けるには、先に「〇配点」を変更してください。`
        : `△の部分点は0〜${max}点で入力してください。`;
      ctx.message(explanation, true);
    }

    bindPointCommit(initialPartial, async (refocus, explicit) => {
      if (paletteBusy) {
        initialPartial.value = defaultPoints();
        return;
      }
      const value = enteredPoints(initialPartial, max);
      if (value === null) {
        const attempt = initialPartial.valueAsNumber;
        initialPartial.value = defaultPoints();
        reportPartialLimit(attempt);
        return;
      }
      const previous = session.partial;
      if (value === defaultPoints() && (!explicit || previous?.[question.id] === value)) return;
      await commitGradingChange(() => { session.partial = { ...previous, [question.id]: value }; }, () => {
        if (previous === undefined) delete session.partial;
        else session.partial = previous;
      });
      if (refocus && initialPartial.isConnected) initialPartial.focus({ preventScroll: true });
    });

    bindPointCommit(fullPoints, async (refocus) => {
      if (paletteBusy) {
        fullPoints.value = max;
        return;
      }
      const value = enteredPoints(fullPoints, Infinity);
      if (value === null) {
        fullPoints.value = max;
        ctx.message("満点は0以上の数値で入力してください。", true);
        return;
      }
      if (value === max) return;
      const grades = session.cohorts.flatMap(({ rows, unassignedGrades }) =>
        [...rows.map(row => row.grades), ...(unassignedGrades ?? [])]
          .map(paperGrades => paperGrades?.[question.id]).filter(Boolean));
      const recorded = grades.reduce((highest, grade) =>
        grade.mark === "partial" ? Math.max(highest, scoreLimit(grade.points)) : highest, 0);
      const configured = scoreLimit(session.partial?.[question.id]);
      if (value < max && (value < recorded || value < configured)) {
        fullPoints.value = max;
        ctx.message(value < recorded
          ? `すでに${recorded}点の部分点が付いています。満点を下げる前に、該当する部分点を${value}点以下に変更してください。`
          : `△配点（初期値）は${configured}点です。満点を下げる前に、△配点を${value}点以下に変更してください。`, true);
        return;
      }
      const previousMax = max;
      const previousPoints = question.points;
      const correctGrades = grades.filter(grade => grade.mark === "ok").map(grade => [grade, grade.points]);
      await commitGradingChange(() => {
        max = value;
        question.points = value;
        for (const [grade] of correctGrades) grade.points = value;
      }, () => {
        max = previousMax;
        question.points = previousPoints;
        for (const [grade, points] of correctGrades) grade.points = points;
      });
      if (refocus && fullPoints.isConnected) fullPoints.focus({ preventScroll: true });
    });

    refreshQuestionTools = () => {
      refreshTabSelection();
      fullPoints.disabled = paletteBusy;
      fullPoints.value = max;
      initialPartial.disabled = paletteBusy;
      initialPartial.max = String(max);
      initialPartial.value = defaultPoints();
      columnSelect.disabled = paletteBusy;
    };
    refreshQuestionTools();
    fullPointsField.replaceChildren("〇配点", fullPoints, "点");
    initialPoints.replaceChildren("△配点", initialPartial, "点");

    markViews = [];
    cropLabels = [];
    nameViews = [];
    const pageIndex = questionPage(question);
    const focusableCards = [];
    const answerPapers = [];
    currentCards = cohorts.map((cohort, position) => {
      const className = classNames[position];
      const grid = el("section", { class: "grade-grid", "aria-label": combined ? className + "の設問の答案一覧" : "設問の答案一覧" });
      for (const row of cohort.rows) grid.append(drawCard(row, className));
      if (!cohort.rows.length) grid.append(el("p", { class: "notice" }, "このクラスには児童が登録されていません。"));
      grid.addEventListener("keydown", moveCardFocus);
      return grid;
    });
    applyGridColumns();
    answerPanel.setAttribute("aria-labelledby", "alpha-grade-tab-" + (index + 1));
    answerPanel.replaceChildren(...currentCards.map((grid, position) => {
      if (!combined) return grid;
      const headingId = "alpha-grade-class-heading-" + position;
      return el("section", { class: "grade-class-group", "data-alpha-grade-class": cohorts[position].classId,
        "aria-labelledby": headingId }, el("h2", { class: "grade-class-heading", id: headingId }, classNames[position]), grid);
    }));
    if (rows.length) {
      const shortcuts = el("p", { class: "muted" }, "選択した答案を 1 ○・2 ×・3 △・0 未採点で採点し、↑↓で児童を移動できます。");
      keyboardTools.replaceChildren(el("div", { class: "grade-actions" }, shortcuts,
        makeButton(el, "答案をキーボードで選択", () => focusAnswer(focusableCards[selectedRow]))));
    }
    refreshPalette();
    revealActiveTab(focus);

    function focusAnswer(card) {
      if (!card) return;
      card.focus({ preventScroll: true });
      card.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      if (card.getBoundingClientRect().top < sticky.getBoundingClientRect().bottom) {
        card.scrollIntoView?.({ block: "start", inline: "nearest" });
      }
    }

    function moveCardFocus(event) {
      if (event.target !== focusableCards[selectedRow]) return;
      const steps = { ArrowUp: -1, ArrowDown: 1 };
      if (!Object.hasOwn(steps, event.key)) return;
      const neighbor = focusableCards[selectedRow + steps[event.key]];
      if (!neighbor) return;
      event.preventDefault();
      focusAnswer(neighbor);
    }

    function drawCard(row, className) {
      const card = el("article", { class: "grade-card", tabindex: -1 });
      const nameLabel = el("strong", {});
      let accessibleName;
      function refreshName() {
        const name = rosterName(row, nameStyle);
        nameLabel.textContent = name;
        nameLabel.title = name;
        accessibleName = combined ? className + " " + name : name;
        if (combined) card.setAttribute("aria-label", accessibleName);
      }
      refreshName();
      const rowIndex = focusableCards.length;
      card.addEventListener("focusin", () => { selectedRow = rowIndex; });
      focusableCards.push(card);
      const status = el("span", { class: "grade-card-mark", "aria-live": "polite" });
      const cardTools = el("div", { class: "grade-card-tools" }, status);
      const student = el("div", { class: "grade-card-head" }, nameLabel, cardTools);
      const page = row.pages?.[pageIndex];
      const usable = !row.absent && row.confirmed && page;

      if (!usable) {
        nameViews.push(refreshName);
        card.dataset.state = row.absent ? "absent" : "unavailable";
        status.textContent = row.absent ? "欠席" : "採点待ち";
        const reason = row.absent ? "欠席" : row.confirmed ? "このページの答案がありません" : "答案の割り当てを確認してください";
        card.append(student, el("div", { class: "grade-crop" }, reason));
        return card;
      }

      function usePalette() {
        if (pen) applyMark(paletteStroke(row.grades?.[question.id], pen));
        else openPaper();
      }
      const crop = makeButton(el, "答案を読み込み中…", usePalette, { class: "grade-crop" });
      const comments = makeButton(el, "", openPaper, { class: "grade-card-comments", hidden: true });
      let baseCrop;
      let inkedCrop;
      let lines = [];
      card.addEventListener("click", event => {
        if (!event.target.closest?.("button, input, select, textarea, a")) usePalette();
      });
      cropLabels.push(labelCrop);
      const annotation = makeButton(el, el("span", { class: "grade-card-zoom-icon", "aria-hidden": "true" }), openPaper, {
        class: "grade-card-zoom", "aria-label": accessibleName + "の答案全体を開く", title: "答案全体・注釈",
      });
      cardTools.append(annotation);
      const symbol = el("span", { class: "grade-card-symbol" });
      const partialPoints = numberField(el, max, defaultPoints(), accessibleName + "の部分点", {
        class: "grade-points grade-card-points", inputmode: "decimal",
      });
      let pointsEditing = false;
      const pointButton = makeButton(el, "", () => {
        if (paletteBusy || row.grades?.[question.id]?.mark !== "partial") return;
        pointsEditing = true;
        showMark();
        partialPoints.focus({ preventScroll: true });
        partialPoints.select();
      }, { class: "grade-card-points" });
      status.append(symbol, pointButton, partialPoints);

      function finishPointEdit(accept, focus = false) {
        if (!pointsEditing) return;
        const value = enteredPoints(partialPoints, max);
        const attempt = partialPoints.valueAsNumber;
        pointsEditing = false;
        if (accept && value !== null && !paletteBusy) applyMark("partial", value);
        else {
          showMark();
          if (accept && value === null && !paletteBusy) reportPartialLimit(attempt);
        }
        if (focus && !pointButton.hidden) pointButton.focus({ preventScroll: true });
      }
      partialPoints.addEventListener("change", () => finishPointEdit(true));
      partialPoints.addEventListener("blur", () => finishPointEdit(true));
      partialPoints.addEventListener("keydown", event => {
        if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        event.stopPropagation?.();
        finishPointEdit(event.key === "Enter", true);
      });
      card.addEventListener("keydown", event => {
        if ((event.target !== card && event.target !== crop) || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.target === card && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          if (!event.repeat) usePalette();
          return;
        }
        const mark = { "1": "ok", "2": "ng", "3": "partial", "0": "" }[event.key];
        if (mark === undefined) return;
        event.preventDefault();
        applyMark(mark);
      });

      const paperRecord = {
        row,
        get name() { return accessibleName; },
        onChange() {
          showMark();
          refreshAnnotations();
          void store();
        },
      };
      answerPapers.push(paperRecord);
      card.append(student, crop, comments);
      markViews.push(showMark);
      nameViews.push(() => {
        refreshName();
        annotation.setAttribute("aria-label", accessibleName + "の答案全体を開く");
        partialPoints.setAttribute("aria-label", accessibleName + "の部分点");
        showMark();
      });
      showMark();
      refreshAnnotations();
      void media.crop(page, question, { maxEdge: 700 }).then(canvas => {
        if (!crop.isConnected) return;
        baseCrop = canvas;
        paintCrop();
      }).catch(() => {
        crop.textContent = "切り出しを表示できません";
      });
      return card;

      function paintCrop() {
        if (!baseCrop) return;
        if (!lines.length) {
          crop.replaceChildren(baseCrop);
          inkedCrop = undefined;
          return;
        }

        if (!inkedCrop) {
          inkedCrop = el("canvas", {});
          inkedCrop.width = baseCrop.width;
          inkedCrop.height = baseCrop.height;
          crop.replaceChildren(inkedCrop);
        }
        const drawing = inkedCrop.getContext("2d");
        const bounds = cropPageBounds(page, question, inkedCrop);
        drawing.drawImage(baseCrop, 0, 0);
        for (const line of lines) drawAnswerAnnotation(drawing, line, bounds);
      }

      function refreshAnnotations() {
        const notes = row.grades?.[question.id]?.notes ?? [];
        lines = notes.filter(note => note?.kind === "line");
        const text = notes.filter(note => note?.kind === "text")
          .map(note => String(note.text ?? "").trim()).filter(Boolean);
        comments.textContent = text.join(" ／ ");
        comments.title = text.join("\n\n");
        comments.hidden = !text.length;
        paintCrop();
      }

      function labelCrop() {
        let action = "の答案全体を開く";
        if (pen) {
          action = paletteStroke(row.grades?.[question.id], pen)
            ? "の答案を" + marks[pen].label + "にする" : "の答案を未採点に戻す";
        }
        crop.setAttribute("aria-label", accessibleName + action);
        crop.dataset.palettePen = pen;
      }

      function showMark() {
        labelCrop();
        const grade = row.grades?.[question.id];
        const mark = hasMark(grade) ? grade.mark : "";
        const noteCount = grade?.notes?.length ?? 0;
        const partial = mark === "partial";
        const points = partial ? awarded(grade, max) : null;
        card.dataset.mark = mark;
        symbol.textContent = marks[mark]?.symbol ?? "";
        if (!partial || paletteBusy) pointsEditing = false;
        status.hidden = !mark;
        pointButton.textContent = partial ? String(points) : "";
        pointButton.setAttribute("aria-label", `${accessibleName}の部分点 ${points ?? 0}点を変更`);
        pointButton.hidden = !partial || pointsEditing;
        pointButton.disabled = paletteBusy;
        partialPoints.hidden = !partial || !pointsEditing;
        partialPoints.max = String(max);
        if (!pointsEditing || !partialPoints.value) partialPoints.value = points ?? defaultPoints();
        annotation.title = noteCount ? `答案全体・注釈（${noteCount}件）` : "答案全体・注釈";
        annotation.dataset.hasNotes = String(noteCount > 0);
        annotation.disabled = paletteBusy;
        comments.disabled = paletteBusy;
      }

      function applyMark(mark, points = row.grades?.[question.id]?.mark === "partial" ? row.grades[question.id].points : defaultPoints()) {
        if (paletteBusy) return;
        setQuestionGrade(row, question, mark, points);
        session.finished = false;
        showMark();
        updateProgress();
        refreshPalette();
        void store();
      }

      function openPaper() {
        if (paletteBusy) return;
        openAnswerPaper(ctx, screen, session.template, question, answerPapers, paperRecord);
      }
    }


  }
}

export function pagePoint(clientX, clientY, bounds) {
  const fraction = (value, start, size) => Math.max(0, Math.min(1, (value - start) / size));
  return { x: fraction(clientX, bounds.left, bounds.width), y: fraction(clientY, bounds.top, bounds.height) };
}

const lineStyles = [["solid", "直線"], ["wave", "波線"], ["double", "二重線"], ["dashed", "破線"]];
const lineThicknesses = [["thin", "細い"], ["medium", "標準"], ["thick", "太い"]];
const annotationTextSizes = [["small", "小"], ["medium", "中"], ["large", "大"]];

function annotationChoice(el, label, choices, value, attrs, change) {
  const control = el("select", attrs, ...choices.map(([key, text]) => el("option", { value: key }, text)));
  const fallback = choices.find(([key]) => key === "medium")?.[0] ?? choices[0][0];
  const setValue = (value) => {
    control.value = choices.some(([key]) => key === value) ? value : fallback;
  };
  setValue(value);
  control.addEventListener("change", () => change(control.value));
  return { field: el("label", { class: "grade-annotation-field" }, el("span", {}, label), control), control, setValue };
}

function openAnswerPaper(ctx, screen, template, question, answerPapers, initialPaper) {
  const { el, media } = ctx;
  const questionIndex = questionPage(question);
  const questions = questionRegions(template);
  const pageCount = Math.max(template.pages?.length ?? 0, ...answerPapers.map(({ row }) => row.pages?.length ?? 0));
  let studentIndex = answerPapers.indexOf(initialPaper);
  let row = initialPaper.row;
  let pageIndex = questionIndex;
  let mode = "view";
  let editIndex = null;
  let drag = null;
  let source = null;
  let revision = 0;
  let nextPaperCenter = null;
  let draftPoint = null;
  let movingText = null;
  const textHandles = new Map();
  const stamps = loadAnnotationStamps();
  let savedPins;
  try { savedPins = JSON.parse(globalThis.localStorage?.getItem(annotationPinPreference) ?? "null"); }
  catch { /* The display choices also work without browser storage. */ }
  const pins = { stamp: savedPins?.stamp === true, line: savedPins?.line === true };
  let selectedStamp = 0;
  const lineFormat = { style: "wave", thickness: "thin" };
  let textSize = "medium";

  const canvas = el("canvas", { "aria-label": "調整済みの答案用紙" });
  const canvasCtx = canvas.getContext("2d");
  const moveLayer = el("div", { class: "grade-paper-text-moves", hidden: true });
  const sheet = el("div", { class: "grade-paper-sheet", hidden: true }, canvas, moveLayer);
  sheet.style.width = "100%";
  const status = el("p", { class: "muted", role: "status" });
  const paper = el("div", { class: "grade-paper", tabindex: 0, role: "region", "aria-label": "答案のプレビュー" }, sheet, status);
  const noteList = el("div", { class: "grade-notes" });
  const hint = el("p", { class: "muted", "aria-live": "polite" });
  const text = el("textarea", { class: "grade-text", maxlength: annotationStampMaxLength, rows: 2, required: true, placeholder: "注釈を入力",
    "aria-label": "答案に書き込む注釈", "data-alpha-annotation-text": "" });
  text.value = "";

  const modeButton = (value, label) => makeButton(el, label, () => setMode(value), { "data-alpha-annotation-mode": value });
  const lineButton = modeButton("line", "赤線");
  const textButton = modeButton("text", "文字");
  const stampButton = modeButton("stamp", "スタンプ");
  if (!stamps.length) stampButton.title = "設定の「🔍で使用するスタンプの登録」で追加できます。";
  const stampChoices = stamps.map((stamp, index) => makeButton(el, stamp, () => chooseStamp(index), {
    "data-alpha-annotation-stamp": String(index), "aria-pressed": String(index === selectedStamp),
  }));
  const stampOptions = el("div", { class: "grade-annotation-options grade-stamp-options", role: "group",
    "aria-label": "使うスタンプ", "data-alpha-annotation-stamps": "" }, ...stampChoices);
  const viewButton = modeButton("view", "閲覧");
  const lineStyle = annotationChoice(el, "線の種類", lineStyles, lineFormat.style,
    { "data-alpha-annotation-line-style": "" }, (value) => setLineFormat("style", value));
  const lineThickness = annotationChoice(el, "線の太さ", lineThicknesses, lineFormat.thickness,
    { "data-alpha-annotation-line-thickness": "" }, (value) => setLineFormat("thickness", value));
  const size = annotationChoice(el, "文字サイズ", annotationTextSizes, textSize,
    { "data-alpha-annotation-text-size": "" }, (value) => { textSize = value; });
  const lineOptions = el("div", { class: "grade-annotation-options", "data-alpha-line-options": "" },
    lineStyle.field, lineThickness.field);
  const options = el("div", { class: "grade-paper-options" }, stampOptions, lineOptions);
  const pinOptions = el("div", { class: "grade-tool-pins", role: "group", "aria-label": "注釈ツールの常時表示" },
    pinControl("stamp", "スタンプを常時表示", !stamps.length),
    pinControl("line", "赤線の設定を常時表示"));
  const textEditor = el("form", { class: "grade-paper-text-editor", hidden: true, "aria-label": "注釈の入力",
    "data-alpha-annotation-editor": "" }, text, el("div", { class: "grade-actions" }, size.field,
    el("button", { type: "submit", class: "primary", "data-alpha-annotation-save": "" }, "保存"),
    makeButton(el, "取り消し", cancelText, { "data-alpha-annotation-cancel": "" })));
  const workspace = el("div", { class: "grade-paper-workspace" }, paper, textEditor);
  textEditor.addEventListener("submit", saveText);

  paper.addEventListener("scroll", positionTextEditor, { passive: true });
  const notesPanel = el("aside", { class: "grade-paper-notes" }, el("h3", {}, "設問の注釈"), hint, noteList);

  const pages = Array.from({ length: pageCount }, (_, index) =>
    makeButton(el, `${index + 1}ページ`, () => openPage(index), { "data-alpha-answer-page": String(index) }));
  const zoomId = "alpha-answer-paper-zoom";
  const zoom = el("input", { id: zoomId, type: "range", min: 75, max: 300, step: 5,
    "aria-valuetext": "100%", "data-alpha-answer-zoom": "" });
  zoom.value = "100";
  const zoomOutput = el("output", { for: zoomId, "data-alpha-answer-zoom-value": "" }, "100%");
  zoom.addEventListener("input", () => {
    const point = source && (answerCenter() ?? readingCenter());
    const percent = zoom.value + "%";
    sheet.style.width = percent;
    zoom.setAttribute("aria-valuetext", percent);
    zoomOutput.textContent = percent;
    if (point) centerPaperOn(point);
    positionTextEditor();
  });
  const toolbar = el("div", { class: "grade-paper-toolbar" },
    el("div", { class: "grade-actions", role: "group", "aria-label": "答案のページ" }, ...pages),
    el("div", { class: "grade-actions grade-paper-modes", role: "group", "aria-label": "注釈の操作" }, stampButton, lineButton, textButton, viewButton),
    pinOptions,
    el("div", { class: "grade-paper-zoom" }, el("label", { for: zoomId }, "表示倍率"), zoom, zoomOutput));
  const name = el("h2", { "aria-live": "polite" }, initialPaper.name);
  const previousStudent = makeButton(el, "戻る", () => moveStudent(-1),
    { "data-alpha-answer-student": "previous", title: "前の児童の答案" });
  const nextStudent = makeButton(el, "次へ", () => moveStudent(1),
    { "data-alpha-answer-student": "next", title: "次の児童の答案" });
  const dialog = el("dialog", { class: "grade-dialog", "aria-label": "答案全体・注釈" },
    el("div", { class: "grade-paper-dialog" },
      el("header", { class: "grade-paper-header" },
        el("div", { class: "grade-paper-heading" },
          el("div", { class: "grade-paper-students" }, previousStudent, name, nextStudent),
          makeButton(el, "閉じる", () => dialog.close(), { class: "grade-paper-close" })),
        toolbar, options),
      el("div", { class: "grade-dialog-content" }, workspace, notesPanel)));
  const browser = dialog.ownerDocument?.defaultView;
  const visualViewport = browser?.visualViewport;
  const resize = browser?.ResizeObserver ? new browser.ResizeObserver(positionTextEditor) : null;
  resize?.observe(paper);
  resize?.observe(textEditor);
  visualViewport?.addEventListener("resize", positionTextEditor, { passive: true });
  visualViewport?.addEventListener("scroll", positionTextEditor, { passive: true });
  dialog.addEventListener("cancel", (event) => {
    if (textEditor.hidden) return;
    event.preventDefault();
    cancelText();
  });
  dialog.addEventListener("close", () => {
    resize?.disconnect();
    visualViewport?.removeEventListener("resize", positionTextEditor);
    visualViewport?.removeEventListener("scroll", positionTextEditor);
    dialog.remove();
  }, { once: true });
  screen.append(dialog);
  dialog.showModal();
  void openPage(pageIndex);

  function pinControl(tool, label, disabled = false) {
    const checkbox = el("input", { type: "checkbox", "data-alpha-pin-tools": tool, disabled });
    checkbox.checked = pins[tool];
    checkbox.addEventListener("change", () => {
      const center = source && readingCenter();
      pins[tool] = checkbox.checked;
      updateToolVisibility();
      if (center) centerPaperOn(center);
      positionTextEditor();
      try { globalThis.localStorage?.setItem(annotationPinPreference, JSON.stringify(pins)); }
      catch { /* Keep the changes for this answer window. */ }
    });
    return el("label", {}, checkbox, label);
  }

  function updateToolVisibility() {
    stampOptions.hidden = !stamps.length || (!pins.stamp && mode !== "stamp");
    lineOptions.hidden = !pins.line && mode !== "line";
    options.hidden = stampOptions.hidden && lineOptions.hidden;
  }

  function chooseStamp(index) {
    if (pageIndex !== questionIndex) return;
    if (index !== selectedStamp) {
      stampChoices[selectedStamp].setAttribute("aria-pressed", "false");
      selectedStamp = index;
      stampChoices[selectedStamp].setAttribute("aria-pressed", "true");
    }
    if (mode !== "stamp") setMode("stamp");
  }

  function updateStudentNavigation() {
    const editingDraft = !textEditor.hidden;
    previousStudent.disabled = editingDraft || studentIndex === 0;
    nextStudent.disabled = editingDraft || studentIndex >= answerPapers.length - 1;
  }

  function moveStudent(offset) {
    const next = answerPapers[studentIndex + offset];
    if (!textEditor.hidden || !next) return;
    const continuedMode = editIndex === null && (mode === "line" || mode === "stamp") ? mode : "view";
    const center = (source && readingCenter()) || nextPaperCenter;
    studentIndex += offset;
    row = next.row;
    name.textContent = next.name;
    closeText();
    void openPage(pageIndex, continuedMode, center);
  }

  function paperViewport() {
    const bounds = paper.getBoundingClientRect();
    return {
      left: bounds.left + (paper.clientLeft ?? 0), top: bounds.top + (paper.clientTop ?? 0),
      width: paper.clientWidth ?? bounds.width, height: paper.clientHeight ?? bounds.height,
    };
  }

  function answerCenter() {
    const { x, y, w, h } = question;
    if (pageIndex !== questionIndex || ![x, y, w, h].every(Number.isFinite)) return null;
    return { x: x + w / 2, y: y + h / 2 };
  }

  function readingCenter() {
    const viewport = paperViewport();
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    return pagePoint(viewport.left + viewport.width / 2, viewport.top + viewport.height / 2, bounds);
  }

  function centerPaperOn(point) {
    const viewport = paperViewport();
    const bounds = canvas.getBoundingClientRect();
    if (viewport.width <= 0 || viewport.height <= 0) return;
    paper.scrollLeft += bounds.left + point.x * bounds.width - viewport.left - viewport.width / 2;
    paper.scrollTop += bounds.top + point.y * bounds.height - viewport.top - viewport.height / 2;
  }

  function positionTextEditor() {
    if (textEditor.hidden || !draftPoint) return;
    const viewport = paperViewport();
    if (visualViewport) {
      const left = Math.max(visualViewport.offsetLeft, viewport.left);
      const top = Math.max(visualViewport.offsetTop, viewport.top);
      viewport.width = Math.min(visualViewport.offsetLeft + visualViewport.width, viewport.left + viewport.width) - left;
      viewport.height = Math.min(visualViewport.offsetTop + visualViewport.height, viewport.top + viewport.height) - top;
      viewport.left = left;
      viewport.top = top;
      if (viewport.width > 12 && viewport.height > 12) {
        textEditor.style.maxWidth = viewport.width - 12 + "px";
        textEditor.style.maxHeight = viewport.height - 12 + "px";
      }
    }
    if (viewport.width <= 0 || viewport.height <= 0) return;
    const bounds = canvas.getBoundingClientRect();
    const origin = workspace.getBoundingClientRect();
    const editor = textEditor.getBoundingClientRect();
    const place = (target, first, available, length) => {
      const start = first + 6;
      const last = Math.max(start, first + available - length - 6);
      return Math.max(start, Math.min(last, target));
    };
    textEditor.style.left = place(bounds.left + draftPoint.x * bounds.width, viewport.left, viewport.width, editor.width) - origin.left + "px";
    textEditor.style.top = place(bounds.top + draftPoint.y * bounds.height, viewport.top, viewport.height, editor.height) - origin.top + "px";
  }

  function syncTextEditor(focus = false) {
    textEditor.hidden = mode !== "text" || editIndex !== null || !draftPoint;
    updateStudentNavigation();
    if (!textEditor.hidden) {
      positionTextEditor();
      if (focus) text.focus({ preventScroll: true });
    }
  }

  function closeText() {
    draftPoint = null;
    text.value = "";
  }

  function cancelText() {
    closeText();
    setMode("view");
    viewButton.focus({ preventScroll: true });
  }

  function saveText(event) {
    event.preventDefault();
    if (textEditor.hidden || !draftPoint) return;
    const value = text.value.trim();
    if (!value) {
      text.focus({ preventScroll: true });
      ctx.message("注釈の文字を入力してください。", true);
      return;
    }
    const point = draftPoint;
    closeText();
    addNote({ kind: "text", ...point, text: value, size: textSize });
  }

  async function openPage(index, nextMode = "view", center = null) {
    pageIndex = index;
    nextPaperCenter = center;
    source = null;
    const request = ++revision;
    pages.forEach((button, position) => button.setAttribute("aria-pressed", String(position === index)));
    lineButton.disabled = index !== questionIndex;
    textButton.disabled = index !== questionIndex;
    stampButton.disabled = index !== questionIndex || !stamps.length;
    lineStyle.control.disabled = index !== questionIndex;
    lineThickness.control.disabled = index !== questionIndex;
    stampChoices.forEach(button => { button.disabled = index !== questionIndex; });
    noteList.hidden = index !== questionIndex;
    setMode(nextMode);
    paper.scrollLeft = 0;
    paper.scrollTop = 0;
    sheet.hidden = true;
    status.hidden = false;
    const page = row.pages?.[index];
    if (!page) {
      status.textContent = "このページの答案がありません。";
      return;
    }
    status.textContent = "答案を読み込み中…";
    try {
      const image = await media.canvas(page, { maxEdge: 1800 });
      if (!dialog.open || request !== revision) return;
      source = image;
      canvas.width = source.width;
      canvas.height = source.height;
      status.hidden = true;
      sheet.hidden = false;
      paint();
      const point = center ?? answerCenter();
      if (point) centerPaperOn(point);
    } catch {
      if (dialog.open && request === revision) status.textContent = "答案を表示できません。";
    }
  }

  function setMode(nextMode, indexToEdit = null) {
    if (nextMode !== "view" && pageIndex !== questionIndex) return;
    mode = nextMode;
    editIndex = indexToEdit;
    drag = null;
    movingText = null;
    moveLayer.hidden = mode !== "view" || pageIndex !== questionIndex;
    const editNote = editingNote();
    lineButton.setAttribute("aria-pressed", String(mode === "line"));
    textButton.setAttribute("aria-pressed", String(mode === "text"));
    stampButton.setAttribute("aria-pressed", String(mode === "stamp"));
    viewButton.setAttribute("aria-pressed", String(mode === "view"));
    canvas.style.touchAction = mode === "line" ? "none" : "auto";
    canvas.style.cursor = mode === "view" ? "auto" : "crosshair";
    updateToolVisibility();
    const activeLine = mode === "line" ? editNote : undefined;
    lineStyle.setValue(activeLine ? activeLine.style : lineFormat.style);
    lineThickness.setValue(activeLine ? activeLine.thickness : lineFormat.thickness);
    if (pageIndex !== questionIndex) hint.textContent = "この設問のページに戻ると、注釈を付けられます。";
    else if (editNote) hint.textContent = "答案上の移動先を選びます。";
    else if (mode === "line") hint.textContent = "答案の上をドラッグして赤線を引きます。";
    else if (mode === "text") hint.textContent = "答案の書き込む場所を選び、注釈を入力します。";
    else if (mode === "stamp") hint.textContent = "スタンプのボタンを選び、答案上を押します。";
    else hint.textContent = "書いた文字やスタンプは、答案上でつかんで移動できます。";
    syncTextEditor(true);
    drawNotes();
    paint();
  }

  function currentNotes() {
    return row.grades?.[question.id]?.notes ?? [];
  }

  function editingNote() {
    return editIndex === null ? undefined : currentNotes()[editIndex];
  }

  function updateNotes(notes, refreshList = true) {
    row.grades ??= {};
    row.grades[question.id] ??= { points: 0 };
    row.grades[question.id].notes = notes;
    answerPapers[studentIndex].onChange();
    if (refreshList) drawNotes();
    paint();
  }

  function updateNote(index, fields) {
    const notes = currentNotes().slice();
    if (!notes[index] || pageIndex !== questionIndex) return;
    notes[index] = { ...notes[index], ...fields };
    updateNotes(notes, false);
  }

  function setLineFormat(key, value) {
    if (pageIndex !== questionIndex) return;
    if (mode === "line" && editIndex !== null) {
      updateNote(editIndex, { [key]: value });
      return;
    }
    lineFormat[key] = value;
    if (mode !== "line") setMode("line");
  }

  function drawNotes() {
    if (pageIndex !== questionIndex) {
      noteList.replaceChildren();
      return;
    }
    const cards = currentNotes().map((note, index) => {
      const noteName = `注釈 ${index + 1}`;
      const heading = el("strong", {}, note.kind === "line" ? "赤線" : note.stamp ? "スタンプ" : "文字");
      const card = el("div", { class: "grade-note", "data-alpha-annotation-index": String(index) }, heading);
      if (note.kind === "text") {
        const input = el("textarea", { class: "grade-note-text", rows: 2, maxlength: annotationStampMaxLength, "aria-label": noteName + "の文字" });
        input.value = note.text;
        input.addEventListener("change", () => {
          const saved = currentNotes()[index]?.text;
          const newText = input.value.trim();
          input.value = newText || saved || "";
          if (!newText) ctx.message("注釈の文字を入力してください。", true);
          else if (newText !== saved) updateNote(index, { text: newText });
        });
        const resize = annotationChoice(el, "文字サイズ", annotationTextSizes, note.size,
          { "aria-label": noteName + "の文字サイズ", "data-alpha-annotation-note-size": "" }, (value) => updateNote(index, { size: value }));
        card.append(input, resize.field);
      }
      card.append(el("div", { class: "grade-actions" },
        makeButton(el, "位置を変更", () => setMode(note.kind, index),
          { "aria-pressed": String(editIndex === index) }),
        makeButton(el, "削除", () => {
          const notes = currentNotes().slice();
          notes.splice(index, 1);
          updateNotes(notes, false);
          setMode("view");
        })));
      return card;
    });
    noteList.replaceChildren(...cards);
  }

  function paint() {
    if (!source) return;
    const { width, height } = canvas;
    const bounds = { x: 0, y: 0, width, height };
    canvasCtx.clearRect(0, 0, width, height);
    canvasCtx.drawImage(source, 0, 0);
    if (pageIndex === questionIndex) {
      canvasCtx.save();
      canvasCtx.strokeStyle = "#3565d2";
      canvasCtx.lineWidth = Math.max(1, width * 0.002);
      canvasCtx.setLineDash([width * 0.012, width * 0.006]);
      canvasCtx.strokeRect(question.x * width, question.y * height, question.w * width, question.h * height);
      canvasCtx.restore();
    }
    const movable = new Set();
    for (const item of questions) {
      if (questionPage(item) !== pageIndex) continue;
      const currentQuestion = item.id === question.id;
      for (const [index, note] of (row.grades?.[item.id]?.notes ?? []).entries()) {
        if (currentQuestion && drag?.note.kind === "line" && editIndex === index) continue;
        const rendered = currentQuestion && movingText?.index === index
          ? { ...note, ...movingText.position } : note;
        const box = drawAnswerAnnotation(canvasCtx, rendered, bounds);
        if (currentQuestion && box && !moveLayer.hidden) {
          movable.add(index);
          positionTextHandle(index, rendered.text, box, bounds);
        }
      }
    }
    for (const [index, handle] of textHandles) {
      if (movable.has(index)) continue;
      handle.remove();
      textHandles.delete(index);
    }
    if (drag?.note.kind === "line") drawAnswerAnnotation(canvasCtx, lineAt(drag), bounds);
  }

  function movedPoint(note, dx, dy) {
    const withinPaper = value => Math.min(.99, Math.max(.01, value));
    return { x: withinPaper(note.x + dx), y: withinPaper(note.y + dy) };
  }

  function positionTextHandle(index, label, box, page) {
    let handle = textHandles.get(index);
    if (!handle) {
      handle = el("button", { type: "button", class: "grade-paper-text-move",
        "data-alpha-move-text": String(index), title: "ドラッグして移動" });
      textHandles.set(index, handle);
      moveLayer.append(handle);
      bindTextMove(handle, index);
    }
    handle.setAttribute("aria-label", label + "の位置を変更");
    handle.style.left = 100 * box.x / page.width + "%";
    handle.style.top = 100 * box.y / page.height + "%";
    handle.style.width = 100 * box.width / page.width + "%";
    handle.style.height = 100 * box.height / page.height + "%";
  }

  function bindTextMove(handle, index) {
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.isPrimary === false || movingText) return;
      const note = currentNotes()[index];
      if (!note) return;
      event.preventDefault();
      movingText = { id: event.pointerId, index, note, start: eventPoint(event), position: { x: note.x, y: note.y } };
      handle.setPointerCapture(event.pointerId);
    });
    const destination = (event, move) => {
      const point = eventPoint(event);
      return movedPoint(move.note, point.x - move.start.x, point.y - move.start.y);
    };
    handle.addEventListener("pointermove", event => {
      if (movingText?.id !== event.pointerId) return;
      movingText.position = destination(event, movingText);
      paint();
    });
    handle.addEventListener("pointerup", event => {
      if (movingText?.id !== event.pointerId) return;
      const move = movingText;
      const point = eventPoint(event);
      movingText = null;
      if (point.x !== move.start.x || point.y !== move.start.y) updateNote(index, destination(event, move));
      else paint();
    });
    for (const eventName of ["pointercancel", "lostpointercapture"]) {
      handle.addEventListener(eventName, event => {
        if (movingText?.id !== event.pointerId) return;
        movingText = null;
        paint();
      });
    }
    handle.addEventListener("click", event => {
      if (event.detail === 0) setMode("text", index);
    });
    handle.addEventListener("keydown", event => {
      const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const step = steps[event.key];
      if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const size = event.shiftKey ? .02 : .005;
      updateNote(index, movedPoint(currentNotes()[index], step[0] * size, step[1] * size));
    });
  }

  function lineAt({ note, start, end }) {
    return { ...note, ...start, x2: end.x, y2: end.y };
  }

  function addNote(note) {
    const notes = currentNotes().slice();
    if (editIndex === null) notes.push(note);
    else notes[editIndex] = note;
    const returnToView = editIndex !== null || (note.kind === "text" && mode !== "stamp");
    updateNotes(notes, !returnToView);
    if (returnToView) {
      setMode("view");
      viewButton.focus({ preventScroll: true });
    }
  }

  const eventPoint = event => pagePoint(event.clientX, event.clientY, canvas.getBoundingClientRect());
  canvas.addEventListener("pointerdown", event => {
    if (!source || pageIndex !== questionIndex || event.button !== 0 || mode === "view") return;
    if (event.pointerType === "touch" && event.isPrimary === false) {
      if (drag?.pointerType === "touch") cancelDrag();
      return;
    }
    if (drag) return;
    const note = editingNote() ?? (mode === "line" ? { kind: "line", ...lineFormat } : { kind: "text" });
    event.preventDefault();
    const point = eventPoint(event);
    drag = { id: event.pointerId, pointerType: event.pointerType, note, start: point, end: point };
    canvas.setPointerCapture(event.pointerId);
    paint();
  });
  canvas.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId || drag.note.kind !== "line") return;
    drag.end = eventPoint(event);
    paint();
  });
  canvas.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    const { start, note } = drag;
    const end = eventPoint(event);
    const bounds = canvas.getBoundingClientRect();
    const distance = Math.hypot((end.x - start.x) * bounds.width, (end.y - start.y) * bounds.height);
    drag = null;
    if (note.kind === "line" && distance >= 3) addNote(lineAt({ note, start, end }));
    else if (note.kind === "text" && distance <= 10) {
      if (mode === "stamp" && stamps[selectedStamp]) {
        addNote({ kind: "text", ...end, text: stamps[selectedStamp], size: textSize, stamp: true });
      } else if (editIndex === null) {
        draftPoint = end;
        syncTextEditor(true);
      } else addNote({ ...note, ...end });
    } else paint();
  });
  function cancelDrag() {
    drag = null;
    paint();
  }
  for (const name of ["pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(name, event => { if (drag?.id === event.pointerId) cancelDrag(); });
  }
}
