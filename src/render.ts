import { createWriteStream } from "node:fs";
import PDFDocument from "pdfkit";
import { apply } from "./geometry.js";
import { sampleStroke } from "./glyphs/spline.js";
import { drawInkStroke } from "./ink.js";
import type { Page, PageGeometry } from "./layout.js";

export type Paper = "plain" | "ruled" | "dotted" | "grid";

export interface RenderOptions {
  path: string;
  geometry: PageGeometry;
  paper: Paper;
  ink: string;
  title: string;
  /** Called after each drawn item. */
  onProgress: (done: number, page: number) => void;
  /** Checked regularly; rendering stops with AbortError once it returns true. */
  aborted: () => boolean;
}

export class AbortError extends Error {
  constructor() {
    super("aborted");
  }
}

const SAMPLE_STEP = 0.12; // font units between centerline samples

export function countItems(pages: Page[]): number {
  return pages.reduce((n, p) => n + p.items.length, 0);
}

/** Draw all pages into a PDF at `opts.path`. The caller owns cleanup of that file. */
export async function renderPdf(pages: Page[], opts: RenderOptions): Promise<void> {
  const g = opts.geometry;
  const doc = new PDFDocument({
    size: [g.width, g.height],
    margin: 0,
    autoFirstPage: false,
    info: { Title: opts.title, Creator: "fingersloth" },
  });
  const stream = createWriteStream(opts.path);
  const finished = new Promise<void>((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
  doc.pipe(stream);

  try {
    let done = 0;
    let lastYield = Date.now();
    for (let pi = 0; pi < pages.length; pi++) {
      doc.addPage({ size: [g.width, g.height], margin: 0 });
      drawPaper(doc, g, opts.paper);
      for (const item of pages[pi].items) {
        const style = { size: item.pen, color: opts.ink, unit: g.unit };
        if (item.kind === "glyph") {
          for (const s of item.strokes) {
            const placed = { corner: s.corner, pts: s.pts.map((p) => apply(item.m, p)) };
            drawInkStroke(doc, sampleStroke(placed, SAMPLE_STEP * g.unit), style);
          }
        } else {
          drawInkStroke(doc, sampleStroke(item.stroke, SAMPLE_STEP * g.unit), style);
        }
        opts.onProgress(++done, pi + 1);
        if (Date.now() - lastYield > 30) {
          // Let signals (Ctrl+C) and stream writes through.
          await new Promise((r) => setImmediate(r));
          lastYield = Date.now();
          if (opts.aborted()) throw new AbortError();
        }
      }
    }
    if (opts.aborted()) throw new AbortError();
    doc.end();
    await finished;
  } catch (err) {
    doc.unpipe(stream);
    stream.destroy();
    await new Promise((r) => stream.once("close", r));
    throw err;
  }
}

function drawPaper(doc: PDFKit.PDFDocument, g: PageGeometry, paper: Paper): void {
  if (paper === "plain") return;
  doc.save();
  const lh = g.lineHeight;
  if (paper === "ruled") {
    for (let y = g.margin + lh; y <= g.height - g.margin + 0.01; y += lh) {
      doc.moveTo(0, y).lineTo(g.width, y);
    }
    doc.lineWidth(0.5).strokeColor("#a9c1e6").stroke();
    const mx = g.margin - 0.4 * lh;
    doc.moveTo(mx, 0).lineTo(mx, g.height).lineWidth(0.6).strokeColor("#e7a3a3").stroke();
  } else {
    // Half a line apart, aligned so baselines fall on grid lines / dot rows.
    const step = lh / 2;
    const x0 = g.margin % step;
    const y0 = g.margin % step;
    if (paper === "grid") {
      for (let x = x0; x <= g.width; x += step) doc.moveTo(x, 0).lineTo(x, g.height);
      for (let y = y0; y <= g.height; y += step) doc.moveTo(0, y).lineTo(g.width, y);
      doc.lineWidth(0.35).strokeColor("#c9d6ea").stroke();
    } else {
      for (let x = x0; x <= g.width; x += step) {
        for (let y = y0; y <= g.height; y += step) doc.circle(x, y, 0.5);
      }
      doc.fill("#a7b3c6");
    }
  }
  doc.restore();
}
