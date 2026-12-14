import { liteAdaptor, type LiteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import type { LiteElement } from "mathjax-full/js/adaptors/lite/Element.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { apply, chain, compose, IDENTITY, scale, translate, type Affine } from "./geometry.js";
import { inkBounds, type Bounds, type Glyph, type Pt } from "./glyphs/index.js";

/**
 * MathJax is used only for positions: it typesets TeX to SVG, and we read
 * back where each character sits, how big it is, and where the rules
 * (fraction bars, radical overlines) go. The drawing is all ours.
 *
 * Output units are font units (y up, baseline 0). One em of MathJax equals
 * MATH_EM font units, chosen so that MathJax's x-height matches ours.
 */
export const MATH_EM = 11.5;
const U = MATH_EM / 1000;
/** Handwritten math is set tighter than printed math: squeeze positions horizontally. */
const UX = U * 0.85;

export type Anchor = "base" | "center" | "fit";

export interface MathGlyph {
  char: string;
  code: number;
  bold: boolean;
  doubleStruck: boolean;
  anchor: Anchor;
  /** Glyph origin (left end of baseline) in font units. */
  origin: Pt;
  /** Size relative to the surrounding text (0.707 for scripts, ...). */
  scale: number;
  /** MathJax's ink box for this character, in font units. */
  box: Bounds | null;
}

export interface MathRule {
  from: Pt;
  to: Pt;
}

export interface MathBox {
  width: number;
  ascent: number;
  descent: number;
  glyphs: MathGlyph[];
  rules: MathRule[];
}

export type TypesetResult = { ok: true; box: MathBox } | { ok: false; error: string };

let adaptor: LiteAdaptor | null = null;
let html: ReturnType<typeof mathjax.document> | null = null;

function init(): void {
  if (html) return;
  adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const packages = AllPackages.filter((p) => p !== "noundefined" && p !== "noerrors");
  html = mathjax.document("", {
    InputJax: new TeX({ packages }),
    OutputJax: new SVG({ fontCache: "none" }),
  });
}

export function typeset(tex: string, display: boolean): TypesetResult {
  init();
  let node: LiteElement;
  try {
    node = html!.convert(tex, { display }) as LiteElement;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const svg = adaptor!.firstChild(node) as LiteElement;
  const [minX, minY, w, h] = (attr(svg, "viewBox") ?? "0 0 0 0").split(/\s+/).map(Number);

  const ctx: WalkContext = { glyphs: [], rules: [], errors: [], minX };
  for (const child of elements(svg)) walk(child, IDENTITY, ctx);
  if (ctx.errors.length) return { ok: false, error: ctx.errors.join("; ") };

  return {
    ok: true,
    box: { width: w * UX, ascent: -minY * U, descent: (h + minY) * U, glyphs: ctx.glyphs, rules: ctx.rules },
  };
}

/**
 * Where to draw one of our glyphs so it occupies MathJax's slot.
 * Maps glyph font units to math font units.
 */
export function placeGlyph(mg: MathGlyph, glyph: Glyph, penWidth: number): Affine {
  const ink = inkBounds(glyph);
  const k = mg.scale;
  const inkCx = (ink.minX + ink.maxX) / 2;
  const inkCy = (ink.minY + ink.maxY) / 2;
  const box = mg.box;
  if (!box) return chain(translate(mg.origin.x, mg.origin.y), scale(k));

  const boxCx = (box.minX + box.maxX) / 2;
  const boxCy = (box.minY + box.maxY) / 2;
  if (mg.anchor === "fit") {
    const inset = (penWidth / 2) * k;
    const bw = Math.max(box.maxX - box.minX - 2 * inset, 0);
    const bh = Math.max(box.maxY - box.minY - 2 * inset, 0);
    const iw = ink.maxX - ink.minX;
    const ih = ink.maxY - ink.minY;
    const sx = iw > 0.5 ? bw / iw : k;
    const sy = ih > 0.5 ? bh / ih : k;
    return chain(translate(boxCx - sx * inkCx, boxCy - sy * inkCy), scale(sx, sy));
  }
  const ty = mg.anchor === "base" ? mg.origin.y : boxCy - k * inkCy;
  return chain(translate(boxCx - k * inkCx, ty), scale(k));
}

// ------------------------------------------------------------------ SVG walk

interface WalkContext {
  glyphs: MathGlyph[];
  rules: MathRule[];
  errors: string[];
  minX: number;
}

function walk(el: LiteElement, parent: Affine, ctx: WalkContext): void {
  const kind = el.kind;
  const error = attr(el, "data-mjx-error");
  if (error) {
    ctx.errors.push(error);
    return;
  }
  let m = compose(parent, parseTransform(attr(el, "transform")));

  if (kind === "svg") {
    // Nested <svg> (clipped stretchy pieces): treat as a translated group.
    const [vx, vy] = (attr(el, "viewBox") ?? "0 0").split(/\s+/).map(Number);
    m = compose(m, translate(num(el, "x") - vx, num(el, "y") - vy));
  }

  if (kind === "path") {
    const code = parseInt(attr(el, "data-c") ?? "", 16);
    if (Number.isFinite(code)) addGlyph(code, m, pathBounds(attr(el, "d") ?? ""), ctx);
    return;
  }
  if (kind === "rect" || kind === "line") {
    if (attr(el, "data-background")) return;
    addRule(el, m, ctx);
    return;
  }
  if (kind === "g" && attr(el, "data-mml-node") === "mo" && isAssembly(el)) {
    addAssembly(el, m, ctx);
    return;
  }
  for (const child of elements(el)) walk(child, m, ctx);
}

function addGlyph(code: number, m: Affine, local: Bounds | null, ctx: WalkContext): void {
  const mapped = mapCode(code);
  if (mapped === null) return; // invisible
  const origin = toUnits(apply(m, { x: 0, y: 0 }), ctx);
  const box = local ? transformBounds(local, m, ctx) : null;
  ctx.glyphs.push({
    char: mapped.char,
    code,
    bold: mapped.bold,
    doubleStruck: mapped.doubleStruck,
    anchor: anchorFor(mapped.char),
    origin,
    scale: Math.abs(m.a),
    box,
  });
}

function addRule(el: LiteElement, m: Affine, ctx: WalkContext): void {
  let a: Pt;
  let b: Pt;
  if (el.kind === "line") {
    a = { x: num(el, "x1"), y: num(el, "y1") };
    b = { x: num(el, "x2"), y: num(el, "y2") };
  } else {
    const x = num(el, "x");
    const y = num(el, "y");
    const w = num(el, "width");
    const h = num(el, "height");
    if (attr(el, "fill") === "none") {
      // An outlined frame (\boxed, \fbox): draw its four sides.
      const corners = [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ].map((p) => toUnits(apply(m, p), ctx));
      for (let i = 0; i < 4; i++) ctx.rules.push({ from: corners[i], to: corners[(i + 1) % 4] });
      return;
    }
    if (w >= h) {
      a = { x, y: y + h / 2 };
      b = { x: x + w, y: y + h / 2 };
    } else {
      a = { x: x + w / 2, y };
      b = { x: x + w / 2, y: y + h };
    }
  }
  ctx.rules.push({ from: toUnits(apply(m, a), ctx), to: toUnits(apply(m, b), ctx) });
}

// Pieces MathJax uses to build stretched delimiters, and what they belong to.
const PARTS: Record<number, string> = {
  0x239b: "(", 0x239c: "(", 0x239d: "(",
  0x239e: ")", 0x239f: ")", 0x23a0: ")",
  0x23a1: "[", 0x23a2: "[", 0x23a3: "[",
  0x23a4: "]", 0x23a5: "]", 0x23a6: "]",
  0x23a7: "{", 0x23a8: "{", 0x23a9: "{", 0x23aa: "{",
  0x23ab: "}", 0x23ac: "}", 0x23ad: "}",
  0x23ae: "\u222B", 0x2320: "\u222B", 0x2321: "\u222B",
  0x23d0: "|", 0x23b7: "\u221A",
  0xe150: "\u23DE", 0xe151: "\u23DE", 0xe152: "\u23DE", 0xe153: "\u23DE", 0xe154: "\u23DE", 0xe155: "\u23DE",
};

function isAssembly(mo: LiteElement): boolean {
  let parts = 0;
  let paths = 0;
  let nested = false;
  visit(mo, (el) => {
    if (el.kind === "svg") nested = true;
    if (el.kind === "path") {
      paths++;
      if (PARTS[parseInt(attr(el, "data-c") ?? "", 16)] !== undefined) parts++;
    }
  });
  return parts > 0 || (nested && paths > 1);
}

/** A stretched delimiter / arrow made of several pieces: draw one glyph over the whole extent. */
function addAssembly(mo: LiteElement, m: Affine, ctx: WalkContext): void {
  const boxes: Bounds[] = [];
  const codes: number[] = [];
  const collect = (el: LiteElement, parent: Affine): void => {
    const t = compose(parent, parseTransform(attr(el, "transform")));
    if (el.kind === "svg") {
      const x = num(el, "x");
      const y = num(el, "y");
      boxes.push(transformBounds({ minX: x, minY: y, maxX: x + num(el, "width"), maxY: y + num(el, "height") }, t, ctx));
      visit(el, (p) => p.kind === "path" && codes.push(parseInt(attr(p, "data-c") ?? "", 16)));
      return;
    }
    if (el.kind === "path") {
      const b = pathBounds(attr(el, "d") ?? "");
      if (b) boxes.push(transformBounds(b, t, ctx));
      codes.push(parseInt(attr(el, "data-c") ?? "", 16));
      return;
    }
    for (const c of elements(el)) collect(c, t);
  };
  for (const c of elements(mo)) collect(c, m);
  if (!boxes.length) return;

  let char = codes.map((c) => PARTS[c]).find((c) => c !== undefined);
  if (!char) {
    // Arrows: the head decides the glyph; extenders (minus signs) are ignored.
    const head = codes.find((c) => c !== 0x2212 && c !== 0xaf && c !== 0x2015 && c !== 0x2013);
    char = head !== undefined ? mapCode(head)?.char : undefined;
  }
  if (!char) return;
  const box = boxes.reduce(union);
  if (char === "\u23DE" && (box.minY + box.maxY) / 2 < 0) char = "\u23DF";
  ctx.glyphs.push({
    char,
    code: codes[0],
    bold: false,
    doubleStruck: false,
    anchor: "fit",
    origin: { x: box.minX, y: 0 },
    scale: Math.abs(m.a),
    box,
  });
}

// ------------------------------------------------------------------ characters

const FIT = new Set([
  ..."()[]{}|/\\",
  "\u2016", "\u2225", "\u2223", "\u27E8", "\u27E9", "\u2329", "\u232A", "\u230A", "\u230B", "\u2308", "\u2309",
  "\u221A", "\u222B", "\u222C", "\u222E", "\u2211", "\u220F", "\u2210", "\u22C3", "\u22C2", "\u22C1", "\u22C0",
  "\u2A01", "\u2A02", "\u2216", "\u23DE", "\u23DF",
  "\u2192", "\u2190", "\u2194", "\u21D2", "\u21D0", "\u21D4", "\u21A6", "\u2191", "\u2193",
  "\u27F6", "\u27F5", "\u27F7", "\u27F9", "\u27F8", "\u27FA", "\u27FC",
]);

function anchorFor(char: string): Anchor {
  if (FIT.has(char)) return "fit";
  if (/^[\p{L}\p{N}]$/u.test(char) || char === "\u2202" || char === "\u2113" || char === "\u210F") return "base";
  return "center";
}

const INVISIBLE = new Set([0x2061, 0x2062, 0x2063, 0x2064, 0x200b, 0xa0, 0x20]);

/** Map styled math alphanumerics (𝑥, 𝐯, ℝ, ...) back to plain characters. */
export function mapCode(code: number): { char: string; bold: boolean; doubleStruck: boolean } | null {
  if (INVISIBLE.has(code)) return null;
  const plain = (char: string, bold = false, doubleStruck = false) => ({ char, bold, doubleStruck });

  if (code >= 0x1d400 && code <= 0x1d6a3) {
    const style = Math.floor((code - 0x1d400) / 52);
    const i = (code - 0x1d400) % 52;
    const char = String.fromCharCode(i < 26 ? 65 + i : 97 + i - 26);
    return plain(char, [0, 2, 4, 7, 9, 11].includes(style), style === 6);
  }
  if (code === 0x1d6a4) return plain("\u0131");
  if (code === 0x1d6a5) return plain("\u0237");
  if (code >= 0x1d6a8 && code <= 0x1d7c9) {
    const style = Math.floor((code - 0x1d6a8) / 58);
    const o = (code - 0x1d6a8) % 58;
    const tail = ["\u2202", "\u03F5", "\u03D1", "\u03F0", "\u03D5", "\u03F1", "\u03D6"];
    const char =
      o < 25 ? String.fromCharCode(o === 17 ? 0x3f4 : 0x391 + o)
      : o === 25 ? "\u2207"
      : o < 51 ? String.fromCharCode(0x3b1 + o - 26)
      : tail[o - 51];
    return plain(char, style === 0 || style === 2 || style === 3 || style === 4);
  }
  if (code >= 0x1d7ce && code <= 0x1d7ff) {
    const style = Math.floor((code - 0x1d7ce) / 10);
    return plain(String.fromCharCode(48 + ((code - 0x1d7ce) % 10)), style === 0 || style === 3, style === 1);
  }
  const letterlike: Record<number, [string, boolean?]> = {
    0x210e: ["h"], 0x212c: ["B"], 0x2130: ["E"], 0x2131: ["F"], 0x210b: ["H"], 0x2110: ["I"],
    0x2112: ["L"], 0x2133: ["M"], 0x211b: ["R"], 0x212f: ["e"], 0x210a: ["g"], 0x2134: ["o"],
    0x212d: ["C"], 0x210c: ["H"], 0x2111: ["I"], 0x211c: ["R"], 0x2128: ["Z"],
    0x2102: ["C", true], 0x210d: ["H", true], 0x2115: ["N", true], 0x2119: ["P", true],
    0x211a: ["Q", true], 0x211d: ["R", true], 0x2124: ["Z", true],
  };
  const ll = letterlike[code];
  if (ll) return plain(ll[0], false, ll[1] ?? false);
  return plain(String.fromCodePoint(code));
}

// ------------------------------------------------------------------ helpers

function toUnits(p: Pt, ctx: WalkContext): Pt {
  return { x: (p.x - ctx.minX) * UX, y: -p.y * U };
}

function transformBounds(b: Bounds, m: Affine, ctx: WalkContext): Bounds {
  const corners = [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.minX, y: b.maxY },
    { x: b.maxX, y: b.maxY },
  ].map((p) => toUnits(apply(m, p), ctx));
  return {
    minX: Math.min(...corners.map((p) => p.x)),
    maxX: Math.max(...corners.map((p) => p.x)),
    minY: Math.min(...corners.map((p) => p.y)),
    maxY: Math.max(...corners.map((p) => p.y)),
  };
}

function union(a: Bounds, b: Bounds): Bounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function parseTransform(t: string | undefined): Affine {
  if (!t) return IDENTITY;
  let m = IDENTITY;
  for (const [, name, args] of t.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = args.trim().split(/[\s,]+/).map(Number);
    if (name === "translate") m = compose(m, translate(v[0], v[1] ?? 0));
    else if (name === "scale") m = compose(m, scale(v[0], v[1] ?? v[0]));
    else if (name === "matrix") m = compose(m, { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] });
  }
  return m;
}

