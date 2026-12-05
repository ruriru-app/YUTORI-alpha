const scopeChoice = scope => scope == null || scope === "" || scope === "all" ? "all" : String(scope);
const pageIndex = page => Number(page ?? 0);

export function updateSessionScoreScopes(session, edits) {
  const { template } = session;
  let changed = false;
  const regions = template.regions.map((region, index) => {
    const edit = edits.get(index);
    if (region.kind !== "score" || !edit) return region;

    const scope = edit.scope === "all" ? "all" :
      /^[0-9]+$/u.test(edit.scope) && Number(edit.scope) < template.pages.length ? Number(edit.scope) : undefined;
    const scopeChanged = scope !== undefined && scopeChoice(scope) !== scopeChoice(region.scope);
    const criterionChanged = typeof edit.criterion === "string" && edit.criterion !== (region.criterion ?? "");
    if (!scopeChanged && !criterionChanged) return region;

    changed = true;
    return { ...region, ...(scopeChanged ? { scope } : {}), ...(criterionChanged ? { criterion: edit.criterion } : {}) };
  });
  return changed ? { ...session, template: { ...template, regions } } : session;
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
  const pageCaption = index => {
    const side = template.pages.length === 2 ? ["（表）", "（裏）"][index] ?? "" : "";
    return `${index + 1}ページ目${side}`;
  };
  const pageOptions = [["all", "全ページ"], ...template.pages.map((_, index) => [String(index), pageCaption(index)])];
  const criteria = [...new Set([...(template.criteria ?? []), ...template.regions
    .filter(region => region.kind === "answer").map(region => region.criterion)].filter(Boolean))];
  const controls = [];
  const optionSelect = (attrs, items, value) => {
    const control = el("select", attrs, items.map(([key, label]) => el("option", {value: key}, label)));
    control.value = items.some(([key]) => key === value) ? value : items[0][0];
    return control;
  };

  const rows = boxes.map(({region, index}) => {
    const page = pageCaption(pageIndex(region.page));
    const label = region.label || (region.criterion ? region.criterion + "の得点" : "合計点");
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
  const form = el("form", {class: "panel stack", onsubmit: async event => {
    event.preventDefault();
    if (save.disabled) return;
    const edits = new Map(controls.map(({index, scope, criterion}) => [index, {scope: scope.value, criterion: criterion.value}]));
    const updated = updateSessionScoreScopes(session, edits);
    if (updated === session) {
      message("集計設定に変更はありません。");
      return;
    }
    save.disabled = back.disabled = true;
    try {
      await ctx.commitSessionChange(session, updated);
      message("得点欄の集計設定を保存しました。");
      if (root.isConnected) returnToRecord();
    } catch (error) {
      message("集計設定を保存できませんでした。" + (error.message ?? ""), true);
    } finally {
      save.disabled = back.disabled = false;
    }
  }},
  el("p", {}, "得点欄ごとに、合計するページと観点を選びます。保存すると、この採点記録の個票に反映されます。"),
  table, el("div", {class: "toolbar"}, save));
  root.append(el("header", {class: "page-heading"}, el("div", {}, el("h1", {}, "得点欄の集計を修正"),
    el("p", {class: "muted"}, session.name + " · " + session.cohorts.map(cohort => cohort.name).join("・")))), form);
}
