import { apply, chain, rotate, scale, shear, translate, type Affine } from "./geometry.js";
import { doubleStruck, getGlyph, isSpace, METRICS, type Glyph, type StrokeDef } from "./glyphs/index.js";
import type { Block, Inline, TextStyle } from "./markdown.js";
import { placeGlyph, type MathBox } from "./math.js";
import type { Hand, LetterVars, LineVars, WordVars } from "./variation.js";

/** Line height in font units: x-height ends up at 5/13.5 of the line height. */
export const UNITS_PER_LINE = 13.5;

const HEADING_SCALE = [1, 1.45, 1.25, 1.1, 1, 1, 1];
const INDENT_UNITS = 12;
const ITALIC_SLANT = 10; // degrees
const BOLD_PEN = 1.45;
const HEADING_PEN = 1.25;

export interface PageGeometry {
  /** All in PDF points. */
  width: number;
  height: number;
  margin: number;
  lineHeight: number;
  /** Size of one font unit. */
  unit: number;
}

export type DrawItem =
  /** Glyph strokes in font units, placed on the page by `m`. */
  | { kind: "glyph"; strokes: StrokeDef[]; m: Affine; pen: number }
  /** A stroke already in page coordinates (rules, underlines). */
  | { kind: "path"; stroke: StrokeDef; pen: number };

export interface Page {
  items: DrawItem[];
}

export interface LayoutOptions {
  geometry: PageGeometry;
  /** Extra space between letters, in points. */
  letterSpacing: number;
  hand: Hand;
  math: (tex: string, display: boolean) => MathBox;
}

type Part =
  | { kind: "glyph"; glyph: Glyph; style: TextStyle; lv: LetterVars }
  | { kind: "math"; box: MathBox; style: TextStyle; lv: LetterVars };

interface Word {
  parts: Part[];
  vars: WordVars;
  /** Spaces before this word. */
  lead: number;
  /** Starts a source line (first word, or after a hard break). */
  hard: boolean;
  /** A hard line break rather than a word. */
  brk?: boolean;
}

interface Line {
  words: Word[];
  lv: LineVars;
}

export function layout(blocks: Block[], opts: LayoutOptions): Page[] {
  const l = new Layouter(opts);
  for (const b of blocks) l.block(b);
  return l.finish();
}

class Layouter {
  private readonly pages: Page[] = [];
  private page!: Page;
  private slot = 0;
  private prevDescent = 0;
  private quote: { depth: number; top: number; bottom: number } | null = null;

  private readonly g: PageGeometry;
  private readonly u: number;
  private readonly hand: Hand;
  private readonly pen: number;
  private readonly indentPt: number;

  constructor(private readonly opts: LayoutOptions) {
    this.g = opts.geometry;
    this.u = this.g.unit;
    this.hand = opts.hand;
    this.pen = METRICS.penWidth * this.u;
    this.indentPt = INDENT_UNITS * this.u;
    this.newPage();
  }

  finish(): Page[] {
    this.flushQuote();
    // Drop a trailing empty page, but always return at least one.
    if (this.pages.length > 1 && this.page.items.length === 0) this.pages.pop();
    return this.pages;
  }

  block(b: Block): void {
    this.quote = b.quote > 0 ? { depth: b.quote, top: Infinity, bottom: -Infinity } : null;
    if (b.kind === "text") this.textBlock(b.inlines, b.heading, b.indent, b.gap, b.marker, false);
    else if (b.kind === "code") this.textBlock(codeInlines(b.lines), 0, b.indent, b.gap, undefined, true);
    else if (b.kind === "math") this.displayMath(b.tex, b.indent, b.gap);
    else this.rule(b.indent, b.gap);
    this.flushQuote();
  }

  // ---------------------------------------------------------------- page flow

  private get left(): number {
    return this.g.margin;
  }
  private get right(): number {
    return this.g.width - this.g.margin;
  }

  private newPage(): void {
    this.flushQuote();
    this.page = { items: [] };
    this.pages.push(this.page);
    this.slot = 0;
    this.prevDescent = 0;
  }

  private baselineY(k: number): number {
    return this.g.margin + k * this.g.lineHeight;
  }

