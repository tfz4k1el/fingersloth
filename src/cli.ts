#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { layoutDocument, geometryFor, prepare } from "./convert.js";
import { writeGlyphSheet } from "./preview.js";
import { ProgressBar } from "./progress.js";
import { resolveSeed } from "./random.js";
import { AbortError, countItems, renderPdf } from "./render.js";
import { DEFAULTS, describeSettings, resolveSettings, UsageError, type RawOptions } from "./settings.js";

const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const HELP = `fingersloth ${VERSION} \u2014 Markdown to a handwritten-looking PDF, drawn as vector pen strokes.

Usage
  fingersloth <input.md> [options]
  fingersloth --glyph-sheet [-o glyphs.pdf] [--seed N] [--temperature T]

Options
  -o, --output <file>        output PDF (default: input name with .pdf)
  --temperature <n>          letter shape variation            (default ${DEFAULTS.temperature})
  --messiness <n>            slant, size, baseline and spacing drift (default ${DEFAULTS.messiness})
  --ink <#hex>               ink colour                        (default "${DEFAULTS.ink}")
  --paper <kind>             plain | ruled | dotted | grid     (default ${DEFAULTS.paper})
  --page <size>              a4 | letter | a5                  (default ${DEFAULTS.page})
  --margin <mm>              page margin                       (default ${DEFAULTS.margin})
  --line-height <mm>         distance between lines            (default ${DEFAULTS["line-height"]})
  --letter-spacing <mm>      added to natural letter spacing   (default ${DEFAULTS["letter-spacing"]})
  --seed <n|text|random>     random seed                       (default ${DEFAULTS.seed})
  --glyph-sheet              write a sheet of all glyphs instead of converting
  -h, --help                 show this help
  -v, --version              show the version
`;

let tempPath: string | null = null;
let interrupted = false;

function removeTemp(): void {
  if (tempPath) {
    rmSync(tempPath, { force: true });
    tempPath = null;
  }
}

function onSignal(): void {
  if (interrupted) {
    // Second Ctrl+C: stop right away.
    removeTemp();
    process.exit(130);
  }
  interrupted = true;
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        output: { type: "string", short: "o" },
        temperature: { type: "string" },
        messiness: { type: "string" },
        ink: { type: "string" },
        paper: { type: "string" },
        page: { type: "string" },
        margin: { type: "string" },
        "line-height": { type: "string" },
        "letter-spacing": { type: "string" },
        seed: { type: "string" },
        "glyph-sheet": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    return usage((err as Error).message);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }

  if (values["glyph-sheet"]) {
    const out = values.output ?? "glyphs.pdf";
    const seed = resolveSeed(values.seed);
    const temperature = Number(values.temperature ?? DEFAULTS.temperature);
    if (!Number.isFinite(temperature) || temperature < 0) return usage("--temperature must be a non-negative number");
    console.log(`fingersloth ${VERSION}: glyph sheet, seed ${seed}, temperature ${temperature}`);
    await writeGlyphSheet({ out, seed, temperature });
    console.log(`Wrote ${out}`);
    return 0;
  }

  if (positionals.length !== 1) return usage(positionals.length ? "expected a single input file" : "missing input file");
  const input = positionals[0];

  let settings;
  try {
    settings = resolveSettings(input, values as RawOptions);
  } catch (err) {
    if (err instanceof UsageError) return usage(err.message);
    throw err;
  }

  console.log(describeSettings(settings, VERSION));
  console.log("");

  if (!existsSync(input) || !statSync(input).isFile()) return fail(`cannot read input file "${input}"`);
  if (!existsSync(dirname(settings.output) || ".")) return fail(`output folder "${dirname(settings.output)}" does not exist`);
  const source = await readFile(input, "utf8");

  const prepared = prepare(source);
  if (!prepared.ok) {
    for (const { kind, messages } of prepared.problems) {
      const head =
        kind === "glyphs"
          ? `${messages.length} character${messages.length > 1 ? "s have" : " has"} no glyph:`
          : `${messages.length} formula${messages.length > 1 ? "s" : ""} could not be typeset:`;
      console.error(`error: ${head}`);
      for (const m of messages) console.error(`  ${m}`);
    }
    console.error("Nothing was rendered.");
    return 1;
  }
  for (const w of prepared.doc.warnings) console.error(`warning: ${w}`);
  if (interrupted) return abort();

  const pages = layoutDocument(prepared.doc, settings);
  if (interrupted) return abort();

  const total = countItems(pages);
  const bar = new ProgressBar(total, pages.length);
  tempPath = join(dirname(settings.output), `.${basename(settings.output)}.${process.pid}.part`);
  try {
    await renderPdf(pages, {
      path: tempPath,
      geometry: geometryFor(settings),
      paper: settings.paper,
      ink: settings.ink,
      title: basename(input),
      onProgress: (done, page) => bar.update(done, page),
      aborted: () => interrupted,
    });
  } catch (err) {
    bar.clear();
    removeTemp();
    if (err instanceof AbortError) return abort();
    throw err;
  }
  bar.finish();

  try {
    await rename(tempPath, settings.output);
  } catch (err) {
    removeTemp();
    const code = (err as NodeJS.ErrnoException).code;
    const hint = code === "EBUSY" || code === "EPERM" ? " (is it open in another program?)" : "";
    return fail(`could not write "${settings.output}"${hint}: ${(err as Error).message}`);
  }
  tempPath = null;
  console.log(`Wrote ${settings.output} (${pages.length} page${pages.length > 1 ? "s" : ""})`);
  return 0;
}

function usage(message: string): number {
  console.error(`error: ${message}\n`);
  console.error(HELP);
  return 2;
}

function fail(message: string): number {
  console.error(`error: ${message}`);
  return 1;
}

function abort(): number {
  removeTemp();
  console.error("\nInterrupted \u2014 no PDF was written.");
  return 130;
}

process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
process.on("exit", removeTemp);

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    removeTemp();
    console.error(`error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    process.exit(1);
  },
);
