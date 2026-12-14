import { getStroke } from "perfect-freehand";
import type { Pt } from "./glyphs/index.js";

const WORK_SIZE = 16;

/**
 * Ink dynamics. The pen slows down in tight curves (two-thirds power law):
 *   v = K * k^(-1/3), clamped to [V_MIN, V_MAX]
 * where k is curvature in font units. Slower means slightly more pressure,
 * faster slightly less. The effect is deliberately subtle.
 */
const K = 1;
const V_MIN = 0.55;
const V_MAX = 2.0;
const PRESSURE_MID = 0.5;
const PRESSURE_SWING = 0.12;
const THINNING = 0.4;

export interface InkStyle {
  /** Pen diameter in PDF points. */
  size: number;
  color: string;
  /** Points per font unit, so curvature is measured in font units at any size. */
  unit: number;
}

/**
 * Fill one pen stroke given its centerline in page coordinates.
 * Single points and very short strokes become round dots.
 */
export function drawInkStroke(doc: PDFKit.PDFDocument, line: Pt[], style: InkStyle): void {
  if (line.length === 0) return;
  if (line.length === 1 || polylineLength(line) < style.size * 0.3) {
    const c = line[Math.floor(line.length / 2)];
    doc.circle(c.x, c.y, style.size * 0.62).fill(style.color);
    return;
  }
  const pressure = pressures(line, style.unit);
  // perfect-freehand has absolute distance thresholds, so work at a fixed
  // pen size and scale the outline back; this keeps the look size-independent.
  const k = WORK_SIZE / style.size;
  const outline = getStroke(
    line.map((p, i) => [p.x * k, p.y * k, pressure[i]]),
    {
      size: WORK_SIZE,
      thinning: THINNING,
      smoothing: 0.5,
      streamline: 0,
      simulatePressure: false,
      last: true,
    },
  );
  fillOutline(doc, outline.map(([x, y]) => [x / k, y / k]), style.color);
}

/** Pressure at each point from the curvature-derived pen speed. */
export function pressures(line: Pt[], unit: number): number[] {
  const n = line.length;
  const curv = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) curv[i] = menger(line[i - 1], line[i], line[i + 1]) * unit;
  if (n > 2) {
    curv[0] = curv[1];
    curv[n - 1] = curv[n - 2];
  }
  const speed = smooth(
    curv.map((c) => clamp(K * Math.pow(Math.max(c, 1e-9), -1 / 3), V_MIN, V_MAX)),
    2,
  );
  return speed.map((v) => {
    const slow = 1 - (v - V_MIN) / (V_MAX - V_MIN); // 1 = slowest
    return PRESSURE_MID + PRESSURE_SWING * (2 * slow - 1);
  });
}

/** Curvature through three points: 1 / circumradius. */
function menger(a: Pt, b: Pt, c: Pt): number {
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const ca = Math.hypot(a.x - c.x, a.y - c.y);
  const denom = ab * bc * ca;
  if (denom < 1e-12) return 0;
  const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return (2 * Math.abs(cross)) / denom;
}

function smooth(v: number[], radius: number): number[] {
  return v.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(v.length - 1, i + radius); j++) {
      sum += v[j];
      count++;
    }
    return sum / count;
  });
}

function fillOutline(doc: PDFKit.PDFDocument, outline: number[][], color: string): void {
  if (outline.length < 3) return;
  const n = outline.length;
  const [x0, y0] = outline[0];
  const [x1, y1] = outline[1];
  doc.moveTo((x0 + x1) / 2, (y0 + y1) / 2);
  for (let i = 1; i <= n; i++) {
    const [ax, ay] = outline[i % n];
    const [bx, by] = outline[(i + 1) % n];
    doc.quadraticCurveTo(ax, ay, (ax + bx) / 2, (ay + by) / 2);
  }
  doc.closePath().fill(color, "non-zero");
}

function polylineLength(line: Pt[]): number {
  let len = 0;
  for (let i = 1; i < line.length; i++) len += Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
  return len;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
