import type { List, ListItem, Nodes, PhrasingContent, Root, RootContent } from "mdast";
import { remark } from "remark";
import remarkMath from "remark-math";

export interface TextStyle {
  bold: boolean;
  italic: boolean;
  link: boolean;
}

export type Inline =
  | { type: "text"; text: string; style: TextStyle }
  | { type: "math"; tex: string; style: TextStyle; line: number }
  | { type: "break" };

interface BlockBase {
  /** Nesting depth for list and quote indentation. */
  indent: number;
  /** Number of enclosing block quotes. */
  quote: number;
  /** Empty ruled lines wanted before this block. */
  gap: number;
  /** Source line, for messages. */
  line: number;
}

export type Block = BlockBase &
  (
    | { kind: "text"; inlines: Inline[]; heading: number; marker?: string }
    | { kind: "math"; tex: string }
    | { kind: "code"; lines: string[] }
    | { kind: "rule" }
  );

export interface ParsedDocument {
  blocks: Block[];
  warnings: string[];
}

const PLAIN: TextStyle = { bold: false, italic: false, link: false };
const BULLETS = ["\u2022", "\u2013", "\u2022", "\u2013"];

/**
 * remark-math only understands `$...$` and `$$...$$`. Rewrite the LaTeX
 * delimiters `\(...\)` and `\[...\]` to those, leaving code untouched.
 * Line breaks are preserved, so source line numbers stay correct.
 */
export function convertLatexDelimiters(text: string): string {
  const code = codeRanges(text);
  const inCode = (at: number) => code.some(([a, b]) => at >= a && at < b);
  const escaped = (at: number) => {
    let n = 0;
    for (let i = at - 1; i >= 0 && text[i] === "\\"; i--) n++;
    return n % 2 === 1;
  };
  const pattern = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g;
  return text.replace(pattern, (match, display: string | undefined, inline: string | undefined, at: number) => {
    if (inCode(at) || escaped(at)) return match;
    const body = display ?? inline!;
    // The closing delimiter must not itself be an escaped backslash (e.g. `\\]`).
    if (escaped(at + match.length - 2)) return match;
    if (display !== undefined) return `$$${body}$$`;
    if (body.includes("\n\n")) return match;
    return `$${body.trim()}$`;
  });
}