  /**
   * Reserve the next ruled line(s) for a line of writing with the given
   * ascent/descent; returns its baseline. Baselines always fall on rules.
   */
  private placeLine(ascent: number, descent: number, gap: number, keepWithNext = 0): number {
    const lh = this.g.lineHeight;
    const bottom = this.g.height - this.g.margin;
    const fresh = this.slot === 0;
    let k = fresh ? 1 : this.slot + 1 + gap;
    const above = fresh ? this.g.margin - 0.15 * lh : this.baselineY(this.slot) + this.prevDescent - 0.05 * lh;
    while (this.baselineY(k) - ascent < above) k++;
    if (this.baselineY(k + keepWithNext) + descent > bottom + 0.05 * lh && !fresh) {
      this.newPage();
      return this.placeLine(ascent, descent, 0, keepWithNext);
    }
    this.slot = k;
    this.prevDescent = descent;
    const y = this.baselineY(k);
    if (this.quote) {
      this.quote.top = Math.min(this.quote.top, y - Math.max(ascent, 0.55 * lh) - 0.1 * lh);
      this.quote.bottom = Math.max(this.quote.bottom, y + Math.max(descent, 0.15 * lh) + 0.1 * lh);
    }
    return y;
  }

  private flushQuote(): void {
    const q = this.quote;
    if (!q || !Number.isFinite(q.top)) return;
    for (let d = 0; d < q.depth; d++) {
      const x = this.left + d * this.indentPt + 0.35 * this.indentPt;
      this.path(this.hand.line(x, q.top, x, q.bottom, this.u), this.pen);
    }
    q.top = Infinity;
    q.bottom = -Infinity;
  }

  private path(stroke: StrokeDef, pen: number): void {
    this.page.items.push({ kind: "path", stroke, pen });
  }

  // ---------------------------------------------------------------- text

  private textBlock(inlines: Inline[], heading: number, indent: number, gap: number, marker: string | undefined, code: boolean): void {
    const S = HEADING_SCALE[heading] ?? 1;
    const x0 = this.left + indent * this.indentPt;
    const avail = Math.max(this.right - x0, 20 * this.u);
    const words = this.buildWords(inlines, code);
    const lines = this.breakLines(words, S, avail, code);
    if (lines.length === 0) {
      if (!marker) return;
      lines.push({ words: [], lv: this.hand.newLine() });
    }

    lines.forEach((line, i) => {
      let ascent = METRICS.ascender * this.u * S;
      let descent = -METRICS.descender * this.u * S;
      for (const w of line.words) {
        for (const p of w.parts) {
          if (p.kind !== "math") continue;
          const sm = this.u * S * Math.exp(line.lv.size + w.vars.size);
          ascent = Math.max(ascent, p.box.ascent * sm);
          descent = Math.max(descent, p.box.descent * sm);
        }
      }
      const baseline = this.placeLine(ascent, descent, i === 0 ? gap : 0, heading ? 1 : 0);
      const startX = x0 + line.lv.xShift * this.u;
      if (i === 0 && marker) this.drawMarker(marker, startX, baseline, line.lv, S);
      const endX = this.drawLine(line, startX, baseline, S, heading, code);
      if (heading === 1 || heading === 2) {
        const y = (x: number) => baseline - (x - startX) * Math.tan(line.lv.tilt) + 1.6 * this.u * S;
        this.path(this.hand.line(startX, y(startX), endX, y(endX), this.u), this.pen);
      }
    });
  }

  private buildWords(inlines: Inline[], code: boolean): Word[] {
    const words: Word[] = [];
    let parts: Part[] = [];
    let spaces = 0;
    let lead = 0;
    let hard = true;
    const flush = () => {
      if (!parts.length) return;
      words.push({ parts, vars: this.hand.newWord(), lead, hard });
      parts = [];
      hard = false;
    };
    const add = (p: Part) => {
      if (!parts.length) {
        lead = code ? spaces : Math.min(spaces, 1);
        spaces = 0;
      }
      parts.push(p);
    };
    for (const inl of inlines) {
      if (inl.type === "break") {
        flush();
        words.push({ parts: [], vars: this.hand.newWord(), lead: 0, hard: false, brk: true });
        spaces = 0;
        hard = true;
      } else if (inl.type === "math") {
        add({ kind: "math", box: this.opts.math(inl.tex, false), style: inl.style, lv: this.hand.newLetter() });
      } else {
        for (const ch of inl.text) {
          if (isSpace(ch)) {
            flush();
            spaces++;
            continue;
          }
          add({ kind: "glyph", glyph: getGlyph(ch)!, style: inl.style, lv: this.hand.newLetter() });
        }
      }
    }
    flush();
    return words;
  }

