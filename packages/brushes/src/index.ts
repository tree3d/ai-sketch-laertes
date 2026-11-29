import { migrateBrushParams } from '@ai-sketch/shared/brush-data';
import type { BrushPreset } from '@ai-sketch/shared';
export {
  embedTexture,
  decodeEmbeddedTexture,
  generateTextureAtlas,
  sampleEmbeddedTexture,
  sampleGeneratedTexture,
  textureIndex,
  TEXTURE_SIZE,
  TIP_IDS,
  GRAIN_IDS,
} from './textures';

/** Each row is [name, size, hardness, flow, tip, grain, scatter, count]. */
type Row = readonly [
  string,
  number,
  number,
  number,
  (string | undefined)?,
  (string | undefined)?,
  number?,
  number?,
];
const collection: Record<string, readonly Row[]> = {
  Sketching: [
    ['HB Pencil', 5, 0.6, 0.45, 'pencil', 'paper'],
    ['6B Pencil', 11, 0.4, 0.8, 'pencil', 'paper'],
    ['Mechanical Pencil', 2, 0.95, 0.55],
    ['Blue Col-Erase', 7, 0.55, 0.4, 'pencil'],
    ['Charcoal Stick', 24, 0.3, 0.6, 'charcoal', 'paper'],
    ['Conté', 18, 0.65, 0.8, 'flat', 'paper'],
  ],
  Inking: [
    ['Studio Pen', 12, 0.8, 0.9],
    ['G-Pen', 14, 1, 1],
    ['Brush Pen', 20, 0.9, 0.9],
    ['Fineliner', 4, 1, 0.95],
    ['Dry Ink', 12, 0.75, 0.7, 'bristle', 'noise'],
    ['Technical Pen', 3, 1, 1],
  ],
  Painting: [
    ['Round Soft', 34, 0.22, 0.8],
    ['Round Hard', 30, 0.9, 0.9],
    ['Gouache', 30, 0.75, 0.7, 'flat'],
    ['Oil Flat', 40, 0.7, 0.8, 'flat'],
    ['Acrylic Textured', 28, 0.7, 0.7, 'bristle', 'canvas'],
    ['Bristle', 28, 0.5, 0.6, 'bristle', 'noise'],
  ],
  Watercolor: [
    ['Wet Wash', 80, 0.15, 0.2, undefined, 'paper'],
    ['Detail Round', 12, 0.35, 0.35],
    ['Granulating Wash', 65, 0.3, 0.25, 'sponge', 'paper'],
  ],
  Airbrush: [
    ['Soft Air', 100, 0.02, 0.1],
    ['Hard Air', 60, 0.45, 0.22],
    ['Noise Spray', 45, 0.4, 0.25, 'noise', undefined, 0.9, 12],
  ],
  Markers: [
    ['Alcohol Marker', 28, 0.8, 0.38, 'flat'],
    ['Highlighter', 32, 0.65, 0.25, 'flat'],
    ['Chisel Marker', 35, 0.95, 0.7],
  ],
  Texture: [
    ['Sponge', 32, 0.5, 0.6, 'sponge', undefined, 0.4, 3],
    ['Stipple', 8, 0.8, 0.8, undefined, undefined, 0.8, 9],
    ['Hatching', 24, 0.7, 0.7, 'hatch', undefined, 0.2, 2],
    ['Foliage Scatter', 38, 0.6, 0.6, 'leaf', undefined, 0.8, 5],
    ['Grain Noise', 35, 0.4, 0.5, 'noise', 'noise'],
  ],
  Blending: [
    ['Smudge Soft', 30, 0.2, 0.7],
    ['Blender Textured', 34, 0.4, 0.6, 'sponge'],
    ['Finger', 26, 0.7, 0.8],
  ],
  Erasers: [
    ['Hard Eraser', 30, 1, 1],
    ['Soft Eraser', 55, 0.1, 0.35],
    ['Textured Eraser', 45, 0.5, 0.6, 'sponge', 'paper'],
  ],
};

export const BRUSH_CATEGORIES = Object.keys(collection);

/**
 * Loaded-brush paints (see the web app's wetBrushPhysics). Gouache: a moderate, slightly
 * diluted charge that lies flat and opaque, picks up little, and breaks into dry brush
 * sooner. Oil: a full, undiluted charge that lasts, drags and blends wet-in-wet, and
 * shows ridged bristle streaks.
 */
const PAINT_BODIES: Record<string, NonNullable<BrushPreset['wet']>> = {
  Gouache: { charge: 0.65, dilution: 0.3, pull: 0.25, wetness: 0.8 },
  'Oil Flat': { charge: 0.9, dilution: 0.05, pull: 0.55, wetness: 0.5 },
};

function makePreset(category: string, row: Row): BrushPreset {
  const [name, size, hardness, flow, imageTip, grainId, scatter = 0, count = 1] = row;
  const base = migrateBrushParams({
    size,
    opacity: 0.8,
    flow,
    hardness,
    minSize: 0.1,
    spacing: 0.08,
    roundness: 1,
    angle: 0,
  });
  const wet = category === 'Blending' || ['Gouache', 'Oil Flat', 'Wet Wash'].includes(name);
  return {
    ...base,
    id: `default-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name,
    category,
    tip: imageTip
      ? { kind: 'image', textureId: imageTip }
      : {
          kind: 'round',
          hardness,
          roundness: name === 'Chisel Marker' ? 0.28 : 1,
          angle: name === 'Chisel Marker' ? 0.75 : 0,
        },
    grain: grainId
      ? {
          textureId: grainId,
          mode: [
            'HB Pencil',
            'Charcoal Stick',
            'Wet Wash',
            'Granulating Wash',
            'Grain Noise',
          ].includes(name)
            ? 'texturized'
            : 'moving',
          scale: 1,
          depth: 0.45,
          contrast: 1.2,
          blend: 'multiply',
        }
      : undefined,
    size: { min: name === 'Studio Pen' ? 1.2 : 1, max: Math.max(size * 4, 16), default: size },
    flow,
    spacing: ['Stipple', 'Foliage Scatter', 'Noise Spray'].includes(name) ? 0.4 : 0.08,
    accumulation: category === 'Watercolor' ? 'wetEdges' : 'buildup',
    dynamics: ['Fineliner', 'Technical Pen'].includes(name) ? {} : base.dynamics,
    jitter: {
      ...base.jitter,
      scatter,
      count,
      angle: scatter,
      val: category === 'Texture' ? 0.1 : 0,
    },
    wet: wet
      ? (PAINT_BODIES[name] ?? {
          charge: category === 'Blending' ? 0 : 0.7,
          dilution: category === 'Watercolor' ? 0.85 : 0.15,
          pull: category === 'Blending' ? 0.85 : 0.4,
          wetness: 0.75,
        })
      : undefined,
    smudge: category === 'Blending',
    blendMode: category === 'Markers' && name !== 'Chisel Marker' ? 'multiply' : 'normal',
  } as BrushPreset;
}

export const DEFAULT_BRUSH_PRESETS: readonly BrushPreset[] = Object.entries(collection).flatMap(
  ([category, rows]) => rows.map((row) => makePreset(category, row)),
);
export const findDefaultBrush = (id: string): BrushPreset | undefined =>
  DEFAULT_BRUSH_PRESETS.find((b) => b.id === id);
