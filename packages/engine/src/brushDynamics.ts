import type { BrushPreset, CurvePoints, DynamicSource, DynamicTarget } from '@ai-sketch/shared';
import type { Dab } from './input/types';

const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Monotone cubic Hermite interpolation; never overshoots monotone handles. */
export function evaluateCurve(points: CurvePoints, x: number): number {
  x = clamp(x);
  let i = 0;
  while (i < points.length - 2 && points[i + 1]![0] < x) i++;
  const [x0, y0] = points[i]!;
  const [x1, y1] = points[i + 1]!;
  const d = (y1 - y0) / (x1 - x0);
  const previous = i > 0 ? (y0 - points[i - 1]![1]) / (x0 - points[i - 1]![0]) : d;
  const next = i + 2 < points.length ? (points[i + 2]![1] - y1) / (points[i + 2]![0] - x1) : d;
  const m0 = previous * d <= 0 ? 0 : (2 * previous * d) / (previous + d);
  const m1 = next * d <= 0 ? 0 : (2 * next * d) / (next + d);
  const t = (x - x0) / (x1 - x0);
  const t2 = t * t;
  const t3 = t2 * t;
  return clamp(
    (2 * t3 - 3 * t2 + 1) * y0 +
      (t3 - 2 * t2 + t) * (x1 - x0) * m0 +
      (-2 * t3 + 3 * t2) * y1 +
      (t3 - t2) * (x1 - x0) * m1,
  );
}