  private breakLines(words: Word[], S: number, avail: number, code: boolean): Line[] {
    const lines: Line[] = [];
    let line: Line = { words: [], lv: this.hand.newLine() };
    let x = 0;
    let prev: Word | null = null;
    const endLine = () => {
      lines.push(line);
      line = { words: [], lv: this.hand.newLine() };
      x = 0;
      prev = null;
    };
    const queue = [...words];
    while (queue.length) {
      const w = queue.shift()!;
      if (w.brk) {
        endLine();
        continue;
      }
      const lead = line.words.length ? w.lead : code && w.hard ? w.lead : 0;
      const gapW = lead * this.spaceWidth(prev, S);
      const width = this.wordWidth(w, line.lv, S);
      if (line.words.length && x + gapW + width > avail) {
        endLine();
        queue.unshift({ ...w, hard: false });
        continue;
      }
      if (!line.words.length && gapW + width > avail && w.parts.length > 1) {
        const [head, tail] = this.splitWord(w, line.lv, S, avail - gapW);
        queue.unshift(head, tail);
        continue;
      }
      line.words.push(w);
      x += gapW + width;
      prev = w;
    }
    if (line.words.length) lines.push(line);
    if (!code) while (lines.length && !lines[lines.length - 1].words.length) lines.pop();
    return lines;
  }

  private splitWord(w: Word, lv: LineVars, S: number, avail: number): [Word, Word] {
    let n = 1;
    while (n < w.parts.length && this.wordWidth({ ...w, parts: w.parts.slice(0, n + 1) }, lv, S) <= avail) n++;
    return [
      { ...w, parts: w.parts.slice(0, n) },
      { ...w, parts: w.parts.slice(n), lead: 0, hard: false },
    ];
  }

  private spaceWidth(prev: Word | null, S: number): number {
    const drift = prev ? prev.vars.gap : 0;
    return METRICS.spaceWidth * this.u * S * Math.max(0.65, 1 + drift);
  }

  private wordWidth(w: Word, lv: LineVars, S: number): number {
    let x = 0;
    w.parts.forEach((p, i) => {
      x += this.advance(p, lv, w.vars, S);
      if (i < w.parts.length - 1) x += this.letterGap(p, lv, w.vars, S);
    });
    return x;
  }

  private poseOf(p: Part, lv: LineVars, wv: WordVars) {
    return this.hand.pose(lv, wv, p.lv, p.style.italic ? ITALIC_SLANT : 0);
  }

  private advance(p: Part, lv: LineVars, wv: WordVars, S: number): number {
    if (p.kind === "math") return p.box.width * this.u * S * Math.exp(lv.size + wv.size);
    const pose = this.poseOf(p, lv, wv);
    return (p.glyph.width + 2 * METRICS.sideBearing) * this.u * S * pose.scale;
  }

  private letterGap(p: Part, lv: LineVars, wv: WordVars, S: number): number {
    const drift = p.kind === "glyph" ? this.poseOf(p, lv, wv).spacing : 0;
    return Math.max(-0.4, drift) * this.u * S + this.opts.letterSpacing;
  }

  /** Draw one laid-out line; returns the x where the writing ends. */
  private drawLine(line: Line, startX: number, baseline: number, S: number, heading: number, code: boolean): number {
    const { lv } = line;
    const tan = Math.tan(lv.tilt);
    let x = startX;
    let prev: Word | null = null;
    let linkFrom: number | null = null;
    let lastEnd = startX;

    const closeLink = () => {
      if (linkFrom === null) return;
      const y = (xx: number) => baseline - (xx - startX) * tan + 1.0 * this.u * S;
      this.path(this.hand.line(linkFrom, y(linkFrom), lastEnd, y(lastEnd), this.u), this.pen * 0.85);
      linkFrom = null;
    };

    line.words.forEach((w, j) => {
      const lead = j > 0 ? w.lead : code && w.hard ? w.lead : 0;
      x += lead * this.spaceWidth(prev, S);
      w.parts.forEach((p, k) => {
        if (p.style.link && linkFrom === null) linkFrom = x;
        if (!p.style.link) closeLink();
        const adv = this.advance(p, lv, w.vars, S);
        if (p.kind === "glyph") this.drawGlyph(p, x, baseline, startX, lv, w.vars, S, heading);
        else this.drawMath(p.box, x, baseline - (x - startX) * tan - (lv.dy + w.vars.dy) * this.u * S, lv, w.vars, this.u * S * Math.exp(lv.size + w.vars.size), p.style.bold);
        x += adv;
        lastEnd = x;
        if (k < w.parts.length - 1) x += this.letterGap(p, lv, w.vars, S);
      });
      if (j < line.words.length - 1 && !(w.parts.at(-1)?.style.link && line.words[j + 1].parts[0]?.style.link)) closeLink();
      prev = w;
    });
    closeLink();
    return lastEnd;
  }

