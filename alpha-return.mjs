import {directAnswerEntries, practiceModelSource, practicePromptSource, redoPromptSlot, validPageRect} from "./alpha-import.mjs";
import {buildDistribution, drawScoreDistribution, scoreDistributionBox} from "./alpha-score-distribution.mjs";
import {questionRegions, studentResult} from "./alpha-grading.mjs";
import {drawAnswerAnnotation} from "./alpha-annotations.mjs";

import {pageSize} from "./alpha-media.mjs";

export {noteTextAnchor} from "./alpha-annotations.mjs";

const paperSizes = {
  A3: [297, 420],
  B4: [257, 364],
  A4: [210, 297],
  B5: [182, 257],
  A5: [148, 210],
};
const returnPapers = ["A3", "B4", "A4", "B5"];
const resultMarks = new Set(["ok", "ng", "partial"]);

function suggestedPaperSettings(pages, layout) {
  const {mmWidth, mmHeight} = pageSize(pages[0]);
  const originalOrientation = mmWidth > mmHeight ? "landscape" : "portrait";
  if (layout === "redo") {
    const portraitDuplex = pages.length === 2 && pages.every(page => {
      const {mmWidth, mmHeight} = pageSize(page);
      return mmHeight > mmWidth;
    });
    return portraitDuplex
      ? {paper: "B4", orientation: "landscape", redoColumns: 2}
      : {paper: "B4", orientation: originalOrientation, redoColumns: undefined};
  }
  if (layout === "two-up" && pages.length > 1) {
    const images = pages.slice(0, 2).map(page => {
      const {mmWidth, mmHeight} = pageSize(page);
      return {width: mmWidth, height: mmHeight};
    });
    const [short, long] = paperSizes.A4;
    const areaOn = (width, height) => pagePlacements(width, height, images)
      .reduce((area, placement) => area + placement.w * placement.h, 0);
    const difference = areaOn(long, short) - areaOn(short, long);
    return {paper: "A4", orientation: Math.abs(difference) < 1 ? originalOrientation
      : difference > 0 ? "landscape" : "portrait"};
  }
  const short = Math.min(mmWidth, mmHeight);
  const long = Math.max(mmWidth, mmHeight);
  const paper = returnPapers.find(size => {
    const [width, height] = paperSizes[size];
    return Math.abs(short - width) <= width * .04 && Math.abs(long - height) <= height * .04;
  }) ?? "A4";
  return {paper, orientation: originalOrientation};
}

function resolvePaperSize(sourcePage, options) {
  let {mmWidth: widthMm, mmHeight: heightMm} = pageSize(sourcePage);
  const selected = paperSizes[options.paper];
  if (Array.isArray(selected)) {
    const sourceLandscape = widthMm > heightMm;
    [widthMm, heightMm] = sourceLandscape ? [selected[1], selected[0]] : selected;
  }
  if ((options.orientation === "portrait" && widthMm > heightMm)
    || (options.orientation === "landscape" && widthMm < heightMm)) {
    [widthMm, heightMm] = [heightMm, widthMm];
  }
  return {widthMm, heightMm};
}

function studentKey(cohort, row) {
  return JSON.stringify([cohort.classId, row.studentId ?? row.no]);
}

function completeStudents(session) {
  return (session.cohorts ?? []).flatMap(cohort =>
    (cohort.rows ?? []).filter(row => studentResult(session.template, row).status === "complete")
      .map(row => ({cohort, row, key: studentKey(cohort, row)})));
}

export function practiceItems(template, row, {includePartial = false, selectedIds, excludedIds = new Set()} = {}) {
  const selected = selectedIds == null ? null : new Set(selectedIds);
  const textPractice = template?.answerRegistrationMode === "text";
  const entries = textPractice ? directAnswerEntries(template) : questionRegions(template)
    .map((question, index) => ({question, label: question.label || String(index + 1)}));
  return entries.flatMap(({question, label}) => {
    if ((selected && !selected.has(question.id)) || excludedIds.has(question.id)) return [];
    const mark = row.grades?.[question.id]?.mark;
    if (mark !== "ng" && !(includePartial && mark === "partial")) return [];
    if (question.practice === false) return [];
    const custom = question.practiceText ?? question.practice;
    const practice = typeof custom === "string" ? custom.trim() : "";
    const answer = String(question.answer ?? "").trim();
    const text = textPractice ? answer
      : practice || (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(answer) ? answer : "");
    if (!text) return [];
    return [{id: question.id, label, text}];
  });
}

function redoProblemsFor(template) {
  const pages = template?.pages ?? [];
  if (!pages.length || pages.length > 2) return [];
  const linked = new Map();
  for (const question of questionRegions(template)) {
    const id = question.redoProblemId;
    if (!id) continue;
    if (!linked.has(id)) linked.set(id, []);
    linked.get(id).push(question);
  }
  const registered = (template.redoProblems ?? [])
    .filter(problem => Number.isInteger(problem?.page) && pages[problem.page])
    .sort((left, right) => left.page - right.page);
  return registered.flatMap((problem, index) => {
    const questions = linked.get(problem.id);
    return questions && validPageRect(pages, problem)
      ? [{problem, questions, number: index + 1}] : [];
  });
}

function redoSectionLabel(problem, number) {
  return (problem.page === 0 ? "表" : "裏") + "の大問" + number;
}

export function redoSectionChoices(template) {
  return redoProblemsFor(template).map(({problem, number}) => ({
    id: problem.id, label: redoSectionLabel(problem, number),
  }));
}

function assessmentRows(session, cohort, scope) {
  const grade = String(cohort.grade || session.grade || "");
  const cohorts = scope === "grade" && grade
    ? (session.cohorts ?? []).filter(item => String(item.grade || session.grade || "") === grade)
    : [cohort];
  return cohorts.flatMap(item => item.rows ?? []);
}

function assessedMark(row, question) {
  if (!row.confirmed || row.absent || !row.pages?.[Number(question.page ?? 0)]) return undefined;
  return row.grades?.[question.id]?.mark;
}

function groupedCorrectRate(questions, rows) {
  let correct = 0;
  let assessed = 0;
  for (const row of rows) {
    const marks = questions.map(question => assessedMark(row, question));
    if (!marks.every(mark => resultMarks.has(mark))) continue;
    assessed += 1;
    if (marks.every(mark => mark === "ok")) correct += 1;
  }
  return assessed ? 100 * correct / assessed : null;
}

function redoSmallQuestions(item, pages, stats, rows) {
  const registered = item.problem.subquestions ?? [];
  const regions = new Map(registered.map(slot => [slot, {...slot, page: item.problem.page}]));
  const groups = new Map(registered.map(slot => [slot.id, []]));
  for (const question of item.questions) {
    const key = question.redoSubquestionId || question.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(question);
  }
  return [...groups].map(([key, questions], index) => {
    const slot = registered.find(candidate => candidate.id === key);
    const rate = !stats || !questions.length ? null : questions.length === 1
      ? stats.correctRates[questions[0].id] : groupedCorrectRate(questions, rows);
    return {
      questions, rate, number: index + 1, label: slot?.label || "小問" + (index + 1),
      region: slot ? regions.get(redoPromptSlot(pages, item.problem, index)) ?? null : null,
      hasSmallQuestion: Boolean(slot || questions.some(question => question.redoSubquestionId)),
    };
  });
}

