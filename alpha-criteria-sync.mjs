import { questionRegions } from "./alpha-grading.mjs";

const criterion = region => region.criterion ?? "";

function answersById(template) {
  const matches = new Map();
  for (const answer of questionRegions(template)) {
    if (typeof answer.id !== "string" || !answer.id) continue;
    matches.set(answer.id, matches.has(answer.id) ? null : answer);
  }
  return matches;
}

export function planOriginalCriteria(original, session) {
  const {template} = session;
  const changes = [];
  let missing = 0;
  if (!original?.id || template.id !== original.id) return {updated: session, changes, missing, unassigned: 0};

  const source = answersById(original);
  const recorded = answersById(template);
  let ordinal = 0;
  const regions = template.regions.map(region => {
    if (region.kind !== "answer") return region;
    ordinal += 1;
    const fromOriginal = source.get(region.id);
    if (!fromOriginal || recorded.get(region.id) !== region) {
      missing += 1;
      return region;
    }
    const from = criterion(region);
    const to = criterion(fromOriginal);
    if (from === to) return region;
    changes.push({label: region.label || "設問" + ordinal, from, to});
    return {...region, criterion: to};
  });
  if (!changes.length) return {updated: session, changes, missing, unassigned: 0};

  const assigned = regions.filter(region => region.kind === "answer").map(criterion);
  const used = new Set(assigned.filter(Boolean));
  const unassigned = used.size ? assigned.filter(value => !value).length : 0;
  const order = new Set([...(original.criterionOptions ?? original.criteria ?? []), ...(template.criteria ?? []), ...used]);
  const criteria = [...order].filter(value => used.has(value));
  const updated = unassigned ? session : {...session, template: {...template, regions, criteria}};
  return {updated, changes, missing, unassigned};
}

export function renderCriteriaSync(ctx, {templateId}, formatCreated) {
  const {root, sidebar, state, el, go, message} = ctx;
  const originals = state.templates.filter(template => template.id === templateId);
  const original = originals.length === 1 ? originals[0] : null;
  const linked = state.sessions.filter(session => session.template.id === templateId).toReversed();
  (sidebar ?? root).append(el("div", {class: "panel toolbar"},
    el("button", {type: "button", onclick: () => go("templates")}, "原本一覧に戻る")));
  if (!original || !linked.length) {
    root.append(el("section", {class: "panel"}, el("h1", {}, "採点記録に観点を反映"),
      el("p", {}, "この原本を使った採点記録が見つかりません。")));
    return;
  }

  const selections = [];
  let saving = false;
  const save = el("button", {type: "submit", class: "primary", disabled: true,
    "data-alpha-save-original-criteria": ""}, "選んだ採点記録に反映");
  const updateSave = () => { save.disabled = saving || !selections.some(({input}) => input.checked); };
  const records = linked.map(session => {
    const {updated, changes, missing, unassigned} = planOriginalCriteria(original, session);
    const input = el("input", {type: "checkbox", "data-alpha-criteria-session": session.id,
      disabled: updated === session, onchange: updateSave});
    selections.push({session, updated, input});
    const classes = session.cohorts.map(cohort => [cohort.school, cohort.grade, cohort.name]
      .filter(Boolean).join(" ")).join("・");
    const created = formatCreated(session.createdAt);
    const viewName = [session.name, classes, created?.label].filter(Boolean).join(" · ");
    return el("section", {class: "panel stack"},
      el("label", {class: "toolbar"}, input, el("strong", {}, viewName),
        el("span", {class: "muted"}, session.finished ? "採点済み" : "採点中")),
      changes.length ? el("details", {}, el("summary", {}, `${changes.length}問の変更を確認`),
        el("ul", {}, changes.map(({label, from, to}) => el("li", {},
          `${label}　${from || "未設定"} → ${to || "未設定"}`)))) : el("p", {class: "muted"}, "変更する観点はありません。"),
      missing ? el("p", {class: "muted"}, `原本と照合できない設問が${missing}問あります。その設問は元の観点で集計します。`) : null,
      unassigned ? el("p", {class: "notice"}, `反映後に観点が未設定の設問が${unassigned}問残ります。原本の観点を揃えてから反映してください。`) : null);
  });

  const form = el("form", {class: "stack", onsubmit: async event => {
    event.preventDefault();
    if (save.disabled) return;
    const changes = new Map(selections.filter(({input}) => input.checked && !input.disabled)
      .map(({session, updated}) => [session, updated]));
    if (!changes.size) return;
    saving = true;
    updateSave();
    try {
      await ctx.commitSessionChanges(changes, {original});
      message(`${changes.size}件の採点記録に観点を反映しました。`);
      if (root.isConnected) go("criteriaSync", {templateId});
    } catch (error) {
      message("観点を反映できませんでした。" + (error.message ?? ""), true);
    } finally {
      saving = false;
      updateSave();
    }
  }}, records, el("div", {class: "toolbar"}, save));

  root.append(el("header", {class: "page-heading"}, el("div", {}, el("h1", {}, "採点記録に観点を反映"),
    el("p", {class: "muted"}, original.name))),
  el("p", {class: "muted"}, "反映する採点記録を選んでください。保存済みの点数で観点別に集計し直します。"), form);
}