  private drawGlyph(p: Extract<Part, { kind: "glyph" }>, x: number, baseline: number, startX: number, lv: LineVars, wv: WordVars, S: number, heading: number): void {
    const pose = this.poseOf(p, lv, wv);
    const s = this.u * S * pose.scale;
    const ox = x + METRICS.sideBearing * s;
    const oy = baseline - (ox - startX) * Math.tan(lv.tilt) - pose.dy * this.u * S;
    const m = chain(translate(ox, oy), scale(s, -s), rotate(lv.tilt), shear(pose.slant));
    const pen = this.pen * (heading ? HEADING_PEN : p.style.bold ? BOLD_PEN : 1);
    this.page.items.push({ kind: "glyph", strokes: this.hand.perturb(p.glyph), m, pen });
  }

  private drawMarker(marker: string, lineX: number, baseline: number, lv: LineVars, S: number): void {
    const wv = this.hand.newWord();
    const parts = [...marker].map((ch) => ({
      kind: "glyph" as const,
      glyph: getGlyph(ch)!,
      style: { bold: false, italic: false, link: false },
      lv: this.hand.newLetter(),
    }));
    const word: Word = { parts, vars: wv, lead: 0, hard: true };
    const width = this.wordWidth(word, lv, S);
    let x = lineX - 2.2 * this.u * S - width;
    parts.forEach((p, i) => {
      this.drawGlyph(p, x, baseline, lineX, lv, wv, S, 0);
      x += this.advance(p, lv, wv, S);
      if (i < parts.length - 1) x += this.letterGap(p, lv, wv, S);
    });
  }

  // ---------------------------------------------------------------- math

  /** Draw a typeset formula with its baseline-left at (x, y); `sm` is points per font unit. */
  private drawMath(box: MathBox, x: number, y: number, lv: LineVars, wv: WordVars, sm: number, bold: boolean): void {
    const M = chain(translate(x, y), scale(sm, -sm), rotate(lv.tilt));
    for (const mg of box.glyphs) {
      const glyph = getGlyph(mg.char)!;
      const pose = this.hand.pose(lv, wv, this.hand.newLetter());
      const G = placeGlyph(mg, glyph, METRICS.penWidth);
      const stretch = Math.max(Math.abs(G.a), Math.abs(G.d)) / mg.scale;
      const strokes = this.hand.perturb(glyph, mg.doubleStruck ? doubleStruck(glyph.strokes) : glyph.strokes, 1 / Math.max(1, stretch));
      const m = chain(M, translate(0, pose.dy * 0.5 * mg.scale), G, shear(pose.slant));
      const pen = this.pen * (bold || mg.bold ? BOLD_PEN : 1);
      this.page.items.push({ kind: "glyph", strokes, m, pen });
    }
    for (const r of box.rules) {
      const a = apply(M, r.from);
      const b = apply(M, r.to);
      this.path(this.hand.line(a.x, a.y, b.x, b.y, this.u * 0.6), this.pen * (bold ? BOLD_PEN : 1));
    }
  }

  private displayMath(tex: string, indent: number, gap: number): void {
    const box = this.opts.math(tex, true);
    const x0 = this.left + indent * this.indentPt;
    const avail = this.right - x0;
    const lv = this.hand.newLine();
    const wv = this.hand.newWord();
    const sm = Math.min(this.u, avail / Math.max(box.width, 1e-6));
    const baseline = this.placeLine(box.ascent * sm, box.descent * sm, gap);
    const x = x0 + (avail - box.width * sm) / 2;
    this.drawMath(box, x, baseline - (lv.dy + wv.dy) * this.u, lv, wv, sm, false);
  }

  private rule(indent: number, gap: number): void {
    const x0 = this.left + indent * this.indentPt;
    const baseline = this.placeLine(0.5 * this.g.lineHeight, 0, gap);
    const y = baseline - 0.35 * this.g.lineHeight;
    this.path(this.hand.line(x0, y, this.right, y, this.u), this.pen);
  }
}

function codeInlines(lines: string[]): Inline[] {
  const style = { bold: false, italic: false, link: false };
  const out: Inline[] = [];
  lines.forEach((l, i) => {
    if (i > 0) out.push({ type: "break" });
    out.push({ type: "text", text: l, style });
  });
  return out;
}