function redoRateLines(smallQuestions, widthMm) {
  const lines = [];
  let line = "";
  for (const {label, rate} of smallQuestions) {
    const text = label + " " + displayStatistic(rate, "%");
    const next = line ? line + "　" + text : text;
    if (line && next.length * 2.6 > widthMm) {
      lines.push(line);
      line = text;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function redoItemsForStudent(ranked, row, pages, printRates, includePartial) {
  const needsRedo = question => {
    const mark = assessedMark(row, question);
    return mark === "ng" || (includePartial && mark === "partial");
  };
  return ranked.flatMap(({problem, number, sectionLabel, smallQuestions}) => {
    const selected = smallQuestions.filter(({questions}) => questions.some(needsRedo));
    if (!selected.length) return [];

    const prompts = [...new Set(smallQuestions.map(small => small.region).filter(Boolean))];
    const inside = new Set(prompts.filter(region => containsRedoRegion(problem, region)));
    const contained = smallQuestions.filter(small => inside.has(small.region));
    const validAnswers = small => small.questions.filter(question => validPageRect(pages, question));
    const allAnswers = smallQuestions.flatMap(validAnswers);
    const belongsInMajor = answer => containsRedoRegion(problem, answer);
    const targetAnswers = new Map(selected.map(small => [small, validAnswers(small).filter(needsRedo)]));
    const targets = [...targetAnswers.values()].flat();
    const byPrompt = new Map();
    for (const small of selected) {
      if (!small.region || inside.has(small.region)) continue;
      if (!byPrompt.has(small.region)) byPrompt.set(small.region, []);
      byPrompt.get(small.region).push(small);
    }
    const otherPrompts = prompts.filter(region => !byPrompt.has(region));
    const subquestions = [...byPrompt].map(([region, slots]) => {
      const questions = slots.flatMap(slot => targetAnswers.get(slot)).filter(answer => containsRedoRegion(region, answer));
      return {region, label: slots.map(slot => slot.label).join("・"), questions,
        masks: [...otherPrompts, ...allAnswers.filter(answer => !questions.includes(answer))]};
    });
    const drawnInSmall = new Set(subquestions.flatMap(small => small.questions));
    const questions = targets.filter(answer => !drawnInSmall.has(answer));
    const mainAnswers = new Set([...questions.filter(belongsInMajor), ...contained.flatMap(small =>
      validAnswers(small).filter(belongsInMajor))]);
    const relocatedAnswers = new Set(targets.filter(answer => drawnInSmall.has(answer) || !belongsInMajor(answer)));
    const childPrompts = prompts.filter(region => !inside.has(region));
    const coveredAnswers = allAnswers.filter(answer => !mainAnswers.has(answer) && !relocatedAnswers.has(answer));
    const questionLabels = [...new Set(selected.map(small =>
      "大問" + number + (small.hasSmallQuestion ? "小問" + small.number : "")))];
    return [{
      problem, number, sectionLabel, questionLabels, questions, masks: [...childPrompts, ...coveredAnswers],
      relocatedAnswers: [...relocatedAnswers],
      preserve: [...inside, ...mainAnswers], subquestions,
      rateLines: printRates ? redoRateLines(selected, problem.w * pageSize(pages[problem.page]).mmWidth) : [],
      missing: selected.filter(small => !small.region && small.hasSmallQuestion).length,
    }];
  });
}

function redoClassPlan(problems, session, cohort, options) {
  const {statsScope, redoCorrectRate, redoClassAverage, redoGradeAverage} = options;
  const rows = assessmentRows(session, cohort, statsScope);
  const classStats = redoClassAverage || (redoCorrectRate && statsScope !== "grade") ? returnStatistics(session, cohort, "class") : null;
  const gradeStats = redoGradeAverage || (redoCorrectRate && statsScope === "grade") ? returnStatistics(session, cohort, "grade") : null;
  const stats = statsScope === "grade" ? gradeStats : classStats;
  const averages = [];
  function addAverage(label, values) {
    const pieces = ["合計 " + displayStatistic(values.totalAverage, "点")];
    for (const [criterion, average] of Object.entries(values.averages)) {
      if (criterion) pieces.push(criterion + " " + displayStatistic(average, "点"));
    }
    averages.push([label, ...pieces].join("　"));
  }
  if (redoClassAverage) addAverage("クラス平均", classStats);
  if (redoGradeAverage) addAverage("学年平均", gradeStats);

  const priority = new Map();
  for (const id of options.redoPriorityIds ?? []) {
    if (!priority.has(id)) priority.set(id, priority.size);
  }
  const priorityOf = item => priority.get(item.problem.id) ?? priority.size;
  const ranked = problems.map(item => ({
    problem: item.problem, number: item.number, sectionLabel: redoSectionLabel(item.problem, item.number),
    rate: groupedCorrectRate(item.questions, rows) ?? -1,
    smallQuestions: redoSmallQuestions(item, session.template.pages, stats, rows),
  })).sort((left, right) => priorityOf(left) - priorityOf(right) || right.rate - left.rate);
  return {ranked, averages};
}

const redoMargin = 10;
const redoLabelHeight = 5;
const redoRateLineHeight = 4;
const redoGap = 5;
const redoAnswerGap = 2.5;
const redoTolerance = 1e-7;
const redoMaskPaddingMm = .6;

function containsRedoRegion(region, part) {
  return part.page === region.page
    && part.x >= region.x - redoTolerance && part.y >= region.y - redoTolerance
    && part.x + part.w <= region.x + region.w + redoTolerance
    && part.y + part.h <= region.y + region.h + redoTolerance;
}

function relativeAnswerOutline(region, answer, size) {
  if (!containsRedoRegion(region, answer)) return null;
  return {w: answer.w * size.mmWidth, h: answer.h * size.mmHeight,
    x: (answer.x - region.x) * size.mmWidth, y: (answer.y - region.y) * size.mmHeight};
}

function redoProblemGeometry(sourcePages, {problem, questions, subquestions, rateLines}) {
  const size = pageSize(sourcePages[problem.page]);
  const w = problem.w * size.mmWidth;
  const h = problem.h * size.mmHeight;
  const answerOutlines = [];
  const separate = [];
  for (const answer of questions) {
    const outline = relativeAnswerOutline(problem, answer, size);
    if (outline) answerOutlines.push(outline);
    else {
      const {mmWidth, mmHeight} = pageSize(sourcePages[answer.page]);
      separate.push({w: answer.w * mmWidth, h: answer.h * mmHeight, region: answer});
    }
  }

  let y = h;
  const subquestionCrops = subquestions.map(({region, questions: answers, label, masks}) => {
    const subSize = pageSize(sourcePages[region.page]);
    y += redoAnswerGap + redoLabelHeight;
    const crop = {region, label, masks, x: 0, y, w: region.w * subSize.mmWidth, h: region.h * subSize.mmHeight,
      answerOutlines: answers.map(answer => relativeAnswerOutline(region, answer, subSize)).filter(Boolean)};
    y += crop.h;
    return crop;
  });

  const blockWidth = Math.max(w, rateLines.length ? 46 : 0,
    ...subquestionCrops.map(crop => crop.w), ...separate.map(answer => answer.w));
  let x = 0;
  if (separate.length) y += redoAnswerGap;
  let rowHeight = 0;
  const answerCrops = separate.map(answer => {
    if (x > 0 && x + answer.w > blockWidth + redoTolerance) {
      x = 0;
      y += rowHeight + redoAnswerGap;
      rowHeight = 0;
    }
    const position = {...answer, x, y};
    x += answer.w + redoAnswerGap;
    rowHeight = Math.max(rowHeight, answer.h);
    return position;
  });

  return {w, h, blockWidth, blockHeight: y + rowHeight, answerOutlines, answerCrops, subquestionCrops};
}

function redoLayout(widthMm, heightMm, sourcePages, problems, fitOversized, columns) {
  const right = widthMm - redoMargin;
  const bottom = heightMm - redoMargin;
  const top = redoMargin + 16;
  const contentWidth = right - redoMargin;
  const contentHeight = bottom - top;
  const fixedColumns = columns === 2 || columns === 3;
  const groupWidth = fixedColumns ? (contentWidth - (columns - 1) * redoGap) / columns : contentWidth;
  const oversized = [];
  const noSpace = [];
  const reduced = [];
  const omittedItems = [];

  const candidates = problems.flatMap(item => {
    const geometry = redoProblemGeometry(sourcePages, item);
    const labelHeight = redoLabelHeight + redoRateLineHeight * item.rateLines.length;
    const blockHeight = labelHeight + geometry.blockHeight;
    const widthScale = geometry.blockWidth > groupWidth + redoTolerance ? groupWidth / geometry.blockWidth : 1;
    const tooTall = blockHeight * widthScale > contentHeight + redoTolerance;
    if (tooTall && !fitOversized) {
      oversized.push(item.sectionLabel);
      omittedItems.push(item);
      return [];
    }
    const scale = tooTall ? contentHeight / blockHeight : widthScale;
    return [{item, geometry, labelHeight, scale, width: geometry.blockWidth * scale, height: blockHeight * scale}];
  });

  function packRows(ordered, place) {
    let x = redoMargin;
    let y = top;
    let rowHeight = 0;
    for (const candidate of ordered) {
      if (x + candidate.width > right + redoTolerance) {
        x = redoMargin;
        y += rowHeight + redoGap;
        rowHeight = 0;
      }
      if (y + candidate.height > bottom + redoTolerance) return false;
      place?.(candidate, x, y);
      x += candidate.width + redoGap;
      rowHeight = Math.max(rowHeight, candidate.height);
    }
    return true;
  }

  function packColumns(ordered, place) {
    let column = 0;
    let x = redoMargin;
    let y = top;
    for (const candidate of ordered) {
      if (y + candidate.height > bottom + redoTolerance) {
        column += 1;
        if (column >= columns) return false;
        x = redoMargin + column * (groupWidth + redoGap);
        y = top;
      }
      place?.(candidate, x, y);
      y += candidate.height + redoGap;
    }
    return true;
  }

  const pack = fixedColumns ? packColumns : packRows;
  const byNumber = (left, right) => left.item.number - right.item.number;
  let selected = candidates.toSorted(byNumber);
  if (!pack(selected)) {
    selected = [];
    // Keep earlier choices only if each trial fits in the same order it will be printed.
    for (const candidate of candidates) {
      const after = selected.findIndex(existing => byNumber(existing, candidate) > 0);
      const index = after === -1 ? selected.length : after;
      selected.splice(index, 0, candidate);
      if (!pack(selected)) {
        selected.splice(index, 1);
        noSpace.push(candidate.item.sectionLabel);
        omittedItems.push(candidate.item);
      }
    }
  }

  const placements = [];
  let missing = 0;
  pack(selected, ({item, geometry, labelHeight, scale}, x, y) => {
    const {problem, rateLines, masks, preserve, relocatedAnswers} = item;
    const {w, h, blockWidth, answerOutlines, answerCrops, subquestionCrops} = geometry;
    const promptY = y + labelHeight;
    const positioned = bounds => ({...bounds, x: x + bounds.x, y: promptY + bounds.y});
    if (scale < 1) reduced.push(item.sectionLabel);
    placements.push({
      problem, x, y: promptY, w, h, scale, rateLines, masks, preserve, relocatedAnswers, labelWidth: blockWidth,
      answerOutlines: answerOutlines.map(positioned), answerCrops: answerCrops.map(positioned),
      subquestionCrops: subquestionCrops.map(positioned),
    });
    missing += item.missing;
  });
  const omittedQuestions = omittedItems.toSorted((left, right) => left.number - right.number)
    .flatMap(item => item.questionLabels);
  return {placements, omitted: omittedItems.length, omittedQuestions, oversized, noSpace, reduced, missing};
}

export function makeReturnPlan(session, options = {}) {
  const sourcePages = session.template?.pages ?? [];
  if (!sourcePages.length) return [];
  const availableRedo = options.layout === "redo" ? redoProblemsFor(session.template) : [];
  const redo = availableRedo.length > 0;
  const selectedRedo = options.redoSectionIds == null ? null : new Set(options.redoSectionIds);
  const redoProblems = selectedRedo ? availableRedo.filter(({problem}) => selectedRedo.has(problem.id)) : availableRedo;
  const practice = !redo && Boolean(options.practice) && sourcePages.length <= 2;
  const groupSize = redo || practice || options.layout === "two-up" ? 2 : 1;
  const redoPaper = options.redoPaper ?? options.paper;
  const pageOptions = redo ? {...options, paper: returnPapers.includes(redoPaper) ? redoPaper : "B4"} : options;
  const rankedByClass = new Map();
  const textQuestions = practice && session.template.answerRegistrationMode === "text" ? questionRegions(session.template) : null;
  const practiceRates = new Map();
  const students = completeStudents(session);
  const distributionScope = options.statsScope === "grade" ? "grade" : "class";
  const completeScores = textQuestions && options.scoreDistribution
    ? new Map(students.map(({row}) => [row, studentResult(session.template, row)]))
    : null;
  const distributionScores = new Map();
  const groups = [];
  for (let start = 0; start < sourcePages.length; start += groupSize) {
    groups.push(sourcePages.slice(start, start + groupSize).map((_page, index) => start + index));
  }
  const selected = options.studentKeys == null ? null : new Set(options.studentKeys);
  return students.flatMap(student => {
    if (options.classId && student.cohort.classId !== options.classId) return [];
    if (selected && !selected.has(student.key)) return [];
    const plan = groups.map((pages, index) => ({
      ...student, kind: "test", pages, side: index + 1,
      ...resolvePaperSize(sourcePages[pages[0]], pageOptions),
    }));
    if (redo) {
      const {cohort, row} = student;
      if (!rankedByClass.has(cohort)) {
        rankedByClass.set(cohort, redoClassPlan(redoProblems, session, cohort, options));
      }
      const {ranked, averages} = rankedByClass.get(cohort);
      const items = redoItemsForStudent(ranked, row, sourcePages, options.redoCorrectRate, options.redoIncludePartial);
      const {widthMm, heightMm} = plan[0];
      plan.push({
        ...student, kind: items.length || averages.length ? "redo" : "blank", pages: [], side: 2, widthMm, heightMm,
        redo: {...redoLayout(widthMm, heightMm, sourcePages, items, options.redoFitOversized, options.redoColumns), averages},
      });
    } else if (practice) {
      let items = practiceItems(session.template, student.row, {
        includePartial: options.includePartial,
        excludedIds: options.excludedPracticeByStudent?.get(student.key),
      });
      if (textQuestions && items.length) {
        const {cohort} = student;
        if (!practiceRates.has(cohort)) {
          practiceRates.set(cohort, returnStatistics(session, cohort, options.statsScope).correctRates);
        }
        const rates = practiceRates.get(cohort);
        items = items.map(item => ({...item, rate: rates[item.id] ?? null}))
          .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
      }
      const allCorrect = Boolean(textQuestions?.length &&
        textQuestions.every(question => assessedMark(student.row, question) === "ok"));
      let scoreDistribution;
      if (completeScores) {
        const {cohort, row} = student;
        if (!distributionScores.has(cohort)) {
          const scores = assessmentRows(session, cohort, distributionScope)
            .filter(peer => completeScores.has(peer)).map(peer => completeScores.get(peer).points);
          distributionScores.set(cohort, scores);
        }
        const {points, max} = completeScores.get(row);
        scoreDistribution = {...buildDistribution(distributionScores.get(cohort), max, points), scope: distributionScope};
      }
      const {widthMm, heightMm} = plan[0];
      plan.push({...student, kind: items.length || allCorrect || scoreDistribution ? "practice" : "blank", pages: [], side: 2,
        widthMm, heightMm, practice: items,
        ...(textQuestions ? {practiceFormat: "text", practiceAllCorrect: allCorrect} : {}),
        ...(scoreDistribution ? {scoreDistribution} : {})});
    } else if (options.pairDuplex && groupSize === 1 && plan.length > 1 && plan.length % 2) {
      const {widthMm, heightMm} = plan.at(-1);
      plan.push({...student, kind: "blank", pages: [], side: plan.length + 1, widthMm, heightMm});
    }
    return plan;
  });
}

function scopedQuestions(template, region) {
  const allPages = region.scope == null || region.scope === "" || region.scope === "all";
  return questionRegions(template).filter(question =>
    (allPages || Number(question.page ?? 0) === Number(region.scope))
    && (!region.criterion || question.criterion === region.criterion));
}

export function scoreForRegion(template, row, region) {
  const scoped = {...template, regions: scopedQuestions(template, region)};
  const {points, max} = studentResult(scoped, row);
  return {points, max};
}

export function returnStatistics(session, cohort, scope = "class", region = {}) {
  const rows = assessmentRows(session, cohort, scope);
  const questions = questionRegions(session.template);
  const correctRates = Object.fromEntries(questions.map(question => {
    let correct = 0;
    let assessed = 0;
    for (const row of rows) {
      const mark = assessedMark(row, question);
      if (!resultMarks.has(mark)) continue;
      assessed += 1;
      if (mark === "ok") correct += 1;
    }
    return [question.id, assessed ? 100 * correct / assessed : null];
  }));
  const scoped = {...session.template, regions: scopedQuestions(session.template, region)};
  const results = rows.flatMap(row => {
    const result = studentResult(session.template, row);
    if (result.status !== "complete") return [];
    return [scoped.regions.length === questions.length ? result : studentResult(scoped, row)];
  });
  const criteria = session.template.criteria?.length ? session.template.criteria : [""];
  const averages = Object.fromEntries(criteria.map(criterion => {
    const sum = results.reduce((total, result) =>
      total + (criterion ? result.byCriterion[criterion]?.points ?? 0 : result.points), 0);
    return [criterion, results.length ? sum / results.length : null];
  }));
  const totalAverage = results.length ? results.reduce((sum, result) => sum + result.points, 0) / results.length : null;
  return {correctRates, averages, totalAverage};
}

export function fitImage(imageWidth, imageHeight, slot) {
  const ratio = Math.min(slot.w / imageWidth, slot.h / imageHeight);
  const w = imageWidth * ratio;
  const h = imageHeight * ratio;
  return {x: slot.x + (slot.w - w) / 2, y: slot.y + (slot.h - h) / 2, w, h};
}

export function pagePlacements(width, height, images) {
  if (images.length < 2) {
    return images.map(image => fitImage(image.width, image.height, {x: 0, y: 0, w: width, h: height}));
  }
  const inset = Math.min(width, height) * 0.012;
  const fullWidth = width - 2 * inset;
  const fullHeight = height - 2 * inset;
  const halfWidth = (fullWidth - inset) / 2;
  const halfHeight = (fullHeight - inset) / 2;
  const horizontal = images.map((image, index) => fitImage(image.width, image.height, {
    x: inset + index * (halfWidth + inset), y: inset, w: halfWidth, h: fullHeight,
  }));
  const vertical = images.map((image, index) => fitImage(image.width, image.height, {
    x: inset, y: inset + index * (halfHeight + inset), w: fullWidth, h: halfHeight,
  }));
  const area = placements => placements.reduce((sum, item) => sum + item.w * item.h, 0);
  return area(horizontal) >= area(vertical) ? horizontal : vertical;
}

function toPoints(mm) {
  return Number((mm * 72 / 25.4).toFixed(3));
}

export function buildReturnPdf(images) {
  if (!images.length) throw new Error("PDFに出力するページがありません。");
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let length = 0;

  function append(value) {
    const bytes = typeof value === "string" ? encoder.encode(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  }

  function object(id, ...parts) {
    offsets[id] = length;
    append(id + " 0 obj\n");
    for (const part of parts) append(part);
    append("\nendobj\n");
  }

  let nextId = 3;
  const pageIds = images.map(image => {
    const id = nextId;
    nextId += image.jpeg ? 3 : 2;
    return id;
  });

  append("%PDF-1.4\n");
  append(new Uint8Array([37, 226, 227, 207, 211, 10]));
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Count " + pageIds.length + " /Kids [" + pageIds.map(id => id + " 0 R").join(" ") + "] >>");

  images.forEach((image, index) => {
    const id = pageIds[index];
    const width = toPoints(image.widthMm);
    const height = toPoints(image.heightMm);
    const contentId = id + 1;
    const imageId = id + 2;
    const resources = image.jpeg ? "<< /XObject << /Im0 " + imageId + " 0 R >> >>" : "<< >>";
    const box = "[0 0 " + width + " " + height + "]";
    object(id, "<< /Type /Page /Parent 2 0 R /MediaBox " + box + " /Resources " + resources + " /Contents " + contentId + " 0 R >>");
    const drawing = image.jpeg ? "q\n" + width + " 0 0 " + height + " 0 0 cm\n/Im0 Do\nQ\n" : "";
    object(contentId, "<< /Length " + drawing.length + " >>\nstream\n", drawing, "\nendstream");
    if (image.jpeg) {
      const properties = "/Width " + image.width + " /Height " + image.height + " /ColorSpace /DeviceRGB /BitsPerComponent 8";
      object(imageId, "<< /Type /XObject /Subtype /Image " + properties + " /Filter /DCTDecode /Length " + image.jpeg.length + " >>\nstream\n", image.jpeg, "\nendstream");
    }
  });

  const xref = length;
  append("xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
  for (const value of offsets.slice(1)) append(String(value).padStart(10, "0") + " 00000 n \n");
  append("trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");

  const result = new Uint8Array(length);
  let position = 0;
  for (const chunk of chunks) {
    result.set(chunk, position);
    position += chunk.length;
  }
  return result;
}

export function modelAnswerLines(template, selectedIds) {
  const questions = questionRegions(template);
  const selected = selectedIds == null ? null : new Set(selectedIds);
  return questions.flatMap((question, index) => {
    const answer = String(question.answer ?? "").trim();
    if (!answer || (selected && !selected.has(question.id))) return [];
    return [(question.label || String(index + 1)) + "　" + answer];
  });
}

function displayStatistic(value, unit) {
  return value == null ? "—" : String(Number(value.toFixed(1))) + unit;
}

export function statisticsLines(template, region, statistics, options) {
  const lines = [];
  const questions = scopedQuestions(template, region);
  const questionsInScope = new Set(questions.map(question => question.id));
  const scopeLabel = options.statsScope === "grade" ? "学年" : "クラス";
  if (options.correctRate) {
    lines.push(scopeLabel + "の正答率");
    questionRegions(template).forEach((question, index) => {
      if (questionsInScope.has(question.id)) {
        lines.push((question.label || String(index + 1)) + "　" + displayStatistic(statistics.correctRates[question.id], "%"));
      }
    });
  }
  if (options.averages) {
    lines.push(scopeLabel + "の平均点");
    for (const [criterion, average] of Object.entries(statistics.averages)) {
      if (region.criterion && criterion !== region.criterion) continue;
      lines.push((criterion || "合計") + "　" + displayStatistic(average, "点"));
    }
  }
  return lines;
}

function verticalPracticeLayout(widthMm, heightMm, items, margin, cell, repetitions) {
  const labelHeight = 5;
  const gap = 3.2;
  const rightEdge = widthMm - margin;
  const maxColumns = Math.floor((widthMm - 2 * margin) / cell);
  let bandTop = margin + 21;
  let bandHeight = 0;
  let right = rightEdge;
  const maxCharacters = Math.floor((heightMm - margin - bandTop - labelHeight) / cell);
  const rows = [];
  const result = overflow => ({margin, rows, overflow, direction: "vertical"});
  if (maxColumns < 1 || maxCharacters < 1) return result(Boolean(items.length));

  for (const item of items) {
    const chars = Array.from(item.text.replace(/\s/gu, ""));
    for (let index = 0; index < chars.length; index += maxCharacters) {
      const part = chars.slice(index, index + maxCharacters);
      const totalCopies = repetitions == null ? Math.min(4, maxColumns) : repetitions + 1;
      const height = labelHeight + part.length * cell;
      for (let drawn = 0; drawn < totalCopies;) {
        const copies = Math.min(maxColumns, totalCopies - drawn);
        if (copies * cell > right - margin + 0.000001) {
          bandTop += bandHeight + gap;
          bandHeight = 0;
          right = rightEdge;
        }
        if (bandTop + height > heightMm - margin) return result(true);
        rows.push({
          x: right - cell, y: bandTop + labelHeight, cell, chars: part, copies,
          id: item.id, offset: index, charCount: chars.length,
          showModel: drawn === 0, label: index || drawn ? "" : item.label,
        });
        bandHeight = Math.max(bandHeight, height);
        right -= copies * cell;
        drawn += copies;
      }
      right -= gap;
    }
  }
  return result(false);
}

export function practiceLayout(widthMm, heightMm, items, {
  practiceCellMm, practiceRepetitions, practiceDirection,
} = {}) {
  const margin = Math.min(13, Math.min(widthMm, heightMm) * 0.065);
  const rowGap = 3.2;
  const cell = practiceCellMm ?? Math.min(12.5, Math.max(7, Math.min(widthMm, heightMm) * 0.06));
  if (practiceDirection === "vertical") {
    return verticalPracticeLayout(widthMm, heightMm, items, margin, cell, practiceRepetitions);
  }
  const labelWidth = Math.max(12, cell * 1.7);
  const maxColumns = Math.max(1, Math.floor((widthMm - 2 * margin - labelWidth) / cell));
  const maxWordLength = practiceRepetitions == null ? Math.max(1, Math.floor(maxColumns / 2)) : maxColumns;
  const rows = [];
  let y = margin + 21;

  for (const item of items) {
    const chars = Array.from(item.text.replace(/\s/gu, ""));
    for (let index = 0; index < chars.length; index += maxWordLength) {
      const part = chars.slice(index, index + maxWordLength);
      const copiesPerRow = Math.floor(maxColumns / part.length);
      const totalCopies = practiceRepetitions == null ? Math.min(4, copiesPerRow) : practiceRepetitions + 1;
      for (let drawn = 0; drawn < totalCopies;) {
        if (y + cell > heightMm - margin) return {margin, rows, overflow: true, direction: "horizontal"};
        const copies = Math.min(copiesPerRow, totalCopies - drawn);
        rows.push({
          x: margin + labelWidth, y, cell, chars: part, copies, showModel: drawn === 0,
          id: item.id, offset: index, charCount: chars.length,
          label: index || drawn ? "" : item.label,
        });
        drawn += copies;
        y += cell + rowGap;
      }
    }
  }
  return {margin, rows, overflow: false, direction: "horizontal"};
}

const printFont = '"Yu Gothic", Meiryo, sans-serif';
const practiceFont = '"UD Digi Kyokasho N-R", "Yu Kyokasho", "Hiragino Kaku Gothic ProN", Meiryo, sans-serif';
const markAssets = {
  ok: ["grade-circle-hand.svg", "〇"],
  ng: ["grade-cross-hand.svg", "✓"],
  partial: ["grade-triangle-hand.svg", "△"],
};
const cachedMarks = new Map();
const markOpacity = 0.55;

function markInkBounds(image) {
  const {naturalWidth: width, naturalHeight: height} = image;
  if (!width || !height) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const drawing = canvas.getContext("2d", {willReadFrequently: true});
    drawing.drawImage(image, 0, 0);
    const {data} = drawing.getImageData(0, 0, width, height);
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] === 0) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = y;
      }
    }
    return right < left ? null : {x: left, y: top, w: right - left + 1, h: bottom - top + 1};
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

function loadMark(mark) {
  if (!cachedMarks.has(mark)) {
    const image = new Image();
    cachedMarks.set(mark, new Promise(resolve => {
      image.onload = () => {
        try {
          const ink = markInkBounds(image);
          resolve(ink ? {image, ink} : null);
        } catch {
          resolve(null);
        }
      };
      image.onerror = () => resolve(null);
      image.src = new URL("./assets/" + markAssets[mark][0], import.meta.url).href;
    }));
  }
  return cachedMarks.get(mark);
}

function rectOnCanvas(placement, region) {
  return {
    x: placement.x + Number(region.x) * placement.w,
    y: placement.y + Number(region.y) * placement.h,
    w: Number(region.w) * placement.w,
    h: Number(region.h) * placement.h,
  };
}

function hasArea(rect) {
  return [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) && rect.w > 0 && rect.h > 0;
}

function clipTo(drawing, rect) {
  drawing.beginPath();
  drawing.rect(rect.x, rect.y, rect.w, rect.h);
  drawing.clip();
}

function drawGlyphMark(drawing, glyph, rect) {
  drawing.fillStyle = "#ec0014";
  drawing.textAlign = "left";
  drawing.textBaseline = "alphabetic";
  drawing.font = "700 100px " + printFont;
  const {actualBoundingBoxLeft: left, actualBoundingBoxRight: right,
    actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent} = drawing.measureText(glyph);
  const inkWidth = left + right;
  const inkHeight = ascent + descent;
  if (inkWidth > 0 && inkHeight > 0) {
    const fitted = fitImage(inkWidth, inkHeight, rect);
    const scale = fitted.w / inkWidth;
    drawing.translate(fitted.x, fitted.y);
    drawing.scale(scale, scale);
    drawing.fillText(glyph, left, ascent);
  } else {
    drawing.font = "700 " + Math.min(rect.w, rect.h) + "px " + printFont;
    drawing.textAlign = "center";
    drawing.textBaseline = "middle";
    drawing.fillText(glyph, rect.x + rect.w / 2, rect.y + rect.h / 2);
  }
}

function drawMark(drawing, mark, asset, rect) {
  drawing.save();
  drawing.globalAlpha = markOpacity;
  if (asset) {
    const {image, ink} = asset;
    const {x, y, w, h} = fitImage(ink.w, ink.h, rect);
    drawing.drawImage(image, ink.x, ink.y, ink.w, ink.h, x, y, w, h);
  } else {
    drawGlyphMark(drawing, markAssets[mark][1], rect);
  }
  drawing.restore();
}

function drawScore(drawing, rect, score, density) {
  drawing.save();
  clipTo(drawing, rect);
  drawing.textAlign = "center";
  drawing.textBaseline = "middle";
  drawing.fillStyle = "#b60824";
  drawing.font = "700 " + Math.min(rect.h * 0.72, 7.5 * density) + "px " + printFont;
  drawing.fillText(String(score), rect.x + rect.w / 2, rect.y + rect.h / 2, rect.w * 0.92);
  drawing.restore();
}

function wrapLines(drawing, paragraphs, maxWidth) {
  const rows = [];
  for (const paragraph of paragraphs) {
    for (const originalLine of paragraph.split(/\r?\n/u)) {
      let row = "";
      for (const char of originalLine) {
        if (row && drawing.measureText(row + char).width > maxWidth) {
          rows.push(row);
          row = "";
        }
        row += char;
      }
      rows.push(row);
    }
  }
  return rows;
}

function drawRegionLines(drawing, rect, paragraphs, density, color) {
  if (!paragraphs.length) return true;
  drawing.save();
  clipTo(drawing, rect);
  drawing.textBaseline = "top";
  drawing.fillStyle = color;
  const inset = Math.min(density * 0.7, rect.w * 0.04, rect.h * 0.04);
  const width = rect.w - inset * 2;
  const height = rect.h - inset * 2;
  let rows;
  let lineHeight;
  let fits;
  for (const size of [3.2, 2.9, 2.6, 2.3, 2.1]) {
    drawing.font = "600 " + size * density + "px " + printFont;
    rows = wrapLines(drawing, paragraphs, width);
    lineHeight = size * density * 1.18;
    fits = rows.length * lineHeight <= height && rows.every(row => drawing.measureText(row).width <= width);
    if (fits) break;
  }
  rows.slice(0, Math.floor(height / lineHeight)).forEach((row, index) =>
    drawing.fillText(row, rect.x + inset, rect.y + inset + index * lineHeight));
  drawing.restore();
  return fits;
}

export async function loadPracticeModel(ctx, template, questionId) {
  const question = questionRegions(template).find(region => region.id === questionId);
  const source = question && practiceModelSource(template, question);
  if (!source) return null;

  let cropped;
  try {
    cropped = await ctx.media.crop(source.page, source.rect, {maxEdge: 720});
    const {width, height} = cropped;
    const pixels = cropped.getContext("2d").getImageData(0, 0, width, height);
    const data = pixels.data;
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    const edge = Math.floor(Math.min(width, height) * 0.02);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 4;
        const light = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
        const inside = x >= edge && x < width - edge && y >= edge && y < height - edge;
        const ink = inside ? Math.max(0, Math.min(1, (204 - light) / 108)) : 0;
        const opacity = Math.round(ink * 117 * data[index + 3] / 255);
        data[index] = 83;
        data[index + 1] = 98;
        data[index + 2] = 110;
        data[index + 3] = opacity;
        if (!opacity) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    if (right < left || bottom < top) return null;

    const image = document.createElement("canvas");
    image.width = width;
    image.height = height;
    image.getContext("2d").putImageData(pixels, 0, 0);
    return {image, bounds: {x: left, y: top, w: right - left + 1, h: bottom - top + 1}};
  } catch {
    return null;
  } finally {
    if (cropped) {
      cropped.width = 1;
      cropped.height = 1;
    }
  }
}

function paintScannedModel(drawing, model, item, vertical) {
  const {image, bounds} = model;
  const {x, y, cell, chars, offset, charCount} = item;
  const scanVertical = bounds.h > bounds.w;
  const clip = (start, count) => scanVertical
    ? {...bounds, y: bounds.y + bounds.h * start / charCount, h: bounds.h * count / charCount}
    : {...bounds, x: bounds.x + bounds.w * start / charCount, w: bounds.w * count / charCount};
  const inset = cell * 0.1;
  function paint(sourceRect, target) {
    const fit = fitImage(sourceRect.w, sourceRect.h, {
      x: target.x + inset, y: target.y + inset, w: target.w - 2 * inset, h: target.h - 2 * inset,
    });
    drawing.drawImage(image, sourceRect.x, sourceRect.y, sourceRect.w, sourceRect.h, fit.x, fit.y, fit.w, fit.h);
  }

  if (charCount === 1 || scanVertical === vertical) {
    paint(clip(offset, chars.length), {x, y, w: vertical ? cell : cell * chars.length,
      h: vertical ? cell * chars.length : cell});
    return;
  }

  chars.forEach((_char, index) => {
    paint(clip(offset + index, 1), {x: x + (vertical ? 0 : index * cell),
      y: y + (vertical ? index * cell : 0), w: cell, h: cell});
  });
}


async function drawPractice(drawing, descriptor, density, warnings, options, ctx, template) {
  const {widthMm, heightMm, row, cohort, practice} = descriptor;
  const layout = practiceLayout(widthMm, heightMm, practice, options);
  const {margin} = layout;
  const vertical = layout.direction === "vertical";
  const cachedModels = options.practiceModels ?? new Map();
  const ids = [...new Set(layout.rows.filter(item => item.showModel).map(item => item.id))];
  const models = new Map(await Promise.all(ids.map(async id => {
    if (!cachedModels.has(id)) cachedModels.set(id, loadPracticeModel(ctx, template, id));
    return [id, await cachedModels.get(id)];
  })));

  drawing.save();
  drawing.scale(density, density);
  drawing.fillStyle = "#222c33";
  drawing.textBaseline = "top";
  drawing.font = "700 5.2px " + printFont;
  drawing.fillText("漢字の書き直し", margin, margin, widthMm - margin * 2);
  drawing.font = "3.35px " + printFont;
  drawing.fillText([cohort.name, row.no == null ? "" : row.no + "番", row.name].filter(Boolean).join("　"),
    margin, margin + 8, widthMm - margin * 2);
  drawing.fillText("手本をなぞり、空いているマスに書きましょう。", margin, margin + 14, widthMm - margin * 2);
  for (const item of layout.rows) {
    const {x, y, cell, chars, copies, showModel, label} = item;
    const model = showModel ? models.get(item.id) : null;
    drawing.textAlign = vertical ? "center" : "left";
    drawing.textBaseline = "middle";
    drawing.fillStyle = "#303b43";
    drawing.font = "600 3.2px " + printFont;
    if (label) {
      if (vertical) drawing.fillText(label, x + cell / 2, y - 2.5, cell);
      else drawing.fillText(label, margin, y + cell / 2, x - margin - 2);
    }

    for (let index = 0; index < chars.length * copies; index += 1) {
      const charIndex = index % chars.length;
      const left = vertical ? x - Math.floor(index / chars.length) * cell : x + index * cell;
      const top = vertical ? y + charIndex * cell : y;
      drawing.strokeStyle = charIndex ? "#90989c" : "#505d67";
      drawing.lineWidth = 0.24;
      drawing.strokeRect(left, top, cell, cell);
      drawing.strokeStyle = "#aeb5bc";
      drawing.lineWidth = 0.16;
      drawing.setLineDash([0.45, 0.55]);
      drawing.beginPath();
      drawing.moveTo(left + cell / 2, top);
      drawing.lineTo(left + cell / 2, top + cell);
      drawing.moveTo(left, top + cell / 2);
      drawing.lineTo(left + cell, top + cell / 2);
      drawing.stroke();
      drawing.setLineDash([]);
      if (showModel && !model && index < chars.length) {
        drawing.fillStyle = "#a9afb5";
        drawing.font = cell * 0.72 + "px " + practiceFont;
        drawing.textAlign = "center";
        drawing.fillText(chars[charIndex], left + cell / 2, top + cell / 2);
      }
    }
    if (model) paintScannedModel(drawing, model, item, vertical);
  }
  drawing.restore();
  if (layout.overflow) warnings.push("漢字練習が裏面に収まりません。マスを小さくするか、練習回数や掲載する語句を減らしてください。");
}

const tracingFont = '"RuRiRu Font", "Segoe Print", cursive';

function spellingLines(drawing, text, widthAt) {
  const lines = [];
  const fits = candidate => drawing.measureText(candidate).width <= widthAt(lines.length);
  let line = "";
  for (const word of text.trim().split(/\s+/u)) {
    const candidate = line ? line + " " + word : word;
    if (fits(candidate)) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const letter of word) {
      if (line && !fits(line + letter)) {
        lines.push(line);
        line = "";
      }
      line += letter;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function drawTextPractice(drawing, descriptor, density, warnings, ctx, template) {
  const {widthMm, heightMm, row, cohort, practice, practiceAllCorrect, scoreDistribution} = descriptor;
  await globalThis.document?.fonts?.load('16px "RuRiRu Font"').catch(() => {});
  const landscape = widthMm > heightMm;
  const marginX = widthMm * (landscape ? .05 : .06);
  const marginY = widthMm * (landscape ? .035 : .055);
  const width = widthMm - marginX * 2;
  const titleSize = width * (landscape ? .0226 : .032);
  const metaSize = width * (landscape ? .0103 : .0145);
  const nameSize = width * (landscape ? .0127 : .018);
  const headingBottom = marginY + Math.max(titleSize + metaSize * 1.7, nameSize * 2.5) + width * (landscape ? .01 : .02);
  const rowStart = headingBottom + width * (landscape ? .012 : .022);
  const capacity = landscape ? 7 : 15;
  const gap = width * .007;
  const rowHeight = Math.min(width * .093, (heightMm - marginY - rowStart - gap * (capacity - 1)) / capacity);
  const workHeight = rowHeight - width * .0102;
  const detailsWidth = width * .105;
  const guideX = marginX + width * .119;
  const guideWidth = width * .881;
  const modelX = guideX + guideWidth * .012;
  const chart = scoreDistribution ? scoreDistributionBox(widthMm, heightMm) : null;
  const modelFont = workHeight * .51 + "px " + tracingFont;
  const numberSize = width * (landscape ? .0085 : .0112);
  const rateSize = width * (landscape ? .0076 : .0093);
  const questions = new Map(questionRegions(template).map(question => [question.id, question]));
  const classLabel = [cohort.school, /^\d+$/u.test(cohort.grade) ? cohort.grade + "年" : cohort.grade, cohort.name]
    .filter(Boolean).join("　");
  const pupil = [row.no == null ? "" : String(row.no).padStart(2, "0"), row.name].filter(Boolean).join(" ");
  let used = 0;
  let omitted = 0;
  const rowTop = index => rowStart + index * (rowHeight + gap) + width * .0045;
  const guideEnd = index => chart && rowTop(index) + workHeight + gap >= chart.y
    ? chart.x - gap * 2 : widthMm - marginX;

  function line(x1, y1, x2, y2, color, thickness, dash = []) {
    drawing.strokeStyle = color;
    drawing.lineWidth = thickness;
    drawing.setLineDash(dash);
    drawing.beginPath();
    drawing.moveTo(x1, y1);
    drawing.lineTo(x2, y2);
    drawing.stroke();
  }

  drawing.save();
  drawing.scale(density, density);
  drawing.textAlign = "left";
  drawing.textBaseline = "top";
  drawing.fillStyle = "#7A5520";
  drawing.font = "900 " + titleSize + "px " + printFont;
  drawing.fillText("個別練習プリント", marginX, marginY, width * .66);
  drawing.fillStyle = "#777";
  drawing.font = "800 " + metaSize + "px " + printFont;
  drawing.fillText((template.name || "テスト") + "　正答率が高い問題から復習します", marginX, marginY + titleSize * 1.24, width * .66);
  drawing.textAlign = "right";
  drawing.fillStyle = "#7A5520";
  drawing.font = "900 " + nameSize + "px " + printFont;
  drawing.fillText(classLabel, widthMm - marginX, headingBottom - nameSize * 2.75, width * .32);
  drawing.fillText(pupil, widthMm - marginX, headingBottom - nameSize * 1.52, width * .32);
  line(marginX, headingBottom, widthMm - marginX, headingBottom, "#FCCC8E", width * .0035);

  if (practiceAllCorrect) {
    drawing.textAlign = "center";
    drawing.font = "900 " + width * .023 + "px " + printFont;
    drawing.fillText("全問正解です。よくできました！", widthMm / 2, (rowStart + heightMm - marginY) / 2, width);
  }
  drawing.textAlign = "left";
  for (const {id, label, text, rate} of practice) {
    drawing.font = modelFont;
    const lines = spellingLines(drawing, text, index => guideEnd(used + index) - modelX - guideWidth * .023);
    if (lines.length > capacity - used) {
      omitted += 1;
      continue;
    }
    for (const [index, spelling] of lines.entries()) {
      const y = rowTop(used);
      const right = guideEnd(used);
      line(marginX, y + workHeight, right, y + workHeight, "#E6DDD6", width * .0012);
      line(marginX + detailsWidth, y, marginX + detailsWidth, y + workHeight, "#E6DDD6", width * .0012);
      drawing.textBaseline = "top";
      drawing.fillStyle = "#7A5520";
      drawing.font = "800 " + numberSize + "px " + printFont;
      drawing.fillText(index ? label + "（続）" : label, marginX, y + .6, detailsWidth * .94);
      if (!index) {
        await drawTextPracticePrompt(drawing, ctx, template, questions.get(id), {
          x: marginX, y: y + numberSize * 1.4, w: detailsWidth * .94, h: workHeight - numberSize * 1.4 - rateSize * 1.4,
        }, numberSize);
      }
      drawing.fillStyle = "#777";
      drawing.font = "800 " + rateSize + "px " + printFont;
      drawing.fillText("正答率 " + (rate == null ? "—" : Math.round(rate) + "%"), marginX,
        y + workHeight - rateSize * 1.18, detailsWidth * .94);

      for (const [position, dashed, baseline] of [[.1, false, false], [.34888, true, false], [.61, false, true], [.86857, false, false]]) {
        const lineY = y + workHeight * position;
        line(guideX, lineY, right, lineY, baseline ? "#E35B5B" : "#69BFE5",
          width * (baseline ? .0018 : .0014), dashed ? [width * .0042, width * .0028] : []);
      }
      drawing.fillStyle = "#969696";
      drawing.textBaseline = "alphabetic";
      drawing.font = modelFont;
      drawing.fillText(spelling, modelX, y + workHeight * .61);
      used += 1;
    }
  }
  if (chart) drawScoreDistribution(drawing, chart, scoreDistribution, scoreDistribution.scope);
  drawing.restore();
  if (omitted) warnings.push("書き直し課題の" + omitted + "問が裏面1ページに収まりませんでした。");
}

async function drawTextPracticePrompt(drawing, ctx, template, question, slot, size) {
  if (!question || slot.h <= 0) return;
  const prompt = String(question.practicePrompt ?? "").trim();
  if (prompt) {
    drawing.fillStyle = "#4A4A4A";
    const fontSize = Math.min(size, slot.h / 2.4);
    drawing.font = "800 " + fontSize + "px " + printFont;
    wrapLines(drawing, [prompt], slot.w).slice(0, 2).forEach((row, index) =>
      drawing.fillText(row, slot.x, slot.y + index * fontSize * 1.15, slot.w));
    return;
  }
  const source = practicePromptSource(template, question);
  if (!source) return;
  try {
    const crop = await ctx.media.crop(source.page, source.rect, {maxEdge: 360});
    const placement = fitImage(crop.width, crop.height, slot);
    drawing.drawImage(crop, slot.x, placement.y, placement.w, placement.h);
  } catch {
    // 指定範囲の画像を表示できない場合も、設問番号と手本を印字する。
  }
}

function selectedRegion(template, kind, id) {
  const regions = (template.regions ?? []).filter(region => region.kind === kind);
  return id ? regions.find(region => region.id === id) : regions[0];
}

async function drawRedo(ctx, drawing, canvas, descriptor, template, warnings, suppressOverflowWarnings) {
  const {row, cohort, widthMm, heightMm, redo} = descriptor;
  const right = widthMm - redoMargin;
  const contentWidth = right - redoMargin;
  const titleWidth = Math.min(31, contentWidth * .23);
  const headerGap = 3.5;
  const headingY = redoMargin + 3.3;
  const headingFont = "700 6.5px " + printFont;
  const instructionX = redoMargin + titleWidth + headerGap;
  const showInstruction = redo.placements.length > 0 || redo.omitted > 0;
  const instructionWidth = showInstruction ? Math.min(64, contentWidth * .36) : 0;
  const nameWidth = right - instructionX - instructionWidth - headerGap;
  const maxEdge = Math.max(canvas.width, canvas.height);
  drawing.save();

  async function drawOriginalCrop(region, {x, y, w, h, masks = [], preserve = [], relocatedAnswers = []}) {
    const page = template.pages[region.page];
    const crop = await ctx.media.crop(page, region, {maxEdge});
    try {
      drawing.drawImage(crop, x, y, w, h);
      if (!masks.length && !relocatedAnswers.length) return;
      const {mmWidth, mmHeight} = pageSize(page);
      const padX = redoMaskPaddingMm / mmWidth;
      const padY = redoMaskPaddingMm / mmHeight;
      const cropBounds = (part, paddingX = 0, paddingY = 0) => {
        if (part.page !== region.page) return null;
        const left = Math.max(region.x, part.x - paddingX);
        const top = Math.max(region.y, part.y - paddingY);
        const right = Math.min(region.x + region.w, part.x + part.w + paddingX);
        const bottom = Math.min(region.y + region.h, part.y + part.h + paddingY);
        return right > left && bottom > top ? {
          left: (left - region.x) * mmWidth, top: (top - region.y) * mmHeight,
          right: (right - region.x) * mmWidth, bottom: (bottom - region.y) * mmHeight,
        } : null;
      };
      function erase(boundsList) {
        if (!boundsList.length) return;
        drawing.save();
        drawing.fillStyle = "#fff";
        for (const bounds of boundsList) {
          drawing.fillRect(x + bounds.left, y + bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
        }
        drawing.restore();
      }

      // The original's printed stroke can extend past its registered rectangle.
      const excluded = masks.map(mask => cropBounds(mask, padX, padY)).filter(Boolean);
      erase(excluded);

      // A partly overlapping small question must not erase content from one already inside the major crop.
      for (const bounds of preserve.map(part => cropBounds(part)).filter(Boolean)) {
        const intersects = excluded.some(mask => bounds.left < mask.right && mask.left < bounds.right
          && bounds.top < mask.bottom && mask.top < bounds.bottom);
        if (!intersects) continue;
        const width = bounds.right - bounds.left;
        const height = bounds.bottom - bounds.top;
        drawing.drawImage(crop, bounds.left * crop.width / w, bounds.top * crop.height / h,
          width * crop.width / w, height * crop.height / h, x + bounds.left, y + bounds.top, width, height);
      }
      erase(relocatedAnswers.map(answer => cropBounds(answer, padX, padY)).filter(Boolean));
    } finally {
      crop.width = 1;
      crop.height = 1;
    }
  }

  try {
    drawing.scale(canvas.width / widthMm, canvas.height / heightMm);
    drawing.fillStyle = "#222c33";
    drawing.strokeStyle = "#c91e32";
    drawing.lineWidth = .36;
    drawing.textAlign = "left";
    drawing.textBaseline = "middle";
    drawing.font = headingFont;
    drawing.fillText("解き直し", redoMargin, headingY, titleWidth);
    if (showInstruction) {
      const squareSize = 5.5;
      const squareAndGap = squareSize + 1.5;
      drawing.strokeRect(instructionX, headingY - squareSize / 2, squareSize, squareSize);
      drawing.font = "4.8px " + printFont;
      drawing.fillText("に解き直しをしましょう", instructionX + squareAndGap, headingY, instructionWidth - squareAndGap);
    }
    drawing.textAlign = "right";
    drawing.font = headingFont;
    drawing.fillText(groupLabel(cohort, row), right, headingY, nameWidth);
    drawing.textAlign = "left";
    drawing.textBaseline = "top";
    drawing.font = "3.35px " + printFont;
    (redo.averages ?? []).slice(0, 2).forEach((line, index) =>
      drawing.fillText(line, redoMargin, 17 + index * 4, contentWidth));

    for (const placement of redo.placements) {
      const {problem, x, y, w, labelWidth = w, rateLines = [], answerOutlines = [], answerCrops = [],
        subquestionCrops = []} = placement;
      const labelY = y - redoLabelHeight - redoRateLineHeight * rateLines.length;
      const scale = placement.scale ?? 1;
      drawing.save();
      try {
        if (scale < 1) {
          drawing.translate(x, labelY);
          drawing.scale(scale, scale);
          drawing.translate(-x, -labelY);
          drawing.lineWidth /= scale;
        }
        drawing.font = "600 3.35px " + printFont;
        drawing.fillText(problem.label || "問題", x, labelY, labelWidth);
        drawing.font = "3.1px " + printFont;
        rateLines.forEach((line, index) =>
          drawing.fillText(line, x, labelY + redoLabelHeight + index * redoRateLineHeight, labelWidth));

        await drawOriginalCrop(problem, placement);
        for (const outline of answerOutlines) drawing.strokeRect(outline.x, outline.y, outline.w, outline.h);
        for (const small of subquestionCrops) {
          drawing.font = "600 3.1px " + printFont;
          drawing.fillText(small.label, small.x, small.y - redoLabelHeight, small.w);
          await drawOriginalCrop(small.region, small);
          for (const outline of small.answerOutlines) {
            drawing.strokeRect(small.x + outline.x, small.y + outline.y, outline.w, outline.h);
          }
        }
        for (const answer of answerCrops) {
          await drawOriginalCrop(answer.region, answer);
          drawing.strokeRect(answer.x, answer.y, answer.w, answer.h);
        }
      } finally {
        drawing.restore();
      }
    }
  } finally {
    drawing.restore();
  }
  if (!suppressOverflowWarnings && redo.oversized?.length) {
    warnings.push(redo.oversized.join("・") + "は裏面1ページの高さに収まりません。"
      + "「縦に収まらない大問も縮小して載せる」を選ぶか、用紙サイズ・向きを変えてください。");
  }
  if (!suppressOverflowWarnings && redo.noSpace?.length) {
    warnings.push(redo.noSpace.join("・") + "は裏面の残りのスペースに収まりません。"
      + "ほかの大問を対象から外すか、用紙サイズ・向きを変えてください。");
  }
  if (redo.reduced?.length) warnings.push(redo.reduced.join("・") + "は裏面に収まるよう縮小しました。");
  if (redo.missing) warnings.push("小問の問題範囲が未登録の設問が " + redo.missing + " 問あります。登録済みの範囲で解き直しを作成しました。");
}

export async function renderReturnPage(ctx, session, descriptor, options = {}) {
  const {widthMm, heightMm, row, cohort, pages} = descriptor;
  const density = Math.min(8, 3600 / Math.max(widthMm, heightMm));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(widthMm * density));
  canvas.height = Math.max(1, Math.round(heightMm * density));
  const drawing = canvas.getContext("2d", {alpha: false});
  drawing.fillStyle = "#fff";
  drawing.fillRect(0, 0, canvas.width, canvas.height);
  const warnings = [];

  if (descriptor.kind === "practice") {
    if (descriptor.practiceFormat === "text") await drawTextPractice(drawing, descriptor, density, warnings, ctx, session.template);
    else await drawPractice(drawing, descriptor, density, warnings, options, ctx, session.template);
  }
  if (descriptor.kind === "redo") {
    await drawRedo(ctx, drawing, canvas, descriptor, session.template, warnings, options.suppressRedoOverflowWarnings);
  }
  if (descriptor.kind !== "test") return {canvas, warnings};

  const template = session.template;
  const sources = await Promise.all(pages.map(index => ctx.media.canvas(row.pages[index], {
    maxEdge: Math.max(canvas.width, canvas.height),
  })));
  const placements = pagePlacements(canvas.width, canvas.height, sources);
  const model = options.model && selectedRegion(template, "model", options.modelRegionId);
  const stats = (options.correctRate || options.averages) && selectedRegion(template, "stats", options.statsRegionId);
  const marked = new Set(Object.values(row.grades ?? {}).map(grade => grade?.mark).filter(mark => resultMarks.has(mark)));
  const images = Object.fromEntries(await Promise.all([...marked].map(async mark => [mark, await loadMark(mark)])));

  for (const [sourceIndex, source] of sources.entries()) {
    const pageIndex = pages[sourceIndex];
    const placement = placements[sourceIndex];
    const annotationBounds = {x: placement.x, y: placement.y, width: placement.w, height: placement.h, legacyDensity: density};
    drawing.save();
    clipTo(drawing, placement);
    drawing.drawImage(source, placement.x, placement.y, placement.w, placement.h);
    const regions = (template.regions ?? []).filter(region => Number(region.page ?? 0) === pageIndex);
    for (const region of regions) {
      const rect = rectOnCanvas(placement, region);
      if (!hasArea(rect)) continue;
      if (region.kind === "answer") {
        const grade = row.grades?.[region.id];
        if (resultMarks.has(grade?.mark)) drawMark(drawing, grade.mark, images[grade.mark], rect);
        for (const note of grade?.notes ?? []) drawAnswerAnnotation(drawing, note, annotationBounds);
      } else if (region.kind === "score") {
        drawScore(drawing, rect, scoreForRegion(template, row, region).points, density);
      } else if (region === model) {
        const lines = modelAnswerLines(template, options.modelQuestionIds);
        if (lines.length && !drawRegionLines(drawing, rect, ["模範解答", ...lines], density, "#253c50")) {
          warnings.push("模範解答が印字欄に収まりません。設問を減らすか、印字欄を変更してください。");
        }
      } else if (region === stats) {
        const statistics = options.statisticsFor?.(cohort, stats) ?? returnStatistics(session, cohort, options.statsScope, stats);
        const lines = statisticsLines(template, region, statistics, options);
        if (!drawRegionLines(drawing, rect, lines, density, "#253c50")) {
          warnings.push("統計が印字欄に収まりません。印字項目・用紙サイズ・印字欄を調整してください。");
        }
      }
    }
    drawing.restore();
    source.width = 1;
    source.height = 1;
  }
  return {canvas, warnings};
}

function fileSafeName(name) {
  return String(name || "テスト").replace(/[<>:"/\\|?*\u0000-\u001f]/gu, " ").trim() || "テスト";
}

async function jpegFrom(canvas) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.94));
  if (!blob) throw new Error("答案ページをPDFに変換できませんでした。");
  return new Uint8Array(await blob.arrayBuffer());
}

function returnPageLabel(page) {
  if (page.kind === "practice") return page.practiceFormat === "text" ? "書き直し課題・裏面" : "漢字練習・裏面";
  if (page.kind === "redo") return "解き直し・裏面";
  if (page.kind === "blank") return "白紙";
  if (page.pages.length === 2) return page.pages.map(index => index + 1).join("・") + "ページ（2 in 1）";
  return "原本 " + (page.pages[0] + 1) + "ページ";
}

function groupLabel(cohort, row) {
  return [cohort.name, row.no == null ? "" : row.no + "番", row.name].filter(Boolean).join("　");
}

function numberLabel(value) {
  return String(Number(value.toFixed(1)));
}

function snapshotOptions(options, session) {
  const stats = new Map();
  const captured = {
    ...options,
    redoSectionIds: [...options.redoSectionIds],
    suppressRedoOverflowWarnings: true,
    studentKeys: new Set(options.studentKeys),
    modelQuestionIds: new Set(options.modelQuestionIds),
    excludedPracticeByStudent: new Map([...options.excludedPracticeByStudent].map(([key, ids]) => [key, new Set(ids)])),
  };
  captured.statisticsFor = (cohort, region) => {
    const key = captured.statsScope === "grade"
      ? String(cohort.grade || session.grade || cohort.classId)
      : cohort.classId;
    if (!stats.has(key)) stats.set(key, returnStatistics(session, cohort, captured.statsScope, region));
    return stats.get(key);
  };
  return captured;
}

export function renderIndividual(ctx, sessionId) {
  const {root, state, el, sidebar, sidebarHeading} = ctx;
  const session = state.sessions.find(item => item.id === sessionId);
  const action = (label, onclick, attrs = {}) => el("button", {type: "button", onclick, ...attrs}, label);
  const field = (label, input) => el("label", {class: "field"}, el("span", {}, label), input);
  const backToList = action("戻る", () => ctx.go("individual"), {class: "return-menu-back"});
  const navigation = sidebarHeading ? null : el("div", {class: "return-menu-navigation"}, backToList);
  if (sidebarHeading) sidebarHeading.prepend(backToList);
  const info = el("p", {class: "return-output-info", role: "status", hidden: true});
  const header = el("header", {class: "return-titlebar"},
    el("div", {class: "return-titlebar-heading"}, el("h1", {}, "個票出力"),
      session ? el("p", {class: "return-test-name", title: session.name}, session.name) : null),
    sidebar ? null : navigation);
  if (sidebar) sidebar.replaceChildren(...(navigation ? [navigation] : []));
  root.append(header);
  if (!session) {
    root.append(el("p", {class: "notice", role: "status"}, "採点データが見つかりません。"));
    return;
  }

  const {template} = session;
  const eligible = completeStudents(session);
  if (!eligible.length) {
    root.append(el("section", {class: "panel stack"},
      el("h2", {}, "採点済みの答案がありません"),
      el("p", {class: "muted"}, "答案の確認と全設問の採点が完了した児童を選択できます。")));
    return;
  }

  root.classList.add("return-detail");
  const modelQuestions = questionRegions(template).filter(question => String(question.answer ?? "").trim());
  const modelRegions = (template.regions ?? []).filter(region => region.kind === "model");
  const statsRegions = (template.regions ?? []).filter(region => region.kind === "stats");
  const textPractice = template.answerRegistrationMode === "text";
  const redoSections = redoSectionChoices(template);
  const canRedo = redoSections.length > 0;
  const paperSettings = new Map([["duplex", suggestedPaperSettings(template.pages, "duplex")]]);
  const classes = (session.cohorts ?? []).filter(cohort => eligible.some(student => student.cohort === cohort));
  const options = {
    layout: "duplex", ...paperSettings.get("duplex"), statsScope: "class",
    redoSectionIds: new Set(redoSections.map(section => section.id)),
    practiceDirection: "vertical", practiceModels: new Map(),
    studentKeys: new Set(eligible.map(student => student.key)),
    modelQuestionIds: new Set(modelQuestions.map(question => question.id)),
    excludedPracticeByStudent: new Map(),
  };
  const originalRedoOrder = redoSections.map(section => section.id);
  let redoOrder = "accuracy";
  let redoPriorityIds = [...originalRedoOrder];
  let priorityDrag = null;
  let plan = [];
  let viewIndex = 0;
  let viewRevision = 0;
  let busy = false;
  const pagesByStudent = new Map();
  const studentButtons = new Map();

  const studentList = el("div", {class: "return-checklist", "data-alpha-return-students": ""});
  const modelList = el("div", {class: "return-checklist"},
    modelQuestions.map(question => checkChoice(
      (question.label || "設問") + "　" + question.answer, true,
      checked => {
        if (checked) options.modelQuestionIds.add(question.id);
        else options.modelQuestionIds.delete(question.id);
        refresh(Number(modelRegions.find(region => region.id === options.modelRegionId)?.page ?? modelRegions[0]?.page ?? 0));
      })));
  const notice = el("p", {class: "notice", role: "status", hidden: true});
  const progress = el("p", {class: "muted", role: "status", hidden: true});
  const omittedNotice = el("p", {class: "return-omitted", role: "status", hidden: true, tabindex: 0,
    "data-alpha-return-omitted": ""});
  const frame = el("div", {class: "return-stage"});
  const currentStudent = el("strong", {});
  const studentSummary = el("summary", {}, "プレビューする児童　", currentStudent);
  const previewStudentList = el("div", {class: "return-student-options", role: "group", "aria-label": "プレビューする児童"});
  const studentPicker = el("details", {class: "return-student-picker", "data-alpha-return-student-picker": ""},
    studentSummary, previewStudentList);
  const pageNav = el("div", {class: "return-page-nav toolbar", role: "group", "aria-label": "プレビューするページ"});
  const downloadButton = action("返却用PDFを保存", exportPdf, {class: "primary return-save-pdf", disabled: true});
  header.append(el("div", {class: "return-titlebar-actions"}, info, downloadButton));
  const previewNavigation = el("div", {class: "return-preview-navigation", hidden: true}, studentPicker, pageNav);
  const practiceChoices = el("details", {class: "return-practice-choices", hidden: true},
    el("summary", {}, "この児童の練習に載せる語句"));
  const practiceList = el("div", {class: "return-checklist"});
  practiceChoices.append(practiceList);
  const classChoice = selectControl([["", "すべてのクラス"], ...classes.map(cohort => [cohort.classId, cohort.name])],
    value => {
      options.classId = value;
      renderStudents();
      refresh();
    });
  const layoutChoices = [["duplex", "原本順・両面"], ["two-up", "2 in 1・片面"]];
  if (canRedo) layoutChoices.push(["redo", "解き直し付き"]);
  const layoutChoice = buttonChoices("答案の配置", layoutChoices, "data-alpha-return-layout", value => {
    if (options.layout === value) return;
    if (!paperSettings.has(value)) paperSettings.set(value, suggestedPaperSettings(template.pages, value));
    Object.assign(options, {layout: value}, paperSettings.get(value));
    refresh(null, value === "redo");
  });
  const paperChoice = buttonChoices("用紙サイズ", returnPapers.map(size => [size, size]),
    "data-alpha-return-paper", value => changePaperSetting("paper", value), true);
  const orientationChoice = buttonChoices("用紙の向き", [["portrait", "縦"], ["landscape", "横"]],
    "data-alpha-return-orientation", value => changePaperSetting("orientation", value), true);
  const duplexPair = checkChoice("奇数ページの末尾に白紙を入れて児童ごとに表裏をそろえる", false, value => {
    options.pairDuplex = value;
    refresh();
  });
  const partialChoice = checkChoice("△の設問も練習に含める", false, value => {
    options.includePartial = value;
    refresh(null, true);
  });
  const statsScopeOptions = [["class", "クラス"], ["grade", "同じ実施回の同学年"]];
  const distributionChoice = textPractice ? checkChoice("得点分布票を付ける", false, value => {
    options.scoreDistribution = value;
    refresh(null, true);
  }, {"data-alpha-score-distribution": ""}) : null;
  const distributionScope = textPractice ? selectControl(statsScopeOptions, value => {
    options.statsScope = value;
    refresh(null, true);
  }, {"data-alpha-score-distribution-scope": ""}) : null;
  const distributionScopeField = distributionScope && field("得点分布の集計範囲", distributionScope);
  const practiceControls = el("div", {class: "return-setting-details", hidden: true}, partialChoice,
    distributionChoice, distributionScopeField,
    textPractice ? null : field("書字方向", selectControl([["vertical", "縦書き"], ["horizontal", "横書き"]], value => {
      options.practiceDirection = value;
      refresh(null, true);
    })),
    textPractice ? null : field("マスの大きさ（mm）", practiceNumber("practiceCellMm", 5, 24, 0.5)),
    textPractice ? null : field("語句ごとの練習回数", practiceNumber("practiceRepetitions", 1, 20, 1)),
    textPractice ? null : el("p", {class: "muted"}, "練習回数に手本は含まれません。"));
  const modelChoice = modelRegions.length && modelQuestions.length
    ? regionChoice(modelRegions, value => {
      options.modelRegionId = value;
      refresh(Number(modelRegions.find(region => region.id === value)?.page ?? 0));
    })
    : null;
  const statsChoice = statsRegions.length
    ? regionChoice(statsRegions, value => {
      options.statsRegionId = value;
      refresh(Number(statsRegions.find(region => region.id === value)?.page ?? 0));
    })
    : null;
  const statsScope = selectControl(statsScopeOptions, value => {
    options.statsScope = value;
    refresh(Number(statsRegions.find(region => region.id === options.statsRegionId)?.page ?? statsRegions[0]?.page ?? 0));
  });
  const redoScope = selectControl(statsScopeOptions, value => {
    options.statsScope = value;
    refresh(null, true);
  });
  const redoSectionChoice = buttonChoices("解き直しの対象とする大問",
    redoSections.map(({id, label}) => [id, label]), "data-alpha-redo-section",
    id => selectRedoSection(id, !options.redoSectionIds.has(id)));
  const accuracyTab = redoModeTab("accuracy", "正答率の高い順");
  const priorityTab = redoModeTab("priority", "優先順位順");
  const redoOrderTabs = el("div", {class: "return-redo-tabs", role: "tablist", "aria-label": "解き直しの選定方法"},
    accuracyTab, priorityTab);
  const accuracySettings = redoModePanel("accuracy", redoSectionChoice);
  const priorityRows = new Map(redoSections.map(section => [section.id, priorityRow(section)]));
  const priorityList = el("ol", {class: "return-redo-priority-list", role: "list", "aria-label": "大問の優先順位"},
    redoPriorityIds.map(id => priorityRows.get(id).tile));
  const resetPriority = action("優先順位をリセット", () => setPriorityOrder([...originalRedoOrder]));
  const prioritySettings = redoModePanel("priority",
    el("p", {class: "muted"}, "上の大問を優先します。右端のつまみや矢印で並べ替えられます。"),
    priorityList,
    el("div", {class: "toolbar"}, resetPriority));
  const redoColumns = buttonChoices("解き直し面の列数", [["auto", "自動"], ["2", "2列"], ["3", "3列"]],
    "data-alpha-redo-columns", value => changePaperSetting("redoColumns", value === "auto" ? undefined : Number(value), true));
  const redoSelection = el("div", {class: "return-redo-tabset"}, redoOrderTabs,
    el("div", {class: "return-setting-details return-redo-tab-body"},
      accuracySettings, prioritySettings,
      el("div", {class: "toolbar"},
        action("全大問を選択", () => selectRedoSections(true)),
        action("全大問を解除", () => selectRedoSections(false)))));
  const redoSettings = el("div", {class: "return-setting-details"},
    redoColumns, redoSelection,
    checkChoice("縦に収まらない大問も縮小して載せる", false, value => {
      options.redoFitOversized = value;
      refresh(null, true);
    }, {"data-alpha-redo-fit": ""}),
    checkChoice("△の小問も解き直しに含める", false, value => {
      options.redoIncludePartial = value;
      refresh(null, true);
    }, {"data-alpha-redo-partial": ""}),
    field("解き直しの正答率の範囲", redoScope),
    backStatistic("クラス平均を載せる", "class-average", "redoClassAverage"),
    backStatistic("学年平均を載せる", "grade-average", "redoGradeAverage"),
    backStatistic("掲載する小問の正答率を載せる", "correct-rate", "redoCorrectRate"));
  const redoHint = el("p", {class: "muted"}, "解き直しは裏面1ページに番号順で載せます。2列・3列では、左の列から順に読みます。");
  const practiceChoice = checkChoice(textPractice ? "書き直し課題を裏面に付ける" : "漢字練習を裏面に付ける", false, value => {
    options.practice = value;
    refresh(null, value);
  }, textPractice ? {"data-alpha-practice-back": "text"} : {});
  const optionsForm = el("aside", {class: "panel return-settings"},
    el("section", {class: "return-setting"},
      el("h2", {}, "用紙と面付け"),
      template.pages.length > 1 || canRedo ? layoutChoice : null,
      paperChoice, orientationChoice,
      canRedo ? redoSettings : null,
      canRedo ? redoHint : null,
      template.pages.length > 2 ? duplexPair : null),
    el("section", {class: "return-setting"},
      el("h2", {}, "返却する児童"),
      classes.length > 1 ? field("クラス", classChoice) : null,
      el("div", {class: "toolbar"}, action("すべて選択", () => changeAll(true)), action("すべて解除", () => changeAll(false))),
      studentList),
    el("section", {class: "return-setting"},
      el("h2", {}, "答案への印字"),
      modelChoice ? checkChoice("模範解答を載せる", false, value => {
        options.model = value;
        refresh(value ? Number(modelRegions.find(region => region.id === options.modelRegionId)?.page ?? modelRegions[0].page ?? 0) : null);
      }) : null,
      modelChoice ? el("div", {class: "return-setting-details", dataset: {returnModel: ""}},
        field("模範解答の印字欄", modelChoice),
        el("details", {}, el("summary", {}, "掲載する設問"), modelList)) : null,
      statsChoice ? checkChoice("設問別正答率を載せる", false, value => {
        options.correctRate = value;
        refresh(value ? Number(statsRegions.find(region => region.id === options.statsRegionId)?.page ?? statsRegions[0].page ?? 0) : null);
      }) : null,
      statsChoice ? checkChoice("観点別平均点を載せる", false, value => {
        options.averages = value;
        refresh(value ? Number(statsRegions.find(region => region.id === options.statsRegionId)?.page ?? statsRegions[0].page ?? 0) : null);
      }) : null,
      statsChoice ? el("div", {class: "return-setting-details", dataset: {returnStats: ""}},
        field("統計の範囲", statsScope), field("統計の印字欄", statsChoice)) : null,
      !modelChoice && !statsChoice ? el("p", {class: "muted"}, "この原本には、模範解答や統計を印字できる欄がありません。") : null),
    template.pages.length <= 2 ? el("section", {class: "return-setting"},
      el("h2", {}, textPractice ? "個別の書き直し課題" : "個別の漢字練習"),
      practiceChoice,
      practiceControls) : null);
  const preview = el("section", {class: "panel return-preview"},
    el("div", {class: "return-preview-heading"}, el("h2", {}, "返却PDFプレビュー"), previewNavigation),
    omittedNotice, practiceChoices, notice, progress, frame);
  if (sidebar) {
    sidebar.append(optionsForm);
    root.append(preview);
  } else {
    root.append(el("div", {class: "return-workspace"}, optionsForm, preview));
  }
  const modelDetails = optionsForm.querySelector("[data-return-model]");
  const statsDetails = optionsForm.querySelector("[data-return-stats]");

  function checkChoice(name, checked, change, attrs = {}) {
    return el("label", {class: "return-choice"},
      el("input", {type: "checkbox", checked, onchange: event => change(event.target.checked), ...attrs}),
      el("span", {}, name));
  }

  function backStatistic(label, type, key) {
    return checkChoice(label, false, value => {
      options[key] = value;
      refresh(null, true);
    }, {"data-alpha-redo-stat": type});
  }

  function selectControl(choices, change, attrs = {}) {
    return el("select", {onchange: event => change(event.target.value), ...attrs},
      choices.map(([value, label]) => el("option", {value}, label)));
  }

  function buttonChoices(label, choices, attribute, change, inline = false) {
    return el("div", {class: inline ? "field return-field-inline" : "field"}, el("span", {}, label),
      el("div", {class: "return-option-buttons", role: "group", "aria-label": label},
        choices.map(([value, text]) => action(text, () => change(value), {value, [attribute]: value}))));
  }

  function showChoiceState(control, selected, disabled = false) {
    for (const button of control.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", selected.has(button.value));
      button.disabled = disabled;
    }
  }

  function changePaperSetting(key, value, showBack = false) {
    if (options[key] === value) return;
    options[key] = value;
    paperSettings.get(options.layout)[key] = value;
    refresh(null, showBack);
  }

  function redoModeTab(mode, text) {
    function showMode(next) {
      if (redoOrder !== next) {
        redoOrder = next;
        refresh(null, true);
      }
      (next === "accuracy" ? accuracyTab : priorityTab).focus({preventScroll: true});
    }
    return action(text, () => showMode(mode), {
      id: "alpha-redo-order-" + mode, role: "tab", "data-alpha-redo-order": mode,
      "aria-controls": "alpha-redo-order-" + mode + "-panel",
      onkeydown(event) {
        const {key} = event;
        if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(key)) return;
        event.preventDefault();
        showMode(key === "Home" ? "accuracy" : key === "End" ? "priority"
          : mode === "accuracy" ? "priority" : "accuracy");
      },
    });
  }

  function redoModePanel(mode, ...content) {
    const tabId = "alpha-redo-order-" + mode;
    return el("div", {id: tabId + "-panel", role: "tabpanel", "aria-labelledby": tabId,
      class: "return-setting-details"}, ...content);
  }

  function priorityRow({id, label}) {
    const selected = el("input", {type: "checkbox", onchange: event => selectRedoSection(id, event.target.checked)});
    const up = action("↑", () => movePriority(id, redoPriorityIds.indexOf(id) - 1), {
      "aria-label": label + "を一つ上へ", "data-alpha-redo-priority-move": "up",
    });
    const down = action("↓", () => movePriority(id, redoPriorityIds.indexOf(id) + 1), {
      "aria-label": label + "を一つ下へ", "data-alpha-redo-priority-move": "down",
    });
    const handle = action("⠿", null, {
      class: "return-redo-priority-handle", "aria-label": label + "を並べ替え",
      "data-alpha-redo-priority-handle": id,
      onpointerdown(event) {
        if (event.button !== 0 || priorityDrag) return;
        priorityDrag = {id, tile, pointerId: event.pointerId, startY: event.clientY};
        handle.setPointerCapture(event.pointerId);
      },
      onpointermove: updatePriorityDrag,
      onpointerup: event => finishPriorityDrag(event, true),
      onpointercancel: event => finishPriorityDrag(event, false),
      onlostpointercapture: event => finishPriorityDrag(event, false),
      onkeydown(event) {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        movePriority(id, redoPriorityIds.indexOf(id) + (event.key === "ArrowUp" ? -1 : 1));
      },
    });
    const tile = el("li", {class: "return-redo-priority-tile", "data-alpha-redo-priority-tile": id},
      el("label", {class: "return-choice"}, selected, el("span", {}, label)),
      el("div", {class: "return-redo-priority-actions"}, up, down, handle));
    return {tile, selected, up, down, handle};
  }

  function updatePriorityDrag(event) {
    const drag = priorityDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.started && Math.abs(event.clientY - drag.startY) < 5) return;
    drag.started = true;
    drag.tile.classList.add("is-dragging");
    drag.target?.removeAttribute("data-drop-side");
    const hit = priorityList.ownerDocument.elementFromPoint(event.clientX, event.clientY)
      ?.closest("[data-alpha-redo-priority-tile]");
    drag.target = hit && hit !== drag.tile && priorityList.contains(hit) ? hit : null;
    if (!drag.target) return;
    const bounds = drag.target.getBoundingClientRect();
    drag.after = event.clientY >= bounds.top + bounds.height / 2;
    drag.target.dataset.dropSide = drag.after ? "after" : "before";
  }

  function finishPriorityDrag(event, drop) {
    const drag = priorityDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drop) updatePriorityDrag(event);
    priorityDrag = null;
    drag.tile.classList.remove("is-dragging");
    drag.target?.removeAttribute("data-drop-side");
    if (!drop || !drag.target) return;
    const from = redoPriorityIds.indexOf(drag.id);
    const target = redoPriorityIds.indexOf(drag.target.dataset.alphaRedoPriorityTile);
    const insertion = target + Number(drag.after);
    movePriority(drag.id, insertion - Number(from < insertion));
  }

  function movePriority(id, index) {
    const from = redoPriorityIds.indexOf(id);
    if (from === index || index < 0 || index >= redoPriorityIds.length) return;
    const next = [...redoPriorityIds];
    next.splice(from, 1);
    next.splice(index, 0, id);
    setPriorityOrder(next);
  }

  function setPriorityOrder(next) {
    const focused = priorityList.ownerDocument.activeElement;
    const tile = focused?.closest("[data-alpha-redo-priority-tile]");
    redoPriorityIds = next;
    priorityList.replaceChildren(...next.map(id => priorityRows.get(id).tile));
    refresh(null, true);
    if (priorityList.contains(tile)) {
      const control = focused.disabled ? priorityRows.get(tile.dataset.alphaRedoPriorityTile).handle : focused;
      control.focus({preventScroll: true});
    }
  }

  function selectRedoSection(id, selected) {
    if (selected) options.redoSectionIds.add(id);
    else options.redoSectionIds.delete(id);
    refresh(null, true);
  }

  function selectRedoSections(selected) {
    options.redoSectionIds = new Set(selected ? originalRedoOrder : []);
    refresh(null, true);
  }

  function practiceNumber(key, min, max, step) {
    return el("input", {type: "number", min, max, step, placeholder: "自動", onchange: ({target}) => {
      if (!target.validity.valid) {
        ctx.message(min + "〜" + max + "の範囲で入力してください。" + (step === 1 ? "整数で指定できます。" : "0.5 mm刻みで指定できます。"), true);
        target.value = options[key] ?? "";
        return;
      }
      options[key] = target.value === "" ? undefined : target.valueAsNumber;
      refresh(null, true);
    }});
  }

  function regionChoice(regions, change) {
    return selectControl(regions.map((region, index) => [
      region.id, "原本 " + (Number(region.page ?? 0) + 1) + "ページ　" + (region.label || "印字欄 " + (index + 1)),
    ]), change);
  }

  function displayedStudents() {
    return eligible.filter(student => !options.classId || student.cohort.classId === options.classId);
  }

  function renderStudents() {
    studentList.replaceChildren(...displayedStudents().map(({row, cohort, key}) => checkChoice(
      options.classId ? groupLabel({}, row) : groupLabel(cohort, row),
      options.studentKeys.has(key), checked => {
        if (checked) options.studentKeys.add(key);
        else options.studentKeys.delete(key);
        refresh();
      })));
  }

  function changeAll(value) {
    for (const {key} of displayedStudents()) {
      if (value) options.studentKeys.add(key);
      else options.studentKeys.delete(key);
    }
    renderStudents();
    refresh();
  }

  function refresh(sourcePage = null, showPractice = false) {
    const previous = plan[viewIndex];
    plan = makeReturnPlan(session, {...options, redoPriorityIds: redoOrder === "priority" ? redoPriorityIds : []});
    rebuildPreviewStudents();
    const studentPages = pagesByStudent.get(previous?.key) ?? pagesByStudent.values().next().value ?? [];
    const settingsPage = studentPages.find(index =>
      showPractice ? plan[index].side === 2 : sourcePage != null && plan[index].pages.includes(sourcePage));
    const previousSide = studentPages.find(index => plan[index].side === previous?.side);
    viewIndex = settingsPage ?? previousSide ?? studentPages[0] ?? 0;
    const redoMode = options.layout === "redo";
    showChoiceState(layoutChoice, new Set([options.layout]), Boolean(options.practice));
    showChoiceState(paperChoice, new Set([options.paper]));
    showChoiceState(orientationChoice, new Set([options.orientation]));
    showChoiceState(redoColumns, new Set([String(options.redoColumns ?? "auto")]));
    showChoiceState(redoSectionChoice, options.redoSectionIds);
    const usePriority = redoOrder === "priority";
    accuracyTab.setAttribute("aria-selected", !usePriority);
    accuracyTab.tabIndex = usePriority ? -1 : 0;
    priorityTab.setAttribute("aria-selected", usePriority);
    priorityTab.tabIndex = usePriority ? 0 : -1;
    accuracySettings.hidden = usePriority;
    prioritySettings.hidden = !usePriority;
    resetPriority.disabled = redoPriorityIds.every((id, index) => id === originalRedoOrder[index]);
    redoPriorityIds.forEach((id, index) => {
      const {selected, up, down} = priorityRows.get(id);
      selected.checked = options.redoSectionIds.has(id);
      up.disabled = index === 0;
      down.disabled = index === redoPriorityIds.length - 1;
    });
    redoSettings.hidden = !redoMode;
    redoHint.hidden = !redoMode;
    redoScope.value = options.statsScope;
    statsScope.value = options.statsScope;
    if (distributionScope) {
      distributionScope.value = options.statsScope;
      distributionScopeField.hidden = !options.scoreDistribution;
    }
    practiceChoice.querySelector("input").disabled = redoMode;
    duplexPair.hidden = options.layout !== "duplex";
    practiceControls.hidden = !options.practice;
    if (modelDetails) modelDetails.hidden = !options.model;
    if (statsDetails) statsDetails.hidden = !options.correctRate && !options.averages;
    void renderPreview();
  }

  function rebuildPreviewStudents() {
    pagesByStudent.clear();
    studentButtons.clear();
    for (const [index, {key}] of plan.entries()) {
      if (!pagesByStudent.has(key)) pagesByStudent.set(key, []);
      pagesByStudent.get(key).push(index);
    }
    for (const [key, pages] of pagesByStudent) {
      const {cohort, row} = plan[pages[0]];
      const button = action(groupLabel(cohort, row), () => {
        const selectedSide = plan[viewIndex]?.side;
        const sameSide = pages.find(index => plan[index].side === selectedSide);
        studentPicker.open = false;
        studentSummary.focus({preventScroll: true});
        move(sameSide ?? pages[0]);
      }, {"data-alpha-return-student": key});
      studentButtons.set(key, button);
    }
    previewStudentList.replaceChildren(...studentButtons.values());
  }

  function renderPreviewNavigation(page) {
    previewNavigation.hidden = !page;
    studentPicker.hidden = !page;
    pageNav.hidden = !page;
    if (!page) {
      studentPicker.open = false;
      pageNav.replaceChildren();
      return;
    }

    currentStudent.textContent = groupLabel(page.cohort, page.row);
    studentSummary.title = currentStudent.textContent;
    for (const [key, button] of studentButtons) button.setAttribute("aria-pressed", String(key === page.key));
    const focusedPageButton = pageNav.contains(pageNav.ownerDocument.activeElement);
    const buttons = pagesByStudent.get(page.key).map(index => {
      const {side} = plan[index];
      return action(side + "ページ目", () => move(index), {
        "data-alpha-return-side": side, "aria-pressed": String(index === viewIndex),
        title: returnPageLabel(plan[index]),
      });
    });
    pageNav.replaceChildren(...buttons);
    if (focusedPageButton) buttons.find(button => button.getAttribute("aria-pressed") === "true").focus({preventScroll: true});
  }

  function move(index) {
    if (!plan[index] || viewIndex === index) return;
    viewIndex = index;
    void renderPreview();
  }

  function renderPracticeOptions(page) {
    const terms = options.practice && page
      ? practiceItems(template, page.row, {includePartial: options.includePartial}) : [];
    practiceChoices.hidden = !terms.length;
    if (!terms.length) return;
    const excluded = options.excludedPracticeByStudent.get(page.key) ?? new Set();
    practiceList.replaceChildren(...terms.map(item => checkChoice(item.label + "　" + item.text, !excluded.has(item.id), checked => {
      if (checked) excluded.delete(item.id);
      else excluded.add(item.id);
      options.excludedPracticeByStudent.set(page.key, excluded);
      refresh(null, true);
    })));
  }

  function paintNotice(messages) {
    notice.hidden = !messages.length;
    notice.textContent = messages.join(" ");
  }

  async function renderPreview() {
    const revision = ++viewRevision;
    const page = plan[viewIndex];
    const prior = frame.querySelector("canvas");
    if (prior) {
      prior.width = 1;
      prior.height = 1;
    }
    renderPreviewNavigation(page);
    downloadButton.disabled = !page || busy;
    paintNotice([]);
    const omitted = page?.redo?.omittedQuestions ?? [];
    const omittedText = omitted.length ? "収まらなかった問題：" + omitted.join("、") : "";
    omittedNotice.hidden = !omittedText;
    omittedNotice.textContent = omittedText;
    omittedNotice.title = omittedText;
    renderPracticeOptions(page);
    info.hidden = false;
    if (!page) {
      info.textContent = "出力する児童を選択してください。";
      frame.replaceChildren();
      return;
    }

    info.textContent = "出力 " + pagesByStudent.size + "人・全" + plan.length + "ページ　"
      + numberLabel(page.widthMm) + " × " + numberLabel(page.heightMm) + " mm";
    frame.replaceChildren(el("p", {class: "muted"}, "プレビューを作成しています…"));
    try {
      const {canvas, warnings} = await renderReturnPage(ctx, session, page, snapshotOptions(options, session));
      if (revision !== viewRevision || !preview.isConnected) {
        canvas.width = 1;
        canvas.height = 1;
        return;
      }
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", groupLabel(page.cohort, page.row) + "　" + returnPageLabel(page));
      frame.replaceChildren(canvas);
      paintNotice(warnings);
    } catch (error) {
      if (revision !== viewRevision || !preview.isConnected) return;
      frame.replaceChildren();
      paintNotice([error.message || "プレビューを作成できませんでした。"]);
    }
  }

  async function exportPdf() {
    if (busy || !plan.length) return;
    const sheets = plan.slice();
    const settings = snapshotOptions(options, session);
    busy = true;
    downloadButton.disabled = true;
    progress.hidden = false;
    const warnings = new Set();
    try {
      const images = [];
      for (const [index, page] of sheets.entries()) {
        progress.textContent = "PDFを作成中　" + (index + 1) + " / " + sheets.length + "ページ";
        const {widthMm, heightMm} = page;
        if (page.kind === "blank") {
          images.push({widthMm, heightMm});
          continue;
        }
        const {canvas, warnings: pageWarnings} = await renderReturnPage(ctx, session, page, settings);
        for (const warning of pageWarnings) warnings.add(warning);
        try {
          const jpeg = await jpegFrom(canvas);
          images.push({widthMm, heightMm, width: canvas.width, height: canvas.height, jpeg});
        } finally {
          canvas.width = 1;
          canvas.height = 1;
        }
      }
      const pdf = buildReturnPdf(images);
      ctx.download(pdf, fileSafeName(session.name) + " 返却用.pdf", "application/pdf");
      const withOmissions = sheets.filter(page => page.redo?.omittedQuestions?.length).length;
      progress.textContent = ["返却用PDFを保存しました。",
        withOmissions ? "解き直しに未掲載の問題がある児童 " + withOmissions + "人。" : "",
        ...warnings].filter(Boolean).join(" ");
    } catch (error) {
      progress.textContent = "";
      progress.hidden = true;
      ctx.message(error.message || "返却用PDFを作成できませんでした。", true);
    } finally {
      busy = false;
      downloadButton.disabled = !plan.length;
    }
  }

  renderStudents();
  refresh();
}