/** Bounding box of an SVG path's points (control points included). */
function pathBounds(d: string): Bounds | null {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const xs: number[] = [];
  const ys: number[] = [];
  let cmd = "M";
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let i = 0;
  const next = () => Number(tokens[i++]);
  const push = (px: number, py: number) => {
    xs.push(px);
    ys.push(py);
  };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    if (C === "Z") {
      x = sx;
      y = sy;
      continue;
    }
    if (C === "H") {
      x = ox + next();
    } else if (C === "V") {
      y = oy + next();
    } else if (C === "M" || C === "L" || C === "T") {
      x = ox + next();
      y = oy + next();
      if (C === "M") {
        sx = x;
        sy = y;
        cmd = rel ? "l" : "L";
      }
    } else if (C === "Q" || C === "S") {
      push(ox + next(), oy + next());
      x = ox + next();
      y = oy + next();
    } else if (C === "C") {
      push(ox + next(), oy + next());
      push(ox + next(), oy + next());
      x = ox + next();
      y = oy + next();
    } else if (C === "A") {
      next(); next(); next(); next(); next();
      x = ox + next();
      y = oy + next();
    } else {
      i++;
      continue;
    }
    push(x, y);
  }
  if (!xs.length) return null;
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function attr(el: LiteElement, name: string): string | undefined {
  const v = adaptor!.getAttribute(el, name);
  return v === null || v === undefined || v === "" ? undefined : String(v);
}

function num(el: LiteElement, name: string): number {
  return Number(attr(el, name) ?? 0);
}

function elements(el: LiteElement): LiteElement[] {
  return (adaptor!.childNodes(el) as LiteElement[]).filter((c) => c.kind && !c.kind.startsWith("#"));
}

function visit(el: LiteElement, fn: (el: LiteElement) => void): void {
  for (const c of elements(el)) {
    fn(c);
    visit(c, fn);
  }
}
