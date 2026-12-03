const lineInk = "#cc1028";
const textInk = "#ad0718";
const textFont = '"Yu Gothic", "Hiragino Kaku Gothic ProN", Meiryo, sans-serif';
const lineWeights = {thin: 0.0017, medium: 0.0028, thick: 0.0043};
const textSizes = {small: 0.014, medium: 0.018, large: 0.024};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function noteTextAnchor(placement, note) {
  const right = Number(note.x) > 0.72;
  const fraction = right ? Number(note.x) : 1 - Number(note.x);
  return {align: right ? "right" : "left", bottom: Number(note.y) > 0.94, width: fraction * placement.w};
}

function waveTo(drawing, x, y, x2, y2, scale) {
  const dx = x2 - x;
  const dy = y2 - y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length === 0) return;

  const count = clamp(Math.round(length / (scale * 0.022)), 1, 128) * 8;
  const amplitude = Math.min(scale * 0.0033, length / 4);
  for (let step = 1; step < count; step++) {
    const fraction = step / count;
    const offset = Math.sin(step * Math.PI / 4) * amplitude;
    drawing.lineTo(x + dx * fraction - dy / length * offset, y + dy * fraction + dx / length * offset);
  }
}

function drawLine(drawing, note, bounds, scale, legacyDensity) {
  const x = bounds.x + Number(note.x) * bounds.width;
  const y = bounds.y + Number(note.y) * bounds.height;
  const x2 = bounds.x + Number(note.x2) * bounds.width;
  const y2 = bounds.y + Number(note.y2) * bounds.height;
  if (![x, y, x2, y2].every(Number.isFinite)) return;

  const weight = Object.hasOwn(lineWeights, note.thickness) ? lineWeights[note.thickness] : lineWeights.medium;
  const legacy = !Object.hasOwn(note, "style") && !Object.hasOwn(note, "thickness");
  drawing.lineWidth = legacy && legacyDensity > 0 ? Math.max(1, 0.35 * legacyDensity) : scale * weight;
  drawing.strokeStyle = lineInk;
  drawing.lineCap = "round";
  drawing.lineJoin = "round";
  drawing.setLineDash(note.style === "dashed" ? [scale * 0.012, scale * 0.008] : []);
  drawing.beginPath();
  drawing.moveTo(x, y);
  if (note.style === "wave") waveTo(drawing, x, y, x2, y2, scale);
  drawing.lineTo(x2, y2);
  drawing.stroke();
}

function withEllipsis(drawing, line, width) {
  const characters = [...line];
  while (characters.length && drawing.measureText(characters.join("") + "…").width > width) characters.pop();
  return characters.join("") + "…";
}

function wrapComment(drawing, text, width, maxLines) {
  const lines = [];
  let line = "";
  for (const character of text.replace(/\r\n?/gu, "\n")) {
    if (character !== "\n" && (!line || drawing.measureText(line + character).width <= width)) {
      line += character;
      continue;
    }
    lines.push(line);
    if (lines.length === maxLines) {
      lines[maxLines - 1] = withEllipsis(drawing, line, width);
      return lines;
    }
    line = character === "\n" ? "" : character;
  }
  return [...lines, line];
}

function drawComment(drawing, note, bounds, scale, legacyDensity) {
  const {x, y, width, height} = bounds;
  const noteX = x + Number(note.x) * width;
  const noteY = y + Number(note.y) * height;
  const text = String(note.text ?? "").trim();
  if (!text || ![noteX, noteY].every(Number.isFinite)) return;

  const size = Object.hasOwn(textSizes, note.size) ? textSizes[note.size] : textSizes.medium;
  const legacy = !Object.hasOwn(note, "size") && !Object.hasOwn(note, "box");
  const fontSize = legacy && legacyDensity > 0 ? Math.min(scale * 0.03, 2.6 * legacyDensity) : scale * size;
  const boxed = note.box === true;
  const margin = fontSize * 0.2;
  const padding = boxed ? fontSize * 0.35 : 0;
  const lineHeight = fontSize * 1.24;
  const anchor = noteTextAnchor({w: width}, note);
  const right = anchor.align === "right";
  const anchorX = clamp(noteX, x + margin, x + width - margin);
  const available = right ? anchorX - x - margin : x + width - margin - anchorX;
  const maxTextWidth = Math.min(available - 2 * padding, legacy ? width : width * 0.64);
  if (maxTextWidth <= 0) return;

  drawing.font = `600 ${fontSize}px ${textFont}`;
  const maxLines = Math.max(1, Math.floor((height - 2 * margin - 2 * padding) / lineHeight));
  const lines = wrapComment(drawing, text, maxTextWidth, maxLines);
  const blockWidth = Math.max(...lines.map((line) => drawing.measureText(line).width)) + padding * 2;
  const blockHeight = lines.length * lineHeight + padding * 2;
  const top = clamp(anchor.bottom ? noteY - blockHeight : noteY, y + margin, y + height - margin - blockHeight);
  if (boxed) {
    const left = right ? anchorX - blockWidth : anchorX;
    drawing.fillStyle = "rgba(255, 255, 255, 0.94)";
    drawing.strokeStyle = textInk;
    drawing.lineWidth = scale * lineWeights.thin;
    drawing.setLineDash([]);
    drawing.fillRect(left, top, blockWidth, blockHeight);
    drawing.strokeRect(left, top, blockWidth, blockHeight);
  }
  drawing.fillStyle = textInk;
  drawing.textBaseline = "top";
  drawing.textAlign = anchor.align;
  const leftOrRight = right ? anchorX - padding : anchorX + padding;
  lines.forEach((line, index) => drawing.fillText(line, leftOrRight, top + padding + index * lineHeight));
}

export function drawAnswerAnnotation(drawing, note, {x = 0, y = 0, width, height, legacyDensity}) {
  const scale = Math.min(width, height);
  if (!Number.isFinite(scale) || scale <= 0 || ![x, y, width, height].every(Number.isFinite)) return;
  if (note?.kind !== "line" && note?.kind !== "text") return;

  drawing.save();
  try {
    drawing.beginPath();
    drawing.rect(x, y, width, height);
    drawing.clip();
    const bounds = {x, y, width, height};
    if (note.kind === "line") drawLine(drawing, note, bounds, scale, legacyDensity);
    else drawComment(drawing, note, bounds, scale, legacyDensity);
  } finally {
    drawing.restore();
  }
}
