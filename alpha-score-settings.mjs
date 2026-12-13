export function scoreScopePageIndex(scope) {
  if (!/^\d+$/u.test(String(scope))) return null;
  const index = Number(scope);
  return Number.isSafeInteger(index) ? index : null;
}

function uniqueIndex(items, id, identify = item => item.id) {
  if (typeof id !== "string" || !id) return -1;
  const index = items.findIndex(item => identify(item) === id);
  return index === items.findLastIndex(item => identify(item) === id) ? index : -1;
}

const scopePageId = page => page?.scoreScopePageId ?? page?.id;

function scopeReference(template, scope) {
  if (scope == null || scope === "" || scope === "all") return null;
  const pageId = scopePageId(template.pages[scoreScopePageIndex(scope)]);
  return uniqueIndex(template.pages, pageId, scopePageId) >= 0 ? pageId : undefined;
}

function scoreSettingEdits(original, edited) {
  const edits = new Map();
  for (const box of edited.regions) {
    if (box.kind !== "score" || uniqueIndex(edited.regions, box.id) < 0) continue;
    const previous = original.regions[uniqueIndex(original.regions, box.id)];
    if (previous?.kind !== "score") continue;
    const scope = scopeReference(edited, box.scope);
    const criterion = box.criterion ?? "";
    const edit = {};
    if (scope !== undefined && scope !== scopeReference(original, previous.scope)) edit.scope = scope;
    if (criterion !== (previous.criterion ?? "")) edit.criterion = criterion;
    if (Object.keys(edit).length) edits.set(box.id, edit);
  }
  return edits;
}

export function planOriginalScoreSettings(original, edited, sessions) {
  const edits = scoreSettingEdits(original, edited);
  if (!edits.size) return { sessions, skipped: 0 };
  let updated;
  let skipped = 0;
  sessions.forEach((session, sessionIndex) => {
    const { template } = session;
    if (template.id !== original.id) return;
    const criteria = new Set(template.regions.filter(region => region.kind === "answer").map(region => region.criterion));
    let regions;
    for (const [id, edit] of edits) {
      const index = uniqueIndex(template.regions, id);
      const box = template.regions[index];
      if (box?.kind !== "score") {
        skipped += Object.keys(edit).length;
        continue;
      }
      const changes = {};
      if (Object.hasOwn(edit, "scope") && edit.scope !== scopeReference(template, box.scope)) {
        const page = edit.scope === null ? "all" : uniqueIndex(template.pages, edit.scope, scopePageId);
        if (page === -1) skipped += 1;
        else changes.scope = page;
      }
      if (Object.hasOwn(edit, "criterion") && edit.criterion !== (box.criterion ?? "")) {
        if (edit.criterion && !criteria.has(edit.criterion)) skipped += 1;
        else changes.criterion = edit.criterion;
      }
      if (Object.keys(changes).length) {
        regions ??= template.regions.slice();
        regions[index] = { ...box, ...changes };
      }
    }
    if (regions) {
      updated ??= sessions.slice();
      updated[sessionIndex] = { ...session, template: { ...template, regions } };
    }
  });
  return { sessions: updated ?? sessions, skipped };
}
