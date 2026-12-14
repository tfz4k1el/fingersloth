import type { Pt, StrokeDef } from "./types.js";

const ALPHA = 0.5; // centripetal Catmull-Rom: no cusps or self-loops between points

/**
 * Sample a stroke into a dense polyline (font units).
 * The curve passes through each control point and is split at corners.
 * `step` is the approximate distance between samples.
 */
export function sampleStroke(stroke: StrokeDef, step = 0.12): Pt[] {
  const { pts, corner } = stroke;
  if (pts.length === 0) return [];
  if (pts.length === 1) return [{ ...pts[0] }];

  const out: Pt[] = [];
  let seg: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    seg.push(pts[i]);
    if (corner[i] && i < pts.length - 1) {
      appendSegment(out, seg, step);
      seg = [pts[i]];
    }
  }
  appendSegment(out, seg, step);
  return out;
}

function appendSegment(out: Pt[], raw: Pt[], step: number): void {
  const seg = dedupe(raw);
  if (seg.length === 1) {
    if (out.length === 0) out.push({ ...seg[0] });
    return;
  }
  const n = seg.length;
  const first = { x: 2 * seg[0].x - seg[1].x, y: 2 * seg[0].y - seg[1].y };
  const last = { x: 2 * seg[n - 1].x - seg[n - 2].x, y: 2 * seg[n - 1].y - seg[n - 2].y };
  const ext = [first, ...seg, last];

  if (out.length === 0) out.push({ ...seg[0] });
  for (let i = 1; i < ext.length - 2; i++) {
    const p0 = ext[i - 1];
    const p1 = ext[i];
    const p2 = ext[i + 1];
    const p3 = ext[i + 2];
    const count = Math.max(2, Math.ceil(dist(p1, p2) / step));
    for (let k = 1; k <= count; k++) {
      out.push(catmullRom(p0, p1, p2, p3, k / count));
    }
  }
}

function catmullRom(p0: Pt, p1: Pt, p2: Pt, p3: Pt, u: number): Pt {
  const t0 = 0;
  const t1 = t0 + knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const t = t1 + (t2 - t1) * u;

  const a1 = lerp(p0, p1, (t - t0) / (t1 - t0));
  const a2 = lerp(p1, p2, (t - t1) / (t2 - t1));
  const a3 = lerp(p2, p3, (t - t2) / (t3 - t2));
  const b1 = lerp(a1, a2, (t - t0) / (t2 - t0));
  const b2 = lerp(a2, a3, (t - t1) / (t3 - t1));
  return lerp(b1, b2, (t - t1) / (t2 - t1));
}

function knot(a: Pt, b: Pt): number {
  return Math.max(1e-4, Math.pow(dist(a, b), ALPHA));
}

function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function dist(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function dedupe(pts: Pt[]): Pt[] {
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (dist(pts[i], out[out.length - 1]) > 1e-6) out.push(pts[i]);
  }
  return out;
}
