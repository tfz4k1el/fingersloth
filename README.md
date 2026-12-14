# fingersloth

Markdown in, handwritten-looking PDF out. Every letter is drawn as vector pen
strokes: no font files. Each glyph is defined in code as strokes in writing
order, and every time a letter is written it is perturbed, so no two copies
look the same.

```
npm install
npm run build
node dist/cli.js notes.md            # or `npm link` and then: fingersloth notes.md
```

## Usage

```
fingersloth <input.md> [options]
fingersloth --glyph-sheet [-o glyphs.pdf] [--seed N] [--temperature T]
```

| Flag | Default | What it does | Example |
| --- | --- | --- | --- |
| `-o, --output <file>` | the input name, but `.pdf` | Where to write the PDF. | `-o notes.pdf` |
| `--temperature <n>` | `0.5` | How much each letter’s *shape* changes. `0` = clean, identical letters; higher = wobblier/more distorted strokes. | `--temperature 1.2` |
| `--messiness <n>` | `0.4` | How much the *writing* wanders: slant, letter size, baseline (up/down), and spacing drift across lines/words/letters. `0` = neat, sits on the line. | `--messiness 0` |
| `--ink <#hex>` | `#1a2a6c` | Ink colour, as a hex colour code. | `--ink "#222222"` |
| `--paper <kind>` | `plain` | Background: `plain`, `ruled` (lines + margin), `dotted`, or `grid`. | `--paper ruled` |
| `--page <size>` | `a4` | Page size: `a4`, `letter`, or `a5`. | `--page letter` |
| `--margin <mm>` | `20` | Empty border around the page, in millimetres. | `--margin 15` |
| `--line-height <mm>` | `8` | Distance between writing lines, in millimetres. Writing is placed on these lines (so it lines up with ruled/grid paper). | `--line-height 10` |
| `--letter-spacing <mm>` | `0` | Extra space added between letters (millimetres). Can be a small negative value to tighten. | `--letter-spacing 0.2` |
| `--seed <n\|text\|random>` | `random` | The random seed. Same seed + same settings + same input = identical output. The program prints the seed it used, so you can reuse it. | `--seed 42` |
| `--glyph-sheet` | off | Instead of converting Markdown, generate a reference sheet showing every glyph (stroke order, control points, and a few varied copies). | `--glyph-sheet -o glyphs.pdf` |
| `-h, --help` | | Show help. | `-h` |
| `-v, --version` | | Show version. | `-v` |

Before anything is drawn, fingersloth prints every resolved setting, including
the seed (pass it back with `--seed` to get the identical page again). It then
shows a progress bar while drawing.

* **Missing glyphs.** If the document contains characters without a glyph,
  all of them are listed (with code points and source lines) and the program
  exits before rendering. TeX errors in formulas are reported the same way.
* **Ctrl+C.** The PDF is written to a hidden temporary file next to the output
  and only renamed into place once complete. Interrupting removes the temporary
  file, so no partial PDF is left behind and an existing output file is not
  touched.

Supported Markdown: paragraphs, emphasis/strong, links (underlined), headings
(h1/h2 underlined), ordered/unordered/nested lists, block quotes, code blocks,
thematic breaks, inline `$...$` and display `$$...$$` math. Images and raw HTML
are skipped.

## How it works

### Glyphs (`src/glyphs/`)

Glyphs live in `font.ts` (ASCII) and `font-extra.ts` (Greek, math symbols,
accents) as compact stroke strings:

```ts
v: [3.2, "0,5 !1.6,0 !3.2,5"],          // one stroke, sharp corners at the "!" points
i: [0.8, "0.4,5 0.4,0 | 0.4,6.6"],      // "|" separates strokes; one point = a dot
```

Units: baseline 0, x-height 5, caps 7, ascender 7.5, descender −2.5. Points
are passed through by a centripetal Catmull-Rom spline (no cusps or loops
between points), split at corners. Accented letters (é, ñ, Å, ç, ...) are
composed from a base letter and combining marks. `--glyph-sheet` shows every
glyph with its control points, stroke order and a few perturbed copies.

### Variation (`src/variation.ts`)

Every varying quantity is a correlated drift:

```
x = rho * prev + sqrt(1 - rho^2) * noise      (clamped to ±2.5)
```

where the noise is Student's t (5 degrees of freedom, rescaled to unit
variance), so the drift is mostly calm with an occasional larger wobble.

* `--messiness` scales slant, size, baseline offset and letter spacing.
  Each is the sum of a line-level, a word-level and a letter-level drift,
  so whole lines and words wander together and letters jitter within them.
  Word gaps, line tilt and left-margin wander drift as well.
* `--temperature` scales the letter shape: a per-letter width/height drift,
  a per-stroke offset drift (carried across strokes and letters), and a
  per-control-point drift along each stroke.
* The seed also picks the writer's habitual slant.

### Ink (`src/ink.ts`)

Along each stroke the curvature `k` is estimated (Menger curvature, in font
units), pen speed is `v = K * k^(-1/3)` clamped to `[0.55, 2.0]`, and slower
speed maps to slightly higher pressure (0.38–0.62). The pressures go to
perfect-freehand with `simulatePressure: false`, giving roughly ±7% width:
curves and corners a touch heavier, straight runs a touch lighter.

### Layout (`src/layout.ts`)

Markdown is parsed with remark (+ remark-math) into blocks. Lines are broken
greedily using the actual varied letter widths. Baselines always land on
multiples of the line height, so writing sits on the rules of ruled paper and
on grid lines/dot rows (spaced half a line) of grid and dotted paper. Tall
lines (headings, fractions) take as many rules as they need.

### Math (`src/math.ts`)

MathJax typesets the TeX to SVG purely to find out where things go: for each
character it reports position, size and ink box, plus the rules (fraction
bars, radical overlines). fingersloth then draws its own glyphs in those
slots: letters sit on MathJax's baseline, operators are centred on its box,
and delimiters, radicals, big operators and arrows are stretched to fill it,
including multi-piece stretchy delimiters. Styled alphabets map back to plain
letters (`\mathbf` drawn with a heavier pen, `\mathbb` with a doubled stem).

## Development

```
npm run dev -- examples/sample.md --seed 1     # run from source
npm run preview -- -o glyphs.pdf               # glyph sheet from source
npm run typecheck
```
