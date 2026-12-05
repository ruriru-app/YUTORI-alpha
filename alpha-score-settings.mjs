const scopeChoice = scope => scope == null || scope === "" || scope === "all" ? "all" : String(scope);
const pageIndex = page => Number(page ?? 0);
const criterionChoice = region => region.criterion ?? "";
const scoreLabel = region => region.label || (region.criterion ? region.criterion + "の得点" : "合計点");

function templateCriteria(template) {
  return [...new Set([...(template.criterionOptions ?? template.criteria ?? []), ...template.regions
    .filter(region => region.kind === "answer").map(region => region.criterion)].filter(Boolean))];
}

function pageCaption(template, index) {
  const side = template.pages.length === 2 ? ["（表）", "（裏）"][index] ?? "" : "";
  return `${index + 1}ページ目${side}`;
}

function uniqueIndex(items, id) {
  if (typeof id !== "string" || !id) return -1;
  const index = items.findIndex(item => item.id === id);
  return index === items.findLastIndex(item => item.id === id) ? index : -1;
}

function matchingScoreIndex(original, recorded, region) {
  const index = uniqueIndex(original.regions, region.id);
  return original.regions[index]?.kind === "score" && uniqueIndex(recorded.regions, region.id) >= 0 ? index : -1;
}

export function updateSessionScoreScopes(session, edits) {
  const { template } = session;
  let changed = false;
  const regions = template.regions.map((region, index) => {
    const edit = edits.get(index);
    if (region.kind !== "score" || !edit) return region;

    const scope = edit.scope === "all" ? "all" :
      /^[0-9]+$/u.test(edit.scope) && Number(edit.scope) < template.pages.length ? Number(edit.scope) : undefined;
    const scopeChanged = scope !== undefined && scopeChoice(scope) !== scopeChoice(region.scope);
    const criterionChanged = typeof edit.criterion === "string" && edit.criterion !== criterionChoice(region);
    if (!scopeChanged && !criterionChanged) return region;

    changed = true;
    return { ...region, ...(scopeChanged ? { scope } : {}), ...(criterionChanged ? { criterion: edit.criterion } : {}) };
  });
  return changed ? { ...session, template: { ...template, regions } } : session;
}

export function prepareOriginalScoreScopes(original, recorded, corrected) {
  const changes = [];
  let skipped = 0;
  if (!original?.id || original.id !== recorded.id) return {original, changes, skipped};

  const editedNow = corrected !== recorded;
  const regions = original.regions.slice();
  const criteria = new Set(templateCriteria(original));
  for (const [index, region] of corrected.regions.entries()) {
    if (region.kind !== "score") continue;
    const before = recorded.regions[index];
    const scope = scopeChoice(region.scope);
    const criterion = criterionChoice(region);
    const copyScope = !editedNow || scope !== scopeChoice(before.scope);
    const copyCriterion = !editedNow || criterion !== criterionChoice(before);
    if (!copyScope && !copyCriterion) continue;

    const targetIndex = matchingScoreIndex(original, recorded, region);
    if (targetIndex < 0) {
      skipped += 1;
      continue;
    }
    const target = original.regions[targetIndex];
    const edit = {};
    if (copyScope) {
      const id = recorded.pages[Number(scope)]?.id;
      const mapped = scope === "all" ? "all" :
        uniqueIndex(recorded.pages, id) >= 0 ? uniqueIndex(original.pages, id) : -1;
      if (mapped === -1) skipped += 1;
      else if (scopeChoice(mapped) !== scopeChoice(target.scope)) {
        edit.scope = mapped;
        changes.push({target, label: "集計するページ", value: mapped === "all" ? "全ページ" : pageCaption(original, mapped)});
      }
    }
    if (copyCriterion && criterion !== criterionChoice(target)) {
      if (criterion && !criteria.has(criterion)) skipped += 1;
      else {
        edit.criterion = criterion;
        changes.push({target, label: "集計する観点", value: criterion || "全観点"});
      }
    }
    if (Object.keys(edit).length) regions[targetIndex] = {...target, ...edit};
  }
  return {original: changes.length ? {...original, regions} : original, changes, skipped};
}

