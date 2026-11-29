import type { BrushPreset } from './brushPreset';

export const dynamicSources = [
  'pressure',
  'tiltAltitude',
  'tiltAzimuth',
  'velocity',
  'direction',
  'random',
  'strokeFade',
  'twist',
] as const;
export const dynamicTargets = [
  'size',
  'opacity',
  'flow',
  'angle',
  'roundness',
  'scatter',
  'count',
  'hue',
  'sat',
  'val',
  'grainDepth',
] as const;
export type DynamicSource = (typeof dynamicSources)[number];
export type DynamicTarget = (typeof dynamicTargets)[number];

export const DEFAULT_DYNAMICS: BrushPreset['dynamics'] = {
  size: {
    source: 'pressure',
    curve: [
      [0, 0],
      [1, 1],
    ],
    amount: 0.9,
  },
  flow: {
    source: 'pressure',
    curve: [
      [0, 0],
      [1, 1],
    ],
    amount: 0.75,
  },
};

/** Construct a v1 preset from the scalar M1/M2 brush parameters. */
export function migrateBrushParams(
  params: {
    size: number;
    opacity: number;
    flow: number;
    hardness: number;
    minSize: number;
    spacing: number;
    roundness: number;
    angle: number;
  },
  id = 'migrated-brush',
): BrushPreset {
  return {
    id,
    name: 'Migrated brush',
    category: 'User',
    version: 1,
    tip: {
      kind: 'round',
      hardness: params.hardness,
      roundness: params.roundness,
      angle: params.angle,
    },
    spacing: params.spacing,
    size: {
      min: Math.max(0.01, params.size * params.minSize),
      max: Math.max(1, params.size * 4),
      default: params.size,
    },
    opacity: params.opacity,
    flow: params.flow,
    accumulation: 'buildup',
    dynamics: DEFAULT_DYNAMICS,
    jitter: { scatter: 0, count: 1, angle: 0, hue: 0, sat: 0, val: 0, perStroke: false },
    taper: { start: 0, end: 0, pressureTaper: false },
    stabilization: { streamline: 0, stabilizer: 0, motionFilter: 0.15 },
    blendMode: 'normal',
  };
}
