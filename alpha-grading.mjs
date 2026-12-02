const marks = {
  ok: { symbol: "○", label: "正解", asset: "grade-circle-hand.svg" },
  ng: { symbol: "×", label: "不正解", asset: "grade-cross-hand.svg" },
  partial: { symbol: "△", label: "部分点", asset: "grade-triangle-hand.svg" },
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

export function setQuestionGrade(row, question, mark, points) {
  row.grades ??= {};
  const notes = row.grades[question.id]?.notes ?? [];
  const grade = { points: awarded({ mark, points }, scoreLimit(question.points)), notes };
  if (Object.hasOwn(marks, mark)) grade.mark = mark;
  row.grades[question.id] = grade;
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

function numberField(el, max, value, label) {
  const input = el("input", { type: "number", min: 0, max, step: "any", class: "grade-points", "aria-label": label });
  input.value = value;
  return input;
}

function enteredPoints(input, max) {
  const value = input.valueAsNumber;
  return Number.isFinite(value) && value >= 0 && value <= max ? value : null;
}

function rosterName(row) {
  return `${row.no}番 ${row.name}`;
}

export function renderGrade(ctx, sessionId, classId) {
  const { root, state, el, media, sidebar } = ctx;
  const session = state.sessions.find(item => item.id === sessionId);
  const cohort = session?.cohorts.find(item => item.classId === classId);
  if (!session || !cohort) {
    root.replaceChildren(el("section", { class: "panel stack" },
      el("p", {}, "採点するクラスが見つかりません。"),
      makeButton(el, "採点一覧へ", () => ctx.go("grading"))));
    return;
  }

  const questions = questionRegions(session.template);
  const selectedQuestions = session.currentQuestions ??= {};
  let index = Math.max(0, questions.findIndex(question => question.id === selectedQuestions[classId]));
  let selectedRow = 0;
  const screen = el("section", { class: "grade-screen", "aria-label": "設問別採点" });
  const summary = el("p", { "aria-live": "polite" });
  const remaining = el("p", { class: "muted" });
  const editor = el("div", { class: "grade-layout" });
  const questionTools = sidebar && questions.length
    ? el("section", { class: "panel grade-layout", "aria-label": "設問の操作" }) : null;
  const finish = makeButton(el, "全クラスの採点を完了", finishSession, { class: "primary" });
  const navigation = el("div", { class: "grade-actions" },
    makeButton(el, "採点一覧", () => ctx.go("grading")),
    makeButton(el, "答案の割り当て", () => ctx.go("assign", { sessionId, classId })),
    makeButton(el, "個票を確認", () => ctx.go("individual", { sessionId })));
  const completion = el("div", { class: "grade-actions" }, finish, remaining);
  const header = el("section", { class: "panel grade-layout" },
    sidebar ? null : navigation,
    el("h1", {}, `${session.name} · ${cohort.name}`),
    summary,
    sidebar ? null : completion);
  if (sidebar) {
    sidebar.replaceChildren(el("section", { class: "panel grade-layout", "aria-label": "採点の操作" }, navigation, completion));
    if (questionTools) sidebar.append(questionTools);
  }
  screen.append(header, editor);
  root.replaceChildren(screen);
  updateProgress();

  if (questions.length) drawQuestion();
  else editor.append(el("p", { class: "notice" }, "このテストには採点対象の設問がありません。"));

  async function store() {
    try {
      await ctx.save();
      return true;
    } catch (error) {
      ctx.message(`保存できませんでした。${error.message}`, true);
      return false;
    }
  }

  function updateProgress() {
    const current = gradingProgress({ template: session.template, cohorts: [cohort] });
    summary.textContent = `採点済み ${current.complete} / ${cohort.rows.length}人 ・ 採点途中 ${current.partial} ・ 未採点 ${current.ungraded} ・ 答案未確認・不足 ${current.missing} ・ 欠席 ${current.absent}`;
    const progress = session.cohorts.length === 1 ? current : gradingProgress(session);
    const finished = session.finished && progress.ready;
    finish.disabled = Boolean(finished) || !progress.ready;
    finish.textContent = finished ? "採点完了" : "全クラスの採点を完了";
    remaining.hidden = progress.ready || session.cohorts.length === 1;
    remaining.textContent = `全クラスの残り　採点途中・未採点 ${progress.partial + progress.ungraded}人、答案未確認・不足 ${progress.missing}人`;
  }

  async function finishSession() {
    if (!gradingProgress(session).ready) return;
    session.finished = true;
    updateProgress();
    if (await store()) ctx.message("すべてのクラスの採点を完了しました。");
    else {
      session.finished = false;
      updateProgress();
    }
  }

  function navigate(nextIndex, focus) {
    if (!questions[nextIndex] || nextIndex === index) return;
    index = nextIndex;
    selectedQuestions[classId] = questions[index].id;
    drawQuestion(focus);
    void store();
  }

  function drawQuestion(focus) {
    const question = questions[index];
    const max = scoreLimit(question.points);
    const label = question.label || `設問 ${index + 1}`;
    const defaultPoints = () => Math.min(max, scoreLimit(session.partial?.[question.id] ?? max / 2));
    const initialPartial = numberField(el, max, defaultPoints(), "この設問の部分点初期値");
    initialPartial.addEventListener("change", () => {
      const value = enteredPoints(initialPartial, max);
      if (value === null) {
        initialPartial.value = defaultPoints();
        ctx.message(`部分点は0〜${max}点で入力してください。`, true);
        return;
      }
      session.partial ??= {};
      session.partial[question.id] = value;
      void store();
    });

    const picker = el("select", { "aria-label": "採点する設問" },
      ...questions.map((item, position) => el("option", { value: String(position) }, item.label || `設問 ${position + 1}`)));
    picker.value = String(index);
    picker.addEventListener("change", () => navigate(Number(picker.value), "picker"));
    const previous = makeButton(el, "前の設問", () => navigate(index - 1, "previous"));
    const next = makeButton(el, "次の設問", () => navigate(index + 1, "next"));
    previous.disabled = index === 0;
    next.disabled = index === questions.length - 1;

    const questionNavigation = el("div", { class: "grade-actions" }, previous, picker, next);
    const partialSettings = el("div", { class: "grade-actions" }, el("label", {}, "部分点の初期値　", initialPartial, " 点"),
      el("span", { class: "muted" }, "△を付けるときの初期値です。"));
    const questionPanel = el("section", { class: "panel grade-layout" },
      el("div", { class: "grade-question" },
        el("div", { class: "grade-facts" }, el("h2", {}, label),
          el("span", { class: "badge" }, `${index + 1} / ${questions.length}`),
          el("strong", {}, `${max}点`), question.criterion || "観点未設定"),
        questionTools ? null : questionNavigation),
      el("div", { class: "grade-model" }, el("strong", {}, "模範解答　"), question.answer || "未設定"),
      questionTools ? null : partialSettings);
    if (questionTools) questionTools.replaceChildren(questionNavigation, partialSettings);
    const cards = el("section", { class: "grade-grid", "aria-label": "設問の答案一覧" });
    editor.replaceChildren(questionPanel, cards);
    const focusTarget = { previous, picker, next }[focus];
    if (focusTarget) (focusTarget.disabled ? picker : focusTarget).focus();

    const pageIndex = questionPage(question);
    const focusableCards = [];
    for (const [rowIndex, row] of cohort.rows.entries()) {
      const card = el("article", { class: "grade-card", tabindex: -1 });
      card.addEventListener("focusin", () => { selectedRow = rowIndex; });
      focusableCards.push(card);
      const status = el("span", { class: "grade-mark", "aria-live": "polite" });
      const student = el("div", { class: "grade-student" }, el("strong", {}, rosterName(row)), status);
      const page = row.pages?.[pageIndex];
      const usable = !row.absent && row.confirmed && page;

      if (!usable) {
        status.textContent = row.absent ? "欠席" : "採点待ち";
        const reason = row.absent ? "欠席" : row.confirmed ? "このページの答案がありません" : "答案の割り当てを確認してください";
        card.append(student, el("div", { class: "grade-crop" }, reason));
        cards.append(card);
        continue;
      }

      const crop = makeButton(el, "答案を読み込み中…", openPaper, { class: "grade-crop", "aria-label": `${rosterName(row)}の答案全体を開く` });
      const annotation = makeButton(el, "全体・注釈", openPaper);
      const partialPoints = numberField(el, max, defaultPoints(), `${rosterName(row)}の部分点`);
      const pointsField = el("label", {}, partialPoints, " 点");
      const gradeButtons = new Map(Object.entries(marks).map(([mark, info]) => {
        const image = el("img", { src: new URL("./assets/" + info.asset, import.meta.url).href, alt: "", width: 23, height: 23 });
        const button = makeButton(el, image, () => applyMark(mark), { "aria-label": info.label, title: info.label });
        image.addEventListener("error", () => button.replaceChildren(info.symbol), { once: true });
        return [mark, button];
      }));
      const clear = makeButton(el, "未採点に戻す", () => applyMark(""));
      partialPoints.addEventListener("change", () => {
        const value = enteredPoints(partialPoints, max);
        if (value === null) {
          partialPoints.value = row.grades?.[question.id]?.points ?? defaultPoints();
          ctx.message(`部分点は0〜${max}点で入力してください。`, true);
          return;
        }
        applyMark("partial", value);
      });

      card.addEventListener("keydown", event => {
        if (event.target !== card || event.altKey || event.ctrlKey || event.metaKey) return;
        const mark = { "1": "ok", "2": "ng", "3": "partial", "0": "" }[event.key];
        if (mark === undefined) return;
        event.preventDefault();
        applyMark(mark);
      });

      const controls = el("div", { class: "grade-controls" }, ...gradeButtons.values(), pointsField, clear);
      card.append(student, crop, controls, el("div", { class: "grade-actions" }, annotation));
      cards.append(card);
      showMark();
      void media.crop(page, question, { maxEdge: 700 }).then(canvas => {
        if (crop.isConnected) crop.replaceChildren(canvas);
      }).catch(() => {
        crop.textContent = "切り出しを表示できません";
      });

      function showMark() {
        const grade = row.grades?.[question.id];
        const mark = hasMark(grade) ? grade.mark : "";
        const noteCount = grade?.notes?.length ?? 0;
        card.dataset.mark = mark;
        status.textContent = mark ? `${marks[mark].symbol} ${awarded(grade, max)} / ${max}点` : "未採点";
        pointsField.hidden = mark !== "partial";
        partialPoints.value = mark === "partial" ? awarded(grade, max) : defaultPoints();
        clear.disabled = !mark;
        annotation.textContent = noteCount ? `全体・注釈 ${noteCount}件` : "全体・注釈";
        for (const [value, button] of gradeButtons) button.setAttribute("aria-pressed", String(mark === value));
      }

      function applyMark(mark, points = row.grades?.[question.id]?.mark === "partial" ? row.grades[question.id].points : defaultPoints()) {
        setQuestionGrade(row, question, mark, points);
        session.finished = false;
        showMark();
        updateProgress();
        void store();
      }

      function openPaper() {
        openAnswerPaper(ctx, screen, session.template, row, question, () => {
          showMark();
          void store();
        });
      }
    }

    if (!cohort.rows.length) cards.append(el("p", { class: "notice" }, "このクラスには児童が登録されていません。"));
    else {
      const shortcuts = el("p", { class: "muted" }, "選択した答案を 1 ○・2 ×・3 △・0 未採点で採点し、↑↓で児童を移動できます。");
      const keyboardTools = questionTools || editor;
      keyboardTools.append(el("div", { class: "grade-actions" }, shortcuts,
        makeButton(el, "答案をキーボードで選択", () => focusableCards[selectedRow]?.focus())));
    }
    cards.addEventListener("keydown", event => {
      if (event.target !== focusableCards[selectedRow]) return;
      const steps = { ArrowUp: -1, ArrowDown: 1 };
      if (!Object.hasOwn(steps, event.key)) return;
      const neighbor = focusableCards[selectedRow + steps[event.key]];
      if (!neighbor) return;
      event.preventDefault();
      neighbor.focus();
    });
  }
}

export function pagePoint(clientX, clientY, bounds) {
  const fraction = (value, start, size) => Math.max(0, Math.min(1, (value - start) / size));
  return { x: fraction(clientX, bounds.left, bounds.width), y: fraction(clientY, bounds.top, bounds.height) };
}

function openAnswerPaper(ctx, screen, template, row, question, onChange) {
  const { el, media } = ctx;
  const questionIndex = questionPage(question);
  const questions = questionRegions(template);
  const pageCount = Math.max(template.pages?.length ?? 0, row.pages?.length ?? 0);
  let pageIndex = questionIndex;
  let mode = "view";
  let editIndex = null;
  let drag = null;
  let source = null;
  let revision = 0;

  const paper = el("div", { class: "grade-paper" });
  const canvas = el("canvas", { "aria-label": "調整済みの答案用紙" });
  const canvasCtx = canvas.getContext("2d");
  const noteList = el("div", { class: "grade-notes" });
  const hint = el("p", { class: "muted", "aria-live": "polite" });
  const text = el("input", { type: "text", class: "grade-text", maxlength: 120,
    placeholder: "注釈を入力", "aria-label": "答案に書き込む注釈" });

  const lineButton = makeButton(el, "赤線", () => setMode("line"));
  const textButton = makeButton(el, "文字", () => setMode("text"));
  const viewButton = makeButton(el, "閲覧", () => setMode("view"));
  const controls = el("aside", { class: "grade-layout" },
    el("h3", {}, "設問の注釈"),
    el("div", { class: "grade-actions" }, lineButton, textButton, viewButton),
    hint, text, noteList);
  const pages = Array.from({ length: pageCount }, (_, index) =>
    makeButton(el, `${index + 1}ページ`, () => openPage(index)));
  const dialog = el("dialog", { class: "grade-dialog", "aria-label": "答案全体・注釈" },
    el("div", { class: "grade-layout" },
      el("div", { class: "grade-question" }, el("h2", {}, rosterName(row)),
        makeButton(el, "閉じる", () => dialog.close())),
      el("div", { class: "grade-actions", "aria-label": "答案のページ" }, ...pages),
      el("div", { class: "grade-dialog-content" }, paper, controls)));
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  screen.append(dialog);
  dialog.showModal();
  void openPage(pageIndex);

  async function openPage(index) {
    pageIndex = index;
    source = null;
    const request = ++revision;
    pages.forEach((button, position) => button.setAttribute("aria-pressed", String(position === index)));
    controls.hidden = index !== questionIndex;
    setMode("view");
    const page = row.pages?.[index];
    if (!page) {
      paper.textContent = "このページの答案がありません。";
      return;
    }
    paper.textContent = "答案を読み込み中…";
    try {
      const image = await media.canvas(page, { maxEdge: 1500 });
      if (!dialog.open || request !== revision) return;
      source = image;
      canvas.width = source.width;
      canvas.height = source.height;
      paper.replaceChildren(canvas);
      paint();
    } catch {
      if (dialog.open && request === revision) paper.textContent = "答案を表示できません。";
    }
  }

  function setMode(nextMode, indexToEdit = null) {
    mode = nextMode;
    editIndex = indexToEdit;
    drag = null;
    lineButton.setAttribute("aria-pressed", String(mode === "line"));
    textButton.setAttribute("aria-pressed", String(mode === "text"));
    viewButton.setAttribute("aria-pressed", String(mode === "view"));
    canvas.style.touchAction = mode === "view" ? "auto" : "none";
    canvas.style.cursor = mode === "view" ? "auto" : "crosshair";
    text.hidden = mode !== "text" || editIndex !== null;
    hint.textContent = mode === "line" ? "答案の上をドラッグして赤線を引きます。"
      : mode === "text" ? (editIndex === null ? "文字を入力してから、答案の書き込む場所を選びます。" : "答案上の移動先を選びます。")
      : "赤線や文字を選ぶと答案に書き込めます。";
    if (!text.hidden) text.focus();
    drawNotes();
    paint();
  }

  function currentNotes() {
    return row.grades?.[question.id]?.notes ?? [];
  }

  function updateNotes(notes, refreshList = true) {
    row.grades ??= {};
    row.grades[question.id] ??= { points: 0 };
    row.grades[question.id].notes = notes;
    onChange();
    if (refreshList) drawNotes();
    paint();
  }

  function drawNotes() {
    const cards = currentNotes().map((note, index) => {
      const heading = el("strong", {}, note.kind === "line" ? "赤線" : "文字");
      const card = el("div", { class: "grade-note" }, heading);
      if (note.kind === "text") {
        const input = el("input", { type: "text", maxlength: 120, "aria-label": `注釈 ${index + 1}の文字` });
        input.value = note.text;
        const edit = () => {
          const newText = input.value.trim();
          if (!newText) {
            input.value = note.text;
            ctx.message("注釈の文字を入力してください。", true);
            return;
          }
          const notes = currentNotes().slice();
          notes[index] = { ...notes[index], text: newText };
          input.value = newText;
          updateNotes(notes, false);
        };
        input.addEventListener("change", edit);
        input.addEventListener("keydown", event => {
          if (event.key === "Enter") input.blur();
        });
        card.append(input);
      }
      card.append(el("div", { class: "grade-actions" },
        makeButton(el, "位置を変更", () => setMode(note.kind, index),
          { "aria-pressed": String(editIndex === index) }),
        makeButton(el, "削除", () => {
          const notes = currentNotes().slice();
          notes.splice(index, 1);
          setMode("view");
          updateNotes(notes);
        })));
      return card;
    });
    noteList.replaceChildren(...cards);
  }

  function paint() {
    if (!source) return;
    const { width, height } = canvas;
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
    for (const item of questions) {
      if (questionPage(item) !== pageIndex) continue;
      for (const [index, note] of (row.grades?.[item.id]?.notes ?? []).entries()) {
        if (drag && item.id === question.id && editIndex === index) continue;
        drawInk(note);
      }
    }
    if (drag) drawInk({ kind: "line", ...drag.start, x2: drag.end.x, y2: drag.end.y });
  }

  function drawInk(note) {
    const { width, height } = canvas;
    const x = note.x * width;
    const y = note.y * height;
    canvasCtx.save();
    canvasCtx.strokeStyle = "#b82427";
    canvasCtx.fillStyle = "#b82427";
    if (note.kind === "line") {
      canvasCtx.lineWidth = Math.max(2, width * 0.004);
      canvasCtx.lineCap = "round";
      canvasCtx.beginPath();
      canvasCtx.moveTo(x, y);
      canvasCtx.lineTo(note.x2 * width, note.y2 * height);
      canvasCtx.stroke();
    } else if (note.kind === "text") {
      const right = note.x > 0.72;
      canvasCtx.font = `600 ${Math.max(15, width * 0.024)}px system-ui, sans-serif`;
      canvasCtx.textAlign = right ? "right" : "left";
      canvasCtx.textBaseline = note.y > 0.94 ? "bottom" : "top";
      canvasCtx.fillText(note.text, x, y, Math.max(1, right ? x : width - x));
    }
    canvasCtx.restore();
  }

  function addNote(note) {
    const notes = currentNotes().slice();
    if (editIndex === null) notes.push(note);
    else notes[editIndex] = note;
    const returnToView = editIndex !== null || note.kind === "text";
    updateNotes(notes);
    if (returnToView) setMode("view");
  }

  const eventPoint = event => pagePoint(event.clientX, event.clientY, canvas.getBoundingClientRect());
  canvas.addEventListener("pointerdown", event => {
    if (!source || pageIndex !== questionIndex || event.button !== 0 || mode === "view") return;
    event.preventDefault();
    const point = eventPoint(event);
    if (mode === "text") {
      const value = editIndex === null ? text.value.trim() : currentNotes()[editIndex]?.text;
      if (!value) {
        text.focus();
        return;
      }
      addNote({ kind: "text", ...point, x2: point.x, y2: point.y, text: value });
      text.value = "";
      return;
    }
    drag = { id: event.pointerId, start: point, end: point };
    canvas.setPointerCapture(event.pointerId);
    paint();
  });
  canvas.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    drag.end = eventPoint(event);
    paint();
  });
  canvas.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    const { start } = drag;
    const end = eventPoint(event);
    drag = null;
    const bounds = canvas.getBoundingClientRect();
    if (Math.hypot((end.x - start.x) * bounds.width, (end.y - start.y) * bounds.height) >= 3) {
      addNote({ kind: "line", ...start, x2: end.x, y2: end.y });
    } else paint();
  });
  canvas.addEventListener("pointercancel", () => {
    drag = null;
    paint();
  });
}
