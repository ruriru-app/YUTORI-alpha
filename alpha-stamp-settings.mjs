export const annotationStampMaxLength = 120;

const settingsKey = 'yutori-alpha-annotation-stamps-v1';

function stampText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length <= annotationStampMaxLength ? text : '';
}

export function loadAnnotationStamps() {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(settingsKey) ?? 'null');
    return Array.isArray(stored) ? stored.map(stampText).filter(Boolean) : [];
  } catch { return []; }
}

export function saveAnnotationStamps(stamps) {
  if (!Array.isArray(stamps)) return false;
  const values = stamps.map(stampText);
  if (values.some((text) => !text)) return false;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    storage.setItem(settingsKey, JSON.stringify(values));
    return true;
  } catch { return false; }
}