/** Character ranges [start, end) of fenced code blocks and inline code spans. */
function codeRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  let fence: { marker: string; start: number } | null = null;
  let offset = 0;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.marker[0] && m[1].length >= fence.marker.length && line.trim() === m[1]) {
        ranges.push([fence.start, offset + line.length]);
        fence = null;
      }
    } else if (m) {
      fence = { marker: m[1], start: offset };
    }
    offset += line.length + 1;
  }
  if (fence) ranges.push([fence.start, text.length]);

  const inFence = (at: number) => ranges.some(([a, b]) => at >= a && at < b);
  for (const m of text.matchAll(/(`+)[\s\S]*?[^`]\1(?!`)|(`+)\2(?!`)/g)) {
    if (!inFence(m.index!)) ranges.push([m.index!, m.index! + m[0].length]);
  }
  return ranges;
}

/** Markdown -> a flat list of blocks ready for layout. */
export function parseMarkdown(source: string): ParsedDocument {
  const text = convertLatexDelimiters(source.normalize("NFC"));
  const tree = remark().use(remarkMath).parse(text) as Root;
  /** `$$...$$` written inline (remark-math treats it as inline math). */
  const isDoubleDollar = (n: Nodes) => {
    const at = n.position?.start.offset;
    if (at === undefined) return false;
    if (text.startsWith("$$", at)) return true;
    // remark-math may report the offset at the whitespace just before the delimiter
    const next = at + (text[at] === "\n" || text[at] === "\r" || text[at] === " " || text[at] === "\t" ? 1 : 0);
    return next !== at && text.startsWith("$$", next);
  };
  const blocks: Block[] = [];
  const warnings: string[] = [];
  const ctx = { indent: 0, quote: 0 };

  const lineOf = (n: Nodes) => n.position?.start.line ?? 0;

  const phrasing = (nodes: PhrasingContent[], style: TextStyle, out: Inline[]): Inline[] => {
    for (const n of nodes) {
      switch (n.type) {
        case "text":
          out.push({ type: "text", text: n.value.replace(/\s*\n\s*/g, " "), style });
          break;
        case "inlineCode":
          out.push({ type: "text", text: n.value, style });
          break;
        case "emphasis":
          phrasing(n.children, { ...style, italic: true }, out);
          break;
        case "strong":
          phrasing(n.children, { ...style, bold: true }, out);
          break;
        case "link":
        case "linkReference":
          phrasing(n.children, { ...style, link: true }, out);
          break;
        case "break":
          out.push({ type: "break" });
          break;
        case "inlineMath":
          out.push({ type: "math", tex: isDoubleDollar(n) ? `\\displaystyle ${n.value}` : n.value, style, line: lineOf(n) });
          break;
        case "image":
        case "imageReference":
          warnings.push(`line ${lineOf(n)}: image skipped${n.alt ? ` (${n.alt})` : ""}`);
          break;
        case "html":
          break;
        default:
          if ("children" in n) phrasing(n.children as PhrasingContent[], style, out);
          else if ("value" in n) out.push({ type: "text", text: String(n.value), style });
      }
    }
    return out;
  };

  const push = (block: Block) => blocks.push(block);
  const base = (n: Nodes, gap: number): BlockBase => ({ indent: ctx.indent, quote: ctx.quote, gap, line: lineOf(n) });

  const flow = (nodes: RootContent[], firstGap: number, gap: number, marker?: string): void => {
    nodes.forEach((n, i) => {
      const g = i === 0 ? firstGap : gap;
      const m = i === 0 ? marker : undefined;
      switch (n.type) {
        case "paragraph":
          if (n.children.length === 1 && n.children[0].type === "inlineMath" && isDoubleDollar(n.children[0])) {
            if (m) push({ ...base(n, g), kind: "text", heading: 0, inlines: [], marker: m });
            push({ ...base(n, m ? 0 : g), kind: "math", tex: n.children[0].value });
            break;
          }
          push({ ...base(n, g), kind: "text", heading: 0, inlines: phrasing(n.children, PLAIN, []), marker: m });
          break;
        case "heading":
          push({ ...base(n, 1), kind: "text", heading: n.depth, inlines: phrasing(n.children, { ...PLAIN, bold: true }, []), marker: m });
          break;
        case "math":
          if (m) push({ ...base(n, g), kind: "text", heading: 0, inlines: [], marker: m });
          push({ ...base(n, m ? 0 : g), kind: "math", tex: n.value });
          break;
        case "code":
          if (m) push({ ...base(n, g), kind: "text", heading: 0, inlines: [], marker: m });
          ctx.indent++;
          push({ ...base(n, m ? 0 : g), kind: "code", lines: n.value.replace(/\t/g, "    ").split("\n") });
          ctx.indent--;
          break;
        case "thematicBreak":
          push({ ...base(n, g), kind: "rule" });
          break;
        case "blockquote":
          ctx.indent++;
          ctx.quote++;
          flow(n.children, g, 1, m);
          ctx.indent--;
          ctx.quote--;
          break;
        case "list":
          list(n, ctx.indent === 0 ? g : 0, m);
          break;
        case "html":
        case "definition":
          break;
        default:
          warnings.push(`line ${lineOf(n)}: unsupported markdown (${n.type}) skipped`);
      }
    });
  };

  const list = (n: List, gap: number, outerMarker?: string): void => {
    if (outerMarker) push({ ...base(n, gap), kind: "text", heading: 0, inlines: [], marker: outerMarker });
    const depth = ctx.indent;
    ctx.indent++;
    const loose = n.spread || n.children.some((item) => item.spread);
    n.children.forEach((item: ListItem, i) => {
      const marker = n.ordered ? `${(n.start ?? 1) + i}.` : BULLETS[depth % BULLETS.length];
      const itemGap = i === 0 ? (outerMarker ? 0 : gap) : loose ? 1 : 0;
      if (item.children.length === 0) {
        push({ ...base(item, itemGap), kind: "text", heading: 0, inlines: [], marker });
      } else {
        flow(item.children, itemGap, loose ? 1 : 0, marker);
      }
    });
    ctx.indent--;
  };

  flow(tree.children, 0, 1);

  // No space at the very top, and headings sit right above their content.
  blocks.forEach((b, i) => {
    if (i === 0) b.gap = 0;
    else if (blocks[i - 1].kind === "text" && (blocks[i - 1] as { heading: number }).heading > 0) b.gap = 0;
  });
  return { blocks, warnings };
}

/** Every character the document will draw, with the first source line it appears on. */
export function documentText(blocks: Block[]): { char: string; line: number }[] {
  const out: { char: string; line: number }[] = [];
  const add = (s: string, line: number) => {
    for (const ch of s) out.push({ char: ch, line });
  };
  for (const b of blocks) {
    if (b.kind === "text") {
      if (b.marker) add(b.marker, b.line);
      for (const i of b.inlines) if (i.type === "text") add(i.text, b.line);
    } else if (b.kind === "code") {
      b.lines.forEach((l, k) => add(l, b.line + 1 + k));
    }
  }
  return out;
}