export function renderScoreScopeSettings(ctx, {sessionId, from}) {
  const {root, sidebar, el, state, go, message} = ctx;
  const session = state.sessions.find(item => item.id === sessionId);
  const returnToRecord = () => from === "individual" ? go("individual", {sessionId}) : go("grading");
  const back = el("button", {type: "button", onclick: returnToRecord},
    from === "individual" ? "個票に戻る" : "採点一覧に戻る");
  (sidebar ?? root).append(el("div", {class: "panel toolbar"}, back));
  const boxes = session?.template.regions.map((region, index) => ({region, index}))
    .filter(({region}) => region.kind === "score")
    .sort((a, b) => pageIndex(a.region.page) - pageIndex(b.region.page)) ?? [];
  if (!boxes.length) {
    root.append(el("section", {class: "panel"}, el("h1", {}, "得点欄の集計を修正"),
      el("p", {}, "この採点記録には得点を印字する欄が登録されていません。")));
    return;
  }

  const {template} = session;
  const original = state.templates[uniqueIndex(state.templates, template.id)];
  const canSync = original && boxes.some(({region}) => matchingScoreIndex(original, template, region) >= 0);
  const propagate = el("input", {type: "checkbox", "data-alpha-sync-score-original": "", disabled: !canSync});
  const preview = el("div", {class: "stack", "aria-live": "polite", "data-alpha-score-sync-preview": "", hidden: Boolean(canSync)});
  if (!canSync) preview.append(el("p", {class: "muted"}, "元の原本または対応する得点欄が見つかりません。"));
  const pageOptions = [["all", "全ページ"], ...template.pages.map((_, index) => [String(index), pageCaption(template, index)])];
  const criteria = templateCriteria(template);
  const controls = [];
  const optionSelect = (attrs, items, value) => {
    const control = el("select", attrs, items.map(([key, label]) => el("option", {value: key}, label)));
    control.value = items.some(([key]) => key === value) ? value : items[0][0];
    return control;
  };

  const rows = boxes.map(({region, index}) => {
    const page = pageCaption(template, pageIndex(region.page));
    const label = scoreLabel(region);
    const boxCriteria = [["", "全観点"], ...[...new Set([...criteria, region.criterion].filter(Boolean))]
      .map(criterion => [criterion, criterion])];
    const scope = optionSelect({"data-alpha-score-page": "", "aria-label": page + " " + label + "の集計するページ"},
      pageOptions, scopeChoice(region.scope));
    const criterion = optionSelect({"data-alpha-score-criterion": "", "aria-label": page + " " + label + "の集計する観点"},
      boxCriteria, region.criterion ?? "");
    controls.push({index, scope, criterion});
    return el("tr", {"data-alpha-score-region": region.id ?? String(index)},
      el("td", {}, page), el("th", {scope: "row"}, label), el("td", {}, scope), el("td", {}, criterion));
  });
  const table = el("div", {class: "table-wrap"}, el("table", {"aria-label": "得点欄の集計設定"},
    el("thead", {}, el("tr", {}, ["印字するページ", "得点欄", "集計するページ", "集計する観点"]
      .map(label => el("th", {scope: "col"}, label)))), el("tbody", {}, rows)));
  const save = el("button", {type: "submit", class: "primary", "data-alpha-save-score-scope": ""}, "集計設定を保存");
  const editedRecord = () => updateSessionScoreScopes(session, new Map(controls.map(({index, scope, criterion}) =>
    [index, {scope: scope.value, criterion: criterion.value}])));
  const skippedText = count => `原本に対応する得点欄・ページ・観点を確認できない項目が${count}件あります。`;
  function showSyncPreview() {
    if (!canSync) return;
    preview.hidden = !propagate.checked;
    if (!propagate.checked) return;
    const {changes, skipped} = prepareOriginalScoreScopes(original, template, editedRecord().template);
    preview.replaceChildren(el("p", {class: "muted"}, changes.length ?
      "次にこの原本から採点を始めると、以下の設定が使われます。" : "原本に反映する変更はありません。"),
    ...changes.map(({target, label, value}) => el("p", {class: "muted"},
      `${pageCaption(original, pageIndex(target.page))} ${scoreLabel(target)}　${label} → ${value}`)),
    ...(skipped ? [el("p", {class: "muted"}, skippedText(skipped))] : []));
  }
  const form = el("form", {class: "panel stack", onchange: showSyncPreview, onsubmit: async event => {
    event.preventDefault();
    if (save.disabled) return;
    const updated = editedRecord();
    const sync = canSync && propagate.checked ? prepareOriginalScoreScopes(original, template, updated.template) : null;
    const originalEdit = sync?.changes.length ? {original, nextOriginal: sync.original} : undefined;
    if (updated === session && !originalEdit) {
      message(sync?.skipped ? skippedText(sync.skipped) : "集計設定に変更はありません。");
      return;
    }
    save.disabled = back.disabled = true;
    try {
      await ctx.commitSessionChange(session, updated, originalEdit);
      const saved = originalEdit ? "得点欄の集計設定を原本にも反映しました。" : "得点欄の集計設定を保存しました。";
      message(saved + (sync?.skipped ? skippedText(sync.skipped) : ""));
      if (root.isConnected) returnToRecord();
    } catch (error) {
      message("集計設定を保存できませんでした。" + (error.message ?? ""), true);
    } finally {
      save.disabled = back.disabled = false;
    }
  }},
  el("p", {}, "得点欄ごとに、合計するページと観点を選びます。保存すると、この採点記録の個票に反映されます。"),
  table, el("label", {class: "toolbar"}, propagate, "原本にも反映する"),
  preview, el("div", {class: "toolbar"}, save));
  root.append(el("header", {class: "page-heading"}, el("div", {}, el("h1", {}, "得点欄の集計を修正"),
    el("p", {class: "muted"}, session.name + " · " + session.cohorts.map(cohort => cohort.name).join("・")))), form);
}
