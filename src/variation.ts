import type { Glyph, StrokeDef } from "./glyphs/index.js";
import type { Rng } from "./random.js";

const NU = 5; // Student's t degrees of freedom: mostly calm, occasionally a bigger wobble
const LIMIT = 2.5; // clamp, in standard deviations

/**
 * A correlated drift: x = rho * prev + sqrt(1 - rho^2) * noise, clamped.
 * Noise is Student's t with unit variance, so x is (roughly) unit variance too;
 * callers multiply by the amplitude they want.
 */
export class Drift {
  private x: number;
  private readonly k: number;

  constructor(private readonly rng: Rng, private readonly rho: number) {
    this.k = Math.sqrt(1 - rho * rho);
    this.x = clamp(rng.studentT(NU), -LIMIT, LIMIT);
  }

  step(): number {
    this.x = clamp(this.rho * this.x + this.k * this.rng.studentT(NU), -LIMIT, LIMIT);
    return this.x;
  }
}

/** One drift per level (line, word, letter), each with its own correlation and amplitude. */
class Levels {
  private readonly line: Drift;
  private readonly word: Drift;
  private readonly letter: Drift;

  constructor(rng: Rng, private readonly sd: { line: number; word: number; letter: number }) {
    this.line = new Drift(rng, 0.55);
    this.word = new Drift(rng, 0.6);
    this.letter = new Drift(rng, 0.55);
  }

  nextLine(): number {
    return this.line.step() * this.sd.line;
  }
  nextWord(): number {
    return this.word.step() * this.sd.word;
  }
  nextLetter(): number {
    return this.letter.step() * this.sd.letter;
  }
}

export interface LineVars {
  slant: number; // degrees
  size: number; // log scale
  dy: number; // font units, up
  tilt: number; // radians
  xShift: number; // font units
}

export interface WordVars {
  slant: number;
  size: number;
  dy: number;
  spacing: number; // font units between letters
  gap: number; // relative change of the following space
}

export interface LetterVars {
  slant: number;
  size: number;
  dy: number;
  spacing: number;
}

export interface LetterPose {
  /** Lean, radians (positive leans right). */
  slant: number;
  /** Size multiplier. */
  scale: number;
  /** Baseline offset, font units (up). */
  dy: number;
  /** Extra space after the letter, font units. */
  spacing: number;
}

/**
 * The writer. `messiness` drives slant, size, baseline and spacing drift
 * across lines, words and letters; `temperature` drives how much each
 * letter's shape departs from its skeleton, with drift across strokes.
 */
export class Hand {
  readonly baseSlant: number; // degrees, this writer's habitual lean
  private readonly slant: Levels;
  private readonly size: Levels;
  private readonly dy: Levels;
  private readonly spacing: Levels;
  private readonly gap: Drift;
  private readonly tilt: Drift;
  private readonly xShift: Drift;

  private readonly shapeW: Drift;
  private readonly shapeH: Drift;
  private readonly strokeX: Drift;
  private readonly strokeY: Drift;
  private readonly pointX: Drift;
  private readonly pointY: Drift;
  private readonly wobble: Drift;

  constructor(private readonly rng: Rng, readonly temperature: number, readonly messiness: number) {
    const m = messiness;
    this.baseSlant = clamp(3 + 2.5 * rng.normal(), -2, 8);
    this.slant = new Levels(rng, { line: 2.0 * m, word: 1.6 * m, letter: 2.2 * m });
    this.size = new Levels(rng, { line: 0.035 * m, word: 0.04 * m, letter: 0.05 * m });
    this.dy = new Levels(rng, { line: 0.35 * m, word: 0.45 * m, letter: 0.4 * m });
    this.spacing = new Levels(rng, { line: 0, word: 0.25 * m, letter: 0.4 * m });
    this.gap = new Drift(rng, 0.5);
    this.tilt = new Drift(rng, 0.6);
    this.xShift = new Drift(rng, 0.5);

    this.shapeW = new Drift(rng, 0.3);
    this.shapeH = new Drift(rng, 0.3);
    this.strokeX = new Drift(rng, 0.45);
    this.strokeY = new Drift(rng, 0.45);
    this.pointX = new Drift(rng, 0.5);
    this.pointY = new Drift(rng, 0.5);
    this.wobble = new Drift(rng, 0.85);
  }

  newLine(): LineVars {
    const m = this.messiness;
    return {
      slant: this.slant.nextLine(),
      size: this.size.nextLine(),
      dy: this.dy.nextLine(),
      tilt: (this.tilt.step() * 0.45 * m * Math.PI) / 180,
      xShift: this.xShift.step() * 0.6 * m,
    };
  }

  newWord(): WordVars {
    return {
      slant: this.slant.nextWord(),
      size: this.size.nextWord(),
      dy: this.dy.nextWord(),
      spacing: this.spacing.nextWord(),
      gap: this.gap.step() * 0.22 * this.messiness,
    };
  }

  newLetter(): LetterVars {
    return {
      slant: this.slant.nextLetter(),
      size: this.size.nextLetter(),
      dy: this.dy.nextLetter(),
      spacing: this.spacing.nextLetter(),
    };
  }

  pose(line: LineVars, word: WordVars, letter: LetterVars, extraSlantDeg = 0): LetterPose {
    const slantDeg = this.baseSlant + line.slant + word.slant + letter.slant + extraSlantDeg;
    return {
      slant: (slantDeg * Math.PI) / 180,
      scale: Math.exp(line.size + word.size + letter.size),
      dy: line.dy + word.dy + letter.dy,
      spacing: word.spacing + letter.spacing,
    };
  }

  /**
   * A fresh copy of the glyph's strokes, as written this time.
   * `amount` scales the effect (used for glyphs that will be stretched).
   */
  perturb(glyph: Glyph, strokes: StrokeDef[] = glyph.strokes, amount = 1): StrokeDef[] {
    const t = this.temperature * amount;
    const w = Math.exp(this.shapeW.step() * 0.06 * t);
    const h = Math.exp(this.shapeH.step() * 0.04 * t);
    const cx = glyph.width / 2;
    const pointSd = 0.26 * t;
    const strokeSd = 0.16 * t;
    return strokes.map((s) => {
      const sx = this.strokeX.step() * strokeSd;
      const sy = this.strokeY.step() * strokeSd;
      return {
        corner: s.corner,
        pts: s.pts.map((p) => ({
          x: cx + (p.x - cx) * w + sx + this.pointX.step() * pointSd,
          y: p.y * h + sy + this.pointY.step() * pointSd,
        })),
      };
    });
  }

  /**
   * Control points for a hand-drawn straight line (rules, underlines),
   * in the same units as the endpoints. `unit` is the size of one font unit.
   */
  line(x0: number, y0: number, x1: number, y1: number, unit: number): StrokeDef {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(2, Math.ceil(len / (5 * unit)) + 1);
    const nx = -(y1 - y0) / (len || 1);
    const ny = (x1 - x0) / (len || 1);
    const amp = (0.12 + 0.25 * this.messiness + 0.1 * this.temperature) * unit;
    const bow = this.rng.normal() * (0.2 + 0.5 * this.messiness) * unit;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const off = this.wobble.step() * amp + bow * Math.sin(Math.PI * u);
      pts.push({ x: x0 + (x1 - x0) * u + nx * off, y: y0 + (y1 - y0) * u + ny * off });
    }
    return { pts, corner: pts.map(() => false) };
  }
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
