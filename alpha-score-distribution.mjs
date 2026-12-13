import "./assets/yutori-score-distribution.js";

export const {buildDistribution} = globalThis.YutoriScoreDistribution;

const cardWidth = 156;
const cardHeight = 100;
const textColor = "#292724";
const secondaryColor = "#77716b";
const font = '"Yu Gothic", Meiryo, sans-serif';

export function scoreDistributionBox(widthMm, heightMm) {
  const landscape = widthMm > heightMm;
  const w = Math.min(widthMm * .3, 63);
  const h = w * cardHeight / cardWidth;
  return {
    x: widthMm * (landscape ? .95 : .94) - w,
    y: heightMm * (landscape ? .943 : .954) - h,
    w,
    h,
  };
}

function scoreLabel(value) {
  return Number.isFinite(value) ? String(Number(value.toPrecision(12))) : "—";
}

function text(drawing, value, x, y, {align = "left", size = 8, color = textColor, maxWidth = cardWidth} = {}) {
  drawing.fillStyle = color;
  drawing.font = size + "px " + font;
  drawing.textAlign = align;
  drawing.fillText(value, x, y, maxWidth);
}

function line(drawing, x1, y1, x2, y2, color, width) {
  drawing.strokeStyle = color;
  drawing.lineWidth = width;
  drawing.beginPath();
  drawing.moveTo(x1, y1);
  drawing.lineTo(x2, y2);
  drawing.stroke();
}

function drawDistributionPlot(drawing, distribution) {
  const {bins, ownBin, ownScore, maximum} = distribution;
  const left = 14;
  const plotWidth = 127;
  const plotHeight = 26;
  const baseline = 42;
  const peak = Math.max(1, ...bins.map(bin => bin.count));

  text(drawing, "人", 0, 8);
  for (const count of new Set([0, Math.ceil(peak / 2), peak])) {
    const y = baseline - count / peak * plotHeight;
    line(drawing, left, y, left + plotWidth, y, "#ded9d2", 1);
    text(drawing, String(count), 11, y + 2.5, {align: "right", maxWidth: 11});
  }

  bins.forEach((bin, index) => {
    const height = bin.count / peak * plotHeight;
    drawing.fillStyle = index === ownBin ? "#FCCC8E" : "#a7a29b";
    drawing.fillRect(left + index * plotWidth / 10 + 1, baseline - height, 10.7, height);
  });

  if (Number.isFinite(maximum)) {
    text(drawing, "0", left, 53);
    text(drawing, scoreLabel(maximum / 2), left + plotWidth / 2, 53, {align: "center"});
    text(drawing, scoreLabel(maximum) + "点", left + plotWidth, 53, {align: "right"});
  }

  if (Number.isFinite(ownScore) && Number.isFinite(maximum) && maximum > 0) {
    const x = left + ownScore / maximum * plotWidth;
    line(drawing, x, 13, x, baseline, textColor, 1.2);
    drawing.fillStyle = textColor;
    drawing.beginPath();
    drawing.arc(x, 13, 1.6, 0, 2 * Math.PI);
    drawing.fill();
  }
}

export function drawScoreDistribution(drawing, box, distribution, scope = "class") {
  drawing.save();
  drawing.translate(box.x, box.y);
  drawing.scale(box.w / cardWidth, box.h / cardHeight);
  drawing.setLineDash([]);
  drawing.textBaseline = "alphabetic";
  drawing.fillStyle = "#fff";
  drawing.fillRect(0, 0, cardWidth, cardHeight);
  drawing.strokeStyle = "#b6afa6";
  drawing.lineWidth = .6;
  drawing.strokeRect(.3, .3, cardWidth - .6, cardHeight - .6);

  const population = (scope === "grade" ? "学年" : "クラス") + "・" + distribution.count + "人";
  const average = Number.isFinite(distribution.average) ? Math.round(distribution.average * 10) / 10 : null;
  text(drawing, "得点分布", 5, 13, {size: 9.4});
  text(drawing, population, 151, 13, {size: 7.5, align: "right", color: secondaryColor, maxWidth: 81});
  text(drawing, "あなた " + scoreLabel(distribution.ownScore) + "点", 5, 25, {maxWidth: 72});
  text(drawing, "平均 " + scoreLabel(average) + "点", 151, 25, {align: "right", color: secondaryColor, maxWidth: 72});
  if (!distribution.count) text(drawing, "採点完了データなし", 5, 34, {size: 7.5, color: secondaryColor});

  drawing.save();
  drawing.translate(5, distribution.count ? 30 : 38);
  drawDistributionPlot(drawing, distribution);
  drawing.restore();
  text(drawing, "棒：人数　線：あなた", 5, 96, {size: 7, color: secondaryColor});
  drawing.restore();
}
