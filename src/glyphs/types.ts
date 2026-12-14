export interface Pt {
  x: number;
  y: number;
}

/**
 * One pen stroke: the spline control points in writing order.
 * The curve passes through every point. `corner[i]` marks a sharp turn
 * (the spline is split there instead of being smoothed through it).
 * A stroke with a single point is a dot.
 */
export interface StrokeDef {
  pts: Pt[];
  corner: boolean[];
}

export interface Glyph {
  char: string;
  /** Ink body width in font units (advance = width + 2 * side bearing). */
  width: number;
  strokes: StrokeDef[];
}
