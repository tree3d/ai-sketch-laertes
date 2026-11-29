import type { PointerKind } from './types';

/** A monotonic mapping from raw 0–1 pressure to normalized 0–1 pressure. */
export type PressureCurve = (input: number) => number;

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** A power curve `out = in^exponent` (low-end boost when exponent < 1). */
export function createPowerCurve(exponent: number): PressureCurve {
  return (input) => Math.pow(clamp01(input), exponent);
}

/** A monotonic piecewise-linear curve through sorted (in, out) control points. */
export function createMonotonicCurve(
  points: readonly (readonly [number, number])[],
): PressureCurve {
  if (points.length === 0) return (input) => clamp01(input);
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  return (input) => {
    const x = clamp01(input);
    const first = sorted[0]!;
    if (x <= first[0]) return clamp01(first[1]);
    const last = sorted[sorted.length - 1]!;
    if (x >= last[0]) return clamp01(last[1]);
    for (let i = 1; i < sorted.length; i++) {
      const p = sorted[i]!;
      if (x <= p[0]) {
        const q = sorted[i - 1]!;
        const frac = (x - q[0]) / (p[0] - q[0]);
        return clamp01(q[1] + (p[1] - q[1]) * frac);
      }
    }
    return clamp01(last[1]);
  };
}

/** Default Redmi Smart Pen profile: out = in^0.6 for a low-end boost. */
export const REDMI_SMART_PEN_CURVE: PressureCurve = createPowerCurve(0.6);

/**
 * The raw pressure value a pointer contributes before the curve. A pressed
 * mouse is 0.5, a touch with no reported pressure is 0.5, and a pen reports
 * its real pressure.
 */
export function sourcePressure(pointerType: PointerKind, rawPressure: number): number {
  if (pointerType === 'mouse') return 0.5;
  if (pointerType === 'touch') return rawPressure > 0 ? clamp01(rawPressure) : 0.5;
  return clamp01(rawPressure);
}

/**
 * Normalized pressure. Pen pressure runs through the curve (low-end boost);
 * mouse and touch pressures are passed through unchanged.
 */
export function normalizePressure(
  pointerType: PointerKind,
  rawPressure: number,
  curve: PressureCurve = REDMI_SMART_PEN_CURVE,
): number {
  const source = sourcePressure(pointerType, rawPressure);
  return pointerType === 'pen' ? curve(source) : source;
}

/** Derives altitude/azimuth (radians) from raw tilt (degrees). */
export function tiltToAltitudeAzimuth(
  tiltXDeg: number,
  tiltYDeg: number,
): { altitude: number; azimuth: number } {
  const tx = Math.tan((tiltXDeg * Math.PI) / 180);
  const ty = Math.tan((tiltYDeg * Math.PI) / 180);
  // Perpendicular pen (tilt 0,0) → altitude π/2; a flat pen → 0.
  const altitude = Math.atan(1 / Math.hypot(tx, ty));
  const azimuth = Math.atan2(ty, tx);
  return { altitude, azimuth };
}