/** xorshift32 is cheap and stable across browsers for byte-exact replay. */
export function seededRandom(seed: number): () => number {
  let state = seed | 0 || 0x6d2b79f5;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

export interface DynamicDab extends Dab {
  diameter: number;
  alpha: number;
  angle: number;
  roundness: number;
  grainDepth: number;
  hue: number;
  sat: number;
  val: number;
}

function sourceValue(
  source: DynamicSource,
  dab: Dab,
  previous: Dab | undefined,
  distance: number,
  total: number,
  random: number,
): number {
  switch (source) {
    case 'pressure':
      return dab.pressure;
    case 'tiltAltitude':
      return clamp(dab.altitude / (Math.PI / 2));
    case 'tiltAzimuth':
      return clamp(dab.azimuth / (Math.PI * 2));
    case 'velocity':
      return previous
        ? clamp(
            Math.hypot(dab.x - previous.x, dab.y - previous.y) /
              Math.max(1, dab.time - previous.time) /
              2,
          )
        : 0;
    case 'direction':
      return previous
        ? (Math.atan2(dab.y - previous.y, dab.x - previous.x) / (Math.PI * 2) + 1) % 1
        : 0;
    case 'random':
      return random;
    case 'strokeFade':
      return total > 0 ? clamp(distance / total) : 0;
    case 'twist':
      return clamp(dab.twist / 360);
  }
}

export function taperFactor(
  preset: BrushPreset,
  distance: number,
  total: number,
  pressure: number,
): number {
  if (total <= 0) return 1;
  const start = preset.taper.start ? clamp(distance / (total * preset.taper.start)) : 1;
  const end = preset.taper.end ? clamp((total - distance) / (total * preset.taper.end)) : 1;
  const edge = Math.min(start, end);
  return preset.taper.pressureTaper ? Math.max(0.01, edge * pressure) : Math.max(0.01, edge);
}

/** Expand resampled centers into reproducible scattered dabs. */
export interface DynamicStrokeState {
  distance: number;
  previous?: Dab;
  strokeRandom?: number;
  final?: boolean;
}
export function resolveDynamicDabs(
  dabs: readonly Dab[],
  preset: BrushPreset,
  seed: number | (() => number),
  state?: DynamicStrokeState,
  sizeOverride = preset.size.default,
): DynamicDab[] {
  const random = typeof seed === 'number' ? seededRandom(seed) : seed;
  const distances = dabs.map((dab, i) =>
    i || state?.previous
      ? Math.hypot(
          dab.x - (dabs[i - 1] ?? state!.previous!).x,
          dab.y - (dabs[i - 1] ?? state!.previous!).y,
        )
      : 0,
  );
  const batchLength = distances.reduce((sum, step) => sum + step, 0);
  let traveled = state?.distance ?? 0;
  let localDistance = 0;
  const out: DynamicDab[] = [];
  const strokeRandom = state?.strokeRandom ?? random();
  if (state) state.strokeRandom = strokeRandom;
  for (let i = 0; i < dabs.length; i++) {
    const dab = dabs[i]!;
    traveled += distances[i]!;
    localDistance += distances[i]!;
    const rv = preset.jitter.perStroke ? strokeRandom : random();
    const dynamics = (target: DynamicTarget, fallback: number): number => {
      const rule = preset.dynamics[target];
      if (!rule) return fallback;
      const source = sourceValue(
        rule.source,
        dab,
        dabs[i - 1] ?? state?.previous,
        traveled,
        preset.size.default * 20,
        rv,
      );
      const mapped = evaluateCurve(rule.curve, source);
      if (target === 'angle') return fallback + rule.amount * (mapped - 0.5) * Math.PI * 2;
      if (target === 'hue' || target === 'sat' || target === 'val')
        return fallback + rule.amount * (mapped - 0.5) * 2;
      if (target === 'scatter' || target === 'grainDepth')
        return fallback + rule.amount * (mapped - 0.5);
      if (target === 'count') return fallback * (1 + rule.amount * (mapped - 0.5) * 2);
      return fallback * (1 + rule.amount * (mapped - 1));
    };
    const size = Math.max(0.1, dynamics('size', sizeOverride));
    const count = Math.max(1, Math.min(64, Math.round(dynamics('count', preset.jitter.count))));
    const scatter = clamp(dynamics('scatter', preset.jitter.scatter));
    const start = preset.taper.start
      ? clamp(traveled / (preset.taper.start * preset.size.default * 8))
      : 1;
    const end =
      state?.final && preset.taper.end
        ? clamp((batchLength - localDistance) / (preset.taper.end * preset.size.default * 8))
        : 1;
    const taper = Math.max(
      0.01,
      Math.min(start, end) * (preset.taper.pressureTaper ? dab.pressure : 1),
    );
    for (let copy = 0; copy < count; copy++) {
      const jitter = () => (preset.jitter.perStroke ? strokeRandom : random());
      const direction = random() * Math.PI * 2;
      const radius = Math.sqrt(random()) * scatter * size;
      out.push({
        ...dab,
        x: dab.x + Math.cos(direction) * radius,
        y: dab.y + Math.sin(direction) * radius,
        diameter: Math.max(0.1, size * taper),
        alpha: clamp((dynamics('flow', preset.flow) * dynamics('opacity', 1)) / Math.sqrt(count)),
        angle:
          dynamics('angle', preset.tip.kind === 'round' ? preset.tip.angle : 0) +
          (jitter() - 0.5) * preset.jitter.angle * Math.PI,
        roundness: clamp(
          dynamics('roundness', preset.tip.kind === 'round' ? preset.tip.roundness : 1),
        ),
        grainDepth: clamp(dynamics('grainDepth', preset.grain?.depth ?? 0)),
        hue: (jitter() - 0.5) * preset.jitter.hue + dynamics('hue', 0),
        sat: (jitter() - 0.5) * preset.jitter.sat + dynamics('sat', 0),
        val: (jitter() - 0.5) * preset.jitter.val + dynamics('val', 0),
      });
    }
  }
  if (state) {
    state.distance = traveled;
    const last = dabs.at(-1);
    if (last) state.previous = last;
  }
  return out;
}

export function accumulateCoverage(
  current: number,
  dab: number,
  mode: BrushPreset['accumulation'],
): number {
  const next = mode === 'glaze' ? Math.max(current, dab) : 1 - (1 - current) * (1 - dab);
  return mode === 'wetEdges'
    ? Math.min(1, next + Math.max(0, next - current) * 0.12)
    : Math.min(1, next);
}

export function mixCarriedPaint(
  layer: readonly number[],
  carried: readonly number[],
  ink: readonly number[],
  wet: NonNullable<BrushPreset['wet']>,
): [number, number, number, number] {
  const picked = layer.map((channel, i) => channel * (1 - wet.pull) + (carried[i] ?? 0) * wet.pull);
  const charge = wet.charge * (1 - wet.dilution);
  return [0, 1, 2, 3].map((i) =>
    Math.max(
      0,
      Math.min(255, Math.round((picked[i] ?? 0) * (1 - charge) + (ink[i] ?? 0) * charge)),
    ),
  ) as [number, number, number, number];
}

export function jitterColor(
  color: readonly number[],
  dab: Pick<DynamicDab, 'hue' | 'sat' | 'val'>,
): [number, number, number, number] {
  const r = (color[0] ?? 0) / 255,
    g = (color[1] ?? 0) / 255,
    b = (color[2] ?? 0) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    delta = max - min;
  let hue = 0;
  if (delta) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue /= 6;
  }
  hue = (hue + dab.hue + 1) % 1;
  const sat = clamp((max ? delta / max : 0) + dab.sat);
  const val = clamp(max + dab.val);
  const chroma = val * sat;
  const h = hue * 6;
  const x = chroma * (1 - Math.abs((h % 2) - 1));
  const sector = Math.floor(h);
  const rgb =
    sector === 0
      ? [chroma, x, 0]
      : sector === 1
        ? [x, chroma, 0]
        : sector === 2
          ? [0, chroma, x]
          : sector === 3
            ? [0, x, chroma]
            : sector === 4
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return [
    Math.round((rgb[0]! + val - chroma) * 255),
    Math.round((rgb[1]! + val - chroma) * 255),
    Math.round((rgb[2]! + val - chroma) * 255),
    color[3] ?? 255,
  ];
}
