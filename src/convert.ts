import { isSpace, getGlyph } from "./glyphs/index.js";
import { layout, UNITS_PER_LINE, type Page, type PageGeometry } from "./layout.js";
import { documentText, parseMarkdown, type Block } from "./markdown.js";
import { typeset, type MathBox } from "./math.js";
import { Rng } from "./random.js";
import { PAGES, type Settings } from "./settings.js";
import { Hand } from "./variation.js";

const MM = 72 / 25.4;

export interface Prepared {
  blocks: Block[];
  math: Map<string, MathBox>;
  warnings: string[];
}

export interface Problem {
  /** One message per problem; all of them are reported together. */
  messages: string[];
  kind: "math" | "glyphs";
}

/**
 * Parse the markdown and typeset all math, then make sure every character
 * that will be drawn has a glyph. Nothing is rendered here.
 */
export function prepare(source: string): { ok: true; doc: Prepared } | { ok: false; problems: Problem[] } {
  const { blocks, warnings } = parseMarkdown(source);
  const math = new Map<string, MathBox>();
  const mathErrors: string[] = [];
  const chars = documentText(blocks);

  const addMath = (tex: string, display: boolean, line: number) => {
    const key = mathKey(tex, display);
    if (math.has(key)) return;
    const r = typeset(tex, display);
    if (!r.ok) {
      mathErrors.push(`line ${line}: ${r.error}  in  ${display ? "$$" : "$"}${tex.trim()}${display ? "$$" : "$"}`);
      return;
    }
    math.set(key, r.box);
    for (const g of r.box.glyphs) chars.push({ char: g.char, line });
  };
  for (const b of blocks) {
    if (b.kind === "math") addMath(b.tex, true, b.line);
    if (b.kind === "text") for (const i of b.inlines) if (i.type === "math") addMath(i.tex, false, i.line);
  }
  const problems: Problem[] = [];
  if (mathErrors.length) problems.push({ kind: "math", messages: mathErrors });

  const missing = new Map<string, number[]>();
  for (const { char, line } of chars) {
    if (isSpace(char) || getGlyph(char)) continue;
    const lines = missing.get(char) ?? [];
    if (!lines.includes(line)) lines.push(line);
    missing.set(char, lines);
  }
  if (missing.size) {
    const messages = [...missing].map(([ch, lines]) => {
      const code = [...ch].map((c) => "U+" + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")).join(" ");
      const shown = lines.slice(0, 6).join(", ") + (lines.length > 6 ? ", \u2026" : "");
      return `${JSON.stringify(ch).padEnd(5)} ${code.padEnd(8)}  line${lines.length > 1 ? "s" : ""} ${shown}`;
    });
    problems.push({ kind: "glyphs", messages });
  }
  if (problems.length) return { ok: false, problems };
  return { ok: true, doc: { blocks, math, warnings } };
}

export function geometryFor(s: Settings): PageGeometry {
  const page = PAGES[s.page];
  const lineHeight = s.lineHeight * MM;
  return {
    width: page.width * MM,
    height: page.height * MM,
    margin: s.margin * MM,
    lineHeight,
    unit: lineHeight / UNITS_PER_LINE,
  };
}

export function layoutDocument(doc: Prepared, s: Settings): Page[] {
  const hand = new Hand(new Rng(s.seed), s.temperature, s.messiness);
  return layout(doc.blocks, {
    geometry: geometryFor(s),
    letterSpacing: s.letterSpacing * MM,
    hand,
    math: (tex, display) => doc.math.get(mathKey(tex, display))!,
  });
}

function mathKey(tex: string, display: boolean): string {
  return `${display ? "D" : "I"}:${tex}`;
}
