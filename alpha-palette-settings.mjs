const settingsKey = 'yutori-alpha-palette-settings-v1';
const positionKey = 'yutori-alpha-palette-position-v1';

export const paletteSettingFields = [
  { key: 'position', label: '表示位置', fallback: 'top-right', options: [
    ['top-right', '右上'], ['top-left', '左上'], ['bottom-right', '右下'], ['bottom-left', '左下'],
  ] },
  { key: 'size', label: '大きさ', fallback: 'medium', options: [['small', '小'], ['medium', '標準'], ['large', '大']] },
  { key: 'direction', label: '表示方向', fallback: 'horizontal', options: [['horizontal', '横'], ['vertical', '縦']] },
];

function normalizeSettings(settings) {
  return Object.fromEntries(paletteSettingFields.map(({ key, fallback, options }) => {
    const value = settings?.[key];
    return [key, options.some(([choice]) => choice === value) ? value : fallback];
  }));
}

function readStored(key) {
  try { return JSON.parse(globalThis.localStorage?.getItem(key) ?? 'null'); }
  catch { return null; }
}

export function loadPaletteSettings() {
  return normalizeSettings(readStored(settingsKey));
}

export function savePaletteSettings(settings, { resetPosition = false } = {}) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    storage.setItem(settingsKey, JSON.stringify(normalizeSettings(settings)));
    if (resetPosition) storage.removeItem(positionKey);
    return true;
  } catch { return false; }
}

export function loadPalettePosition() {
  const saved = readStored(positionKey);
  if (!Number.isFinite(saved?.left) || !Number.isFinite(saved?.top)) return null;
  return { left: saved.left, top: saved.top };
}

export function savePalettePosition({ left, top }) {
  if (!Number.isFinite(left) || !Number.isFinite(top)) return;
  try { globalThis.localStorage?.setItem(positionKey, JSON.stringify({ left, top })); }
  catch { /* The palette can still be moved until the page closes. */ }
}
