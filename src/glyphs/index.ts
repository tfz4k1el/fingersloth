import { ALIASES, EXTRA_SOURCE } from "./font-extra.js";
import { FONT_SOURCE } from "./font.js";
import { METRICS } from "./metrics.js";
import { parseStrokes } from "./parse.js";
import type { Glyph, Pt, StrokeDef } from "./types.js";

export { METRICS } from "./metrics.js";
export type { Glyph, Pt, StrokeDef } from "./types.js";

const BASE = new Map<string, Glyph>();
for (const source of [FONT_SOURCE, EXTRA_SOURCE]) {
  for (const [char, [width, def]] of Object.entries(source)) {
    BASE.set(char, { char, width, strokes: parseStrokes(def, char) });
  }
}

const resolved = new Map<string, Glyph | null>();

/** The glyph for a character: defined directly, via an alias, or composed from base + accents. */
export function getGlyph(char: string): Glyph | undefined {
  let g = resolved.get(char);
  if (g === undefined) {
    g = BASE.get(char) ?? aliasOf(char) ?? compose(char) ?? null;
    resolved.set(char, g);
  }
  return g ?? undefined;
}

/** Glyphs defined directly in the font tables (the preview sheet shows these). */
export function definedGlyphs(): Glyph[] {
  return [...BASE.values()].filter((g) => !isCombining(g.char));
}

/** Characters that need no glyph (laid out as whitespace). */
export function isSpace(char: string): boolean {
  return /\s/u.test(char) || char === "\u00A0";
}

/** Every distinct non-space character in `text` that has no glyph, in order of first appearance. */
export function findMissing(text: string): string[] {
  const missing = new Set<string>();
  for (const ch of text) {
    if (!isSpace(ch) && !getGlyph(ch)) missing.add(ch);
  }
  return [...missing];
}

function aliasOf(char: string): Glyph | undefined {
  const target = ALIASES[char];
  if (target === undefined || target === char) return undefined;
  const g = BASE.get(target);
  return g && { ...g, char };
}

function isCombining(ch: string): boolean {
  return /\p{M}/u.test(ch);
}

const BELOW = new Set(["\u0327", "\u0328"]);

/** Build e.g. "é" from "e" + U+0301, using dotless i/j under marks above. */
function compose(char: string): Glyph | undefined {
  const parts = [...char.normalize("NFD")];
  if (parts.length < 2) return undefined;
  const [baseChar, ...marks] = parts;
  if (!marks.every((m) => isCombining(m) && BASE.has(m))) return undefined;

  const hasAbove = marks.some((m) => !BELOW.has(m));
  const dotless = hasAbove ? ({ i: "\u0131", j: "\u0237" } as Record<string, string>)[baseChar] : undefined;
  const base = BASE.get(dotless ?? baseChar) ?? aliasOf(baseChar);
  if (!base) return undefined;

  const top = Math.max(...base.strokes.flatMap((s) => s.pts.map((p) => p.y)));
  let raise = Math.max(0, top - METRICS.xHeight);
  const strokes: StrokeDef[] = base.strokes.map(cloneStroke);
  for (const m of marks) {
    const below = BELOW.has(m);
    const dx = m === "\u0328" ? base.width - 0.4 : base.width / 2;
    const dy = below ? 0 : raise;
    for (const s of BASE.get(m)!.strokes) {
      strokes.push({ corner: s.corner, pts: s.pts.map((p) => ({ x: p.x + dx, y: p.y + dy })) });
    }
    if (!below) raise += 1.4;
  }
  return { char, width: base.width, strokes };
}

function cloneStroke(s: StrokeDef): StrokeDef {
  return { corner: [...s.corner], pts: s.pts.map((p) => ({ ...p })) };
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const boundsCache = new WeakMap<Glyph, Bounds>();

/** Bounding box of a glyph's control points (its skeleton, without pen width). */
export function inkBounds(g: Glyph): Bounds {
  let b = boundsCache.get(g);
  if (!b) {
    const pts = g.strokes.flatMap((s) => s.pts);
    b = {
      minX: Math.min(...pts.map((p) => p.x)),
      minY: Math.min(...pts.map((p) => p.y)),
      maxX: Math.max(...pts.map((p) => p.x)),
      maxY: Math.max(...pts.map((p) => p.y)),
    };
    boundsCache.set(g, b);
  }
  return b;
}

/**
 * Blackboard bold for handwriting: repeat the most vertical straight
 * segment of the letter a little to the right (as in the usual hand-drawn ℝ).
 */
export function doubleStruck(strokes: StrokeDef[]): StrokeDef[] {
  let best: [Pt, Pt] | null = null;
  let bestDy = 0;
  for (const s of strokes) {
    for (let i = 1; i < s.pts.length; i++) {
      const straight = (i === 1 || s.corner[i - 1]) && (i === s.pts.length - 1 || s.corner[i]);
      const dy = Math.abs(s.pts[i].y - s.pts[i - 1].y);
      const dx = Math.abs(s.pts[i].x - s.pts[i - 1].x);
      if (straight && dy > bestDy && dy > 2 * dx && dy > 3) {
        bestDy = dy;
        best = [s.pts[i - 1], s.pts[i]];
      }
    }
  }
  if (!best) return strokes;
  const shift = 0.75;
  return [
    ...strokes,
    { corner: [false, false], pts: best.map((p) => ({ x: p.x + shift, y: p.y })) },
  ];
}
