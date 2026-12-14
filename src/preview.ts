import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import PDFDocument from "pdfkit";
import { definedGlyphs, findMissing, getGlyph, METRICS, type Glyph, type Pt, type StrokeDef } from "./glyphs/index.js";
import { sampleStroke } from "./glyphs/spline.js";
import { drawInkStroke } from "./ink.js";
import { Rng } from "./random.js";
import { Hand } from "./variation.js";

const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 36;
const INK = "#1a2a6c";
const COLS = 7;
const CELL_W = (A4.w - 2 * MARGIN) / COLS;
const CELL_H = 108;
const BIG = 6; // pt per font unit
const SMALL = 2.6;
const VARIANTS = 4;

const SPECIMEN = [
  "The quick brown fox jumps over the lazy dog.",
  "Pack my box with five dozen liquor jugs!",
  "SPHINX OF BLACK QUARTZ, JUDGE MY VOW.",
  "0123456789 (a+b)=c; [x] {y} <z> 50% #1 @home $3 & more?",
  "\u201CQuoted\u201D \u2018text\u2019 \"plain\" 'too' \u2013 dashes \u2014 under_score / back\\slash | ~ ^ ` * \u2026",
  "Caf\u00E9 na\u00EFve \u00FCber fa\u00E7ade \u00C5ngstr\u00F6m se\u00F1or \u00E0 la cr\u00E8me br\u00FBl\u00E9e",
  "\u03B1\u03B2\u03B3\u03B4\u03B5 \u03B8\u03BB\u03BC\u03C0\u03C3\u03C6\u03C9 \u0393\u0394\u0398\u039B\u03A3\u03A6\u03A8\u03A9 \u2264 \u2265 \u2260 \u2248 \u00B1 \u00D7 \u2192 \u21D2 \u2208 \u2200 \u2203 \u221E \u2202 \u2207",
];

export interface PreviewOptions {
  out: string;
  seed: number;
  temperature: number;
}

/** A sheet showing every glyph's skeleton, stroke order, and perturbed variants. */
export async function writeGlyphSheet(opts: PreviewOptions): Promise<void> {
  const missing = findMissing(SPECIMEN.join(""));
  if (missing.length) throw new Error(`Specimen uses missing glyphs: ${missing.join(" ")}`);

  const hand = new Hand(new Rng(opts.seed), opts.temperature, 0);
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: "fingersloth glyph sheet" } });
  const tmp = `${opts.out}.part`;
  const done = new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(tmp);
    stream.on("finish", resolve);
    stream.on("error", reject);
    doc.pipe(stream);
  });

  try {
    const glyphs = definedGlyphs().sort((a, b) => category(a.char) - category(b.char));
    const rowsPerPage = Math.floor((A4.h - 2 * MARGIN - 24) / CELL_H);
    const perPage = rowsPerPage * COLS;

    for (let i = 0; i < glyphs.length; i++) {
      if (i % perPage === 0) {
        doc.addPage({ size: "A4", margin: 0 });
        doc.font("Helvetica").fontSize(9).fillColor("#666")
          .text(`fingersloth glyph sheet \u2014 ${glyphs.length} glyphs \u2014 seed ${opts.seed} \u2014 temperature ${opts.temperature}`, MARGIN, MARGIN);
      }
      const k = i % perPage;
      const x = MARGIN + (k % COLS) * CELL_W;
      const y = MARGIN + 24 + Math.floor(k / COLS) * CELL_H;
      drawCell(doc, glyphs[i], x, y, hand);
    }

    drawSpecimenPage(doc, hand);
    doc.end();
    await done;
    await rename(tmp, opts.out);
  } catch (err) {
    doc.end();
    await done.catch(() => {});
    await rm(tmp, { force: true });
    throw err;
  }
}

function category(ch: string): number {
  if (/[a-z]/.test(ch)) return 0;
  if (/[A-Z]/.test(ch)) return 1;
  if (/[0-9]/.test(ch)) return 2;
  if (ch.charCodeAt(0) < 0x80) return 3;
  if (/\p{L}/u.test(ch)) return 4;
  return 5;
}

