/**
 * Font units: y points up, baseline at 0.
 * One unit is scaled at render time relative to the line height.
 */
export const METRICS = {
  xHeight: 5,
  capHeight: 7,
  ascender: 7.5,
  descender: -2.5,
  sideBearing: 0.55,
  spaceWidth: 2.9,
  /** Nominal pen width, in font units. */
  penWidth: 0.62,
} as const;
