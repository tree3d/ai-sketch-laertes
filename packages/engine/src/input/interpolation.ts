import type { Dab } from './types';

/** Number of arc-length samples per control segment (fixed, not per-length). */
const ARC_STEPS = 32;

export interface CurvePoint {
  x: number;
  y: number;
}

/** Catmull-Rom spline between p1 and p2, using p0/p3 as neighbors. */
export function catmullRom(
  p0: CurvePoint,
  p1: CurvePoint,
  p2: CurvePoint,
  p3: CurvePoint,
  t: number,
): CurvePoint {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x:
      0.5 *
      (2 * p1.x +
        (-p0.x + p2.x) * t +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y:
      0.5 *
      (2 * p1.y +
        (-p0.y + p2.y) * t +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Closest arc-length parameter for a target length within one segment. */
function arcToT(ts: readonly number[], arcs: readonly number[], target: number): number {
  for (let k = 1; k < arcs.length; k++) {
    if (arcs[k]! >= target) {
      const a0 = arcs[k - 1]!;
      const a1 = arcs[k]!;
      const frac = a1 === a0 ? 0 : (target - a0) / (a1 - a0);
      return ts[k - 1]! + frac * (ts[k]! - ts[k - 1]!);
    }
  }
  return 1;
}

/**
 * Walks one Catmull-Rom segment (p1→p2, neighbours p0/p3) and emits a dab at
 * every `spacing` of arc length, carrying the leftover distance so spacing
 * stays uniform across segment boundaries. `carry` is the distance from the
 * last emitted dab to this segment's start. Position comes from the spline;
 * pressure/tilt/twist/angles/time are interpolated linearly.
 */
export function resampleSegment(
  p0: CurvePoint,
  p1: Dab,
  p2: Dab,
  p3: CurvePoint,
  spacing: number,
  carry: number,
): { dabs: Dab[]; carry: number } {
  const ts: number[] = [0];
  const arcs: number[] = [0];
  let prev = catmullRom(p0, p1, p2, p3, 0);
  let cum = 0;
  for (let k = 1; k <= ARC_STEPS; k++) {
    const t = k / ARC_STEPS;
    const pt = catmullRom(p0, p1, p2, p3, t);
    cum += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    ts.push(t);
    arcs.push(cum);
    prev = pt;
  }
  const segLen = cum;

  const dabs: Dab[] = [];
  if (segLen > 0) {
    let target = spacing - carry;
    while (target <= segLen - 1e-9) {
      const t = arcToT(ts, arcs, target);
      const pos = catmullRom(p0, p1, p2, p3, t);
      dabs.push({
        x: pos.x,
        y: pos.y,
        pressure: lerp(p1.pressure, p2.pressure, t),
        tiltX: lerp(p1.tiltX, p2.tiltX, t),
        tiltY: lerp(p1.tiltY, p2.tiltY, t),
        twist: lerp(p1.twist, p2.twist, t),
        altitude: lerp(p1.altitude, p2.altitude, t),
        azimuth: lerp(p1.azimuth, p2.azimuth, t),
        time: lerp(p1.time, p2.time, t),
      });
      target += spacing;
    }
    carry = segLen - (target - spacing);
  }
  return { dabs, carry };
}

/**
 * Walks every segment of a contiguous run of control points, emitting dabs at
 * `spacing` from `startCarry`. `firstP0` is the control point before `ctrl[0]`
 * (or null to clamp the very first segment to `ctrl[0]`). When
 * `includeEndpoint` is true, the final control point is appended verbatim if it
 * is not already the last dab. This is the shared core behind the batch
 * `resampleDabs` and the incremental resampler, so the two never diverge.
 */
export function resampleSegments(
  ctrl: readonly Dab[],
  spacing: number,
  startCarry: number,
  firstP0: Dab | null,
  includeEndpoint: boolean,
): { dabs: Dab[]; carry: number } {
  const n = ctrl.length;
  const dabs: Dab[] = [];
  let carry = startCarry;
  for (let i = 0; i < n - 1; i++) {
    const p0 = i === 0 ? (firstP0 ?? ctrl[0]!) : ctrl[i - 1]!;
    const p1 = ctrl[i]!;
    const p2 = ctrl[i + 1]!;
    const p3 = ctrl[Math.min(n - 1, i + 2)]!;
    const seg = resampleSegment(p0, p1, p2, p3, spacing, carry);
    dabs.push(...seg.dabs);
    carry = seg.carry;
  }
  if (includeEndpoint && n > 0) {
    const last = ctrl[n - 1]!;
    const lastDab = dabs[dabs.length - 1];
    if (!lastDab || Math.hypot(last.x - lastDab.x, last.y - lastDab.y) > 1e-6) {
      dabs.push({ ...last });
    }
  }
  return { dabs, carry };
}

/**
 * Catmull-Rom through the control dabs, then arc-length resampling at `spacing`.
 * Positions come from the spline; pressure/tilt/twist/angles/time
 * are interpolated linearly along it. The first and last dabs are always the
 * first and last control points (endpoints preserved exactly).
 */
export function resampleDabs(control: readonly Dab[], spacing: number): Dab[] {
  const n = control.length;
  if (n === 0) return [];
  if (n === 1 || spacing <= 0) return [...control];
  const seg = resampleSegments(control, spacing, 0, null, true);
  return [{ ...control[0]! }, ...seg.dabs];
}
