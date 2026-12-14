import { basename, extname, join, dirname, resolve } from "node:path";
import { resolveSeed } from "./random.js";
import type { Paper } from "./render.js";

export const PAGES = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
  a5: { width: 148, height: 210 },
} as const;
export type PageName = keyof typeof PAGES;
export const PAPERS: Paper[] = ["plain", "ruled", "dotted", "grid"];

export const DEFAULTS = {
  temperature: "0.5",
  messiness: "0.4",
  ink: "#1a2a6c",
  paper: "plain",
  page: "a4",
  margin: "20",
  "line-height": "8",
  "letter-spacing": "0",
  seed: "random",
} as const;

export interface Settings {
  input: string;
  output: string;
  temperature: number;
  messiness: number;
  ink: string;
  paper: Paper;
  page: PageName;
  /** Millimetres. */
  margin: number;
  lineHeight: number;
  letterSpacing: number;
  seed: number;
  seedWasRandom: boolean;
}

export class UsageError extends Error {}

export type RawOptions = Partial<Record<keyof typeof DEFAULTS | "output", string>>;

export function resolveSettings(input: string, raw: RawOptions): Settings {
  const opt = (k: keyof typeof DEFAULTS) => raw[k] ?? DEFAULTS[k];

  const paper = opt("paper").toLowerCase() as Paper;
  if (!PAPERS.includes(paper)) throw new UsageError(`--paper must be one of ${PAPERS.join(", ")} (got "${opt("paper")}")`);
  const page = opt("page").toLowerCase() as PageName;
  if (!(page in PAGES)) throw new UsageError(`--page must be one of ${Object.keys(PAGES).join(", ")} (got "${opt("page")}")`);

  const ink = opt("ink").trim().toLowerCase();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(ink)) throw new UsageError(`--ink must be a hex colour like "#1a2a6c" (got "${opt("ink")}")`);

  const temperature = number("temperature", opt("temperature"), 0, 5);
  const messiness = number("messiness", opt("messiness"), 0, 5);
  const lineHeight = number("line-height", opt("line-height"), 3, 60);
  const letterSpacing = number("letter-spacing", opt("letter-spacing"), -2, 20);
  const { width, height } = PAGES[page];
  const maxMargin = Math.min(width, height) / 2 - 2 * lineHeight;
  const margin = number("margin", opt("margin"), 0, Math.max(0, Math.floor(maxMargin)));

  const seedText = opt("seed").trim();
  const output = raw.output ?? defaultOutput(input);
  if (resolve(output) === resolve(input)) throw new UsageError("output would overwrite the input file");

  return {
    input,
    output,
    temperature,
    messiness,
    ink,
    paper,
    page,
    margin,
    lineHeight,
    letterSpacing,
    seed: resolveSeed(seedText),
    seedWasRandom: seedText === "random",
  };
}

function number(name: string, text: string, min: number, max: number): number {
  const v = Number(text.trim());
  if (text.trim() === "" || !Number.isFinite(v)) throw new UsageError(`--${name} must be a number (got "${text}")`);
  if (v < min || v > max) throw new UsageError(`--${name} must be between ${min} and ${max} (got ${v})`);
  return v;
}

function defaultOutput(input: string): string {
  const ext = extname(input);
  return join(dirname(input), `${basename(input, ext)}.pdf`);
}

export function describeSettings(s: Settings, version: string): string {
  const p = PAGES[s.page];
  const rows: [string, string][] = [
    ["input", s.input],
    ["output", s.output],
    ["temperature", String(s.temperature)],
    ["messiness", String(s.messiness)],
    ["ink", s.ink],
    ["paper", s.paper],
    ["page", `${s.page} (${p.width} \u00D7 ${p.height} mm)`],
    ["margin", `${s.margin} mm`],
    ["line-height", `${s.lineHeight} mm`],
    ["letter-spacing", `${s.letterSpacing} mm`],
    ["seed", `${s.seed}${s.seedWasRandom ? " (random; pass --seed " + s.seed + " to reproduce)" : ""}`],
  ];
  return [`fingersloth ${version}`, ...rows.map(([k, v]) => `  ${k.padEnd(16)}${v}`)].join("\n");
}
