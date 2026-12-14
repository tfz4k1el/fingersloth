import { randomInt } from "node:crypto";

/** Seeded PRNG (sfc32) with a few distributions on top. */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;
  private spare: number | null = null;

  constructor(seed: number) {
    this.a = 0x9e3779b9;
    this.b = 0x243f6a88;
    this.c = 0xb7e15162;
    this.d = seed >>> 0;
    for (let i = 0; i < 16; i++) this.next();
  }

  /** Uniform in [0, 1). */
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  /** Standard normal (Box-Muller). */
  normal(): number {
    if (this.spare !== null) {
      const s = this.spare;
      this.spare = null;
      return s;
    }
    let u = 0;
    while (u === 0) u = this.next();
    const v = this.next();
    const r = Math.sqrt(-2 * Math.log(u));
    this.spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  }

  /** Student's t with `nu` degrees of freedom, rescaled to unit variance (nu > 2). */
  studentT(nu: number): number {
    let chi2 = 0;
    for (let i = 0; i < nu; i++) {
      const z = this.normal();
      chi2 += z * z;
    }
    const t = this.normal() / Math.sqrt(chi2 / nu);
    return t * Math.sqrt((nu - 2) / nu);
  }

  /** Derive an independent generator, e.g. one per glyph use. */
  fork(): Rng {
    return new Rng((this.next() * 4294967296) >>> 0);
  }
}

/** "random" -> fresh seed; integers are used as-is; other strings are hashed. */
export function resolveSeed(input: string | undefined): number {
  if (input === undefined || input === "random") return randomInt(0, 2 ** 31);
  if (/^\d+$/.test(input)) return Number(input) >>> 0;
  let h = 2166136261;
  for (const ch of input) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