function drawCell(doc: PDFKit.PDFDocument, g: Glyph, x: number, y: number, hand: Hand): void {
  doc.rect(x + 1, y + 1, CELL_W - 2, CELL_H - 2).lineWidth(0.3).strokeColor("#ddd").stroke();
  const code = g.char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
  doc.font("Helvetica").fontSize(6.5).fillColor("#999").text(`U+${code}`, x + 4, y + 4, { lineBreak: false });

  // Large clean skeleton with guides, control points, and stroke order.
  const base = y + 12 + METRICS.ascender * BIG;
  for (const gy of [METRICS.ascender, METRICS.capHeight, METRICS.xHeight, 0, METRICS.descender]) {
    doc.moveTo(x + 3, base - gy * BIG).lineTo(x + CELL_W - 3, base - gy * BIG)
      .lineWidth(gy === 0 ? 0.5 : 0.25).strokeColor(gy === 0 ? "#c8a0a0" : "#e2e2e2").stroke();
  }
  const ox = x + (CELL_W - (g.width * BIG)) / 2;
  const toPage = (p: Pt): Pt => ({ x: ox + p.x * BIG, y: base - p.y * BIG });

  for (const s of g.strokes) {
    drawInkStroke(doc, sampleStroke(s).map(toPage), { size: METRICS.penWidth * BIG, color: "#b9c4ea", unit: BIG });
  }
  g.strokes.forEach((s, si) => {
    const line = sampleStroke(s).map(toPage);
    if (line.length > 1) {
      doc.moveTo(line[0].x, line[0].y);
      for (const p of line.slice(1)) doc.lineTo(p.x, p.y);
      doc.lineWidth(0.4).strokeColor(INK).stroke();
    }
    s.pts.forEach((p, pi) => {
      const q = toPage(p);
      if (pi === 0) return;
      if (s.corner[pi]) doc.rect(q.x - 0.9, q.y - 0.9, 1.8, 1.8).fill("#d33");
      else doc.circle(q.x, q.y, 0.8).fill("#d33");
    });
    const start = toPage(s.pts[0]);
    doc.circle(start.x, start.y, 1.4).fill("#2a2");
    doc.fontSize(5).fillColor("#2a2").text(String(si + 1), start.x + 1.5, start.y - 6, { lineBreak: false });
  });

  // Perturbed variants at a smaller size.
  const advance = g.width + 2 * METRICS.sideBearing;
  const rowW = VARIANTS * advance * SMALL;
  let vx = x + (CELL_W - rowW) / 2;
  const vbase = y + CELL_H - 6 - -METRICS.descender * SMALL;
  for (let v = 0; v < VARIANTS; v++) {
    drawGlyph(doc, hand.perturb(g), vx + METRICS.sideBearing * SMALL, vbase, SMALL);
    vx += advance * SMALL;
  }
}

function drawGlyph(doc: PDFKit.PDFDocument, strokes: StrokeDef[], ox: number, base: number, scale: number): void {
  for (const s of strokes) {
    const line = sampleStroke(s).map((p) => ({ x: ox + p.x * scale, y: base - p.y * scale }));
    drawInkStroke(doc, line, { size: METRICS.penWidth * scale, color: INK, unit: scale });
  }
}

/** Naive layout (shape variation only), just to judge glyphs side by side at writing size. */
function drawSpecimenPage(doc: PDFKit.PDFDocument, hand: Hand): void {
  doc.addPage({ size: "A4", margin: 0 });
  doc.font("Helvetica").fontSize(9).fillColor("#666").text("Specimen (8 mm and 14 mm line height)", MARGIN, MARGIN);
  let y = MARGIN + 30;
  const maxX = A4.w - MARGIN;
  for (const lineHeightMm of [8, 14]) {
    const lineHeight = (lineHeightMm / 25.4) * 72;
    const scale = lineHeight / 13.5;
    const advance = (ch: string) => {
      const g = getGlyph(ch);
      return (g ? g.width + 2 * METRICS.sideBearing : METRICS.spaceWidth) * scale;
    };
    for (const text of SPECIMEN) {
      let x = MARGIN;
      for (const word of text.split(" ")) {
        const w = [...word].reduce((sum, ch) => sum + advance(ch), 0);
        if (x > MARGIN && x + w > maxX) {
          x = MARGIN;
          y += lineHeight;
        }
        const base = y + METRICS.ascender * scale;
        for (const ch of word) {
          const g = getGlyph(ch)!;
          drawGlyph(doc, hand.perturb(g), x + METRICS.sideBearing * scale, base, scale);
          x += advance(ch);
        }
        x += METRICS.spaceWidth * scale;
      }
      y += lineHeight;
    }
    y += lineHeight * 0.5;
  }
}
