import type { Pt, StrokeDef } from "./types.js";

/**
 * Glyph stroke notation:
 *   strokes are separated by "|", points by whitespace, each point is "x,y".
 *   A "!" prefix marks a sharp corner at that point.
 *   e.g. "0,5 !1.6,0 3.2,5" is a "v"; "0.4,5 0.4,0 | 0.4,6.5" is an "i".
 */
export function parseStrokes(def: string, char = "?"): StrokeDef[] {
  const strokes: StrokeDef[] = [];
  for (const raw of def.split("|")) {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const pts: Pt[] = [];
    const corner: boolean[] = [];
    for (const tok of tokens) {
      const isCorner = tok.startsWith("!");
      const [xs, ys, extra] = (isCorner ? tok.slice(1) : tok).split(",");
      const x = Number(xs);
      const y = Number(ys);
      if (extra !== undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error(`Bad point "${tok}" in glyph ${JSON.stringify(char)}`);
      }
      pts.push({ x, y });
      corner.push(isCorner);
    }
    strokes.push({ pts, corner });
  }
  return strokes;
}

/** Mirror a stroke definition horizontally within [0, width]. */
export function mirror(def: string, width: number): string {
  return def.replace(/(!?)(-?[\d.]+),(-?[\d.]+)/g, (_m, c: string, x: string, y: string) => {
    return `${c}${round(width - Number(x))},${y}`;
  });
}

/** Elliptical arc as stroke points, counter-clockwise for positive sweep (degrees). */
export function arc(cx: number, cy: number, rx: number, ry: number, startDeg: number, sweepDeg: number, n = 8): string {
  const out: string[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((startDeg + (sweepDeg * i) / n) * Math.PI) / 180;
    out.push(`${round(cx + rx * Math.cos(a))},${round(cy + ry * Math.sin(a))}`);
  }
  return out.join(" ");
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}
