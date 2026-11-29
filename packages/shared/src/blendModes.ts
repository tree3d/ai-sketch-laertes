/**
 * Blend-mode taxonomy: the 26 pixel blend modes plus the group-only
 * `passThrough`, with a stable numeric id per mode (used as the shader uniform),
 * a display name, and the UI grouping. The layer system, the blend shaders and the
 * brush preset schema all read this one table; the web app imports it through the
 * `@ai-sketch/shared/blend-modes` entry so the layers panel does not pull in zod.
 */

/** The 26 pixel blend modes plus the group-only `passThrough` mode. */
export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'colorDodge'
  | 'colorBurn'
  | 'linearBurn'
  | 'linearDodge'
  | 'darkerColor'
  | 'lighterColor'
  | 'hardLight'
  | 'softLight'
  | 'vividLight'
  | 'linearLight'
  | 'pinLight'
  | 'hardMix'
  | 'difference'
  | 'exclusion'
  | 'subtract'
  | 'divide'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'
  | 'passThrough';

/** The UI grouping used by the layer/brush blend pickers. */
export type BlendGroup = 'normal' | 'darken' | 'lighten' | 'contrast' | 'difference' | 'color';

/** Canonical UI order of the groups (normal first). */
export const BLEND_GROUPS: readonly BlendGroup[] = [
  'normal',
  'darken',
  'lighten',
  'contrast',
  'difference',
  'color',
];

export interface BlendModeDef {
  mode: BlendMode;
  /** Stable numeric id, the value passed to the shader `mode` uniform. */
  id: number;
  /** Display name (used by the picker and the diagnostic swatch sheet). */
  name: string;
  /** UI group, or `null` for `passThrough`, which is groups-only. */
  group: BlendGroup | null;
}

/**
 * Single source of truth for mode → id/name/group. Order is fixed so the ids
 * never change; the GLSL in `apps/web/src/blendGlsl.ts` switches on these exact ids.
 */
const DEFS: readonly BlendModeDef[] = [
  { mode: 'normal', id: 0, name: 'Normal', group: 'normal' },
  { mode: 'multiply', id: 1, name: 'Multiply', group: 'darken' },
  { mode: 'screen', id: 2, name: 'Screen', group: 'lighten' },
  { mode: 'overlay', id: 3, name: 'Overlay', group: 'contrast' },
  { mode: 'darken', id: 4, name: 'Darken', group: 'darken' },
  { mode: 'lighten', id: 5, name: 'Lighten', group: 'lighten' },
  { mode: 'colorDodge', id: 6, name: 'Color Dodge', group: 'lighten' },
  { mode: 'colorBurn', id: 7, name: 'Color Burn', group: 'darken' },
  { mode: 'linearBurn', id: 8, name: 'Linear Burn', group: 'darken' },
  { mode: 'linearDodge', id: 9, name: 'Linear Dodge', group: 'lighten' },
  { mode: 'darkerColor', id: 10, name: 'Darker Color', group: 'darken' },
  { mode: 'lighterColor', id: 11, name: 'Lighter Color', group: 'lighten' },
  { mode: 'hardLight', id: 12, name: 'Hard Light', group: 'contrast' },
  { mode: 'softLight', id: 13, name: 'Soft Light', group: 'contrast' },
  { mode: 'vividLight', id: 14, name: 'Vivid Light', group: 'contrast' },
  { mode: 'linearLight', id: 15, name: 'Linear Light', group: 'contrast' },
  { mode: 'pinLight', id: 16, name: 'Pin Light', group: 'contrast' },
  { mode: 'hardMix', id: 17, name: 'Hard Mix', group: 'contrast' },
  { mode: 'difference', id: 18, name: 'Difference', group: 'difference' },
  { mode: 'exclusion', id: 19, name: 'Exclusion', group: 'difference' },
  { mode: 'subtract', id: 20, name: 'Subtract', group: 'difference' },
  { mode: 'divide', id: 21, name: 'Divide', group: 'difference' },
  { mode: 'hue', id: 22, name: 'Hue', group: 'color' },
  { mode: 'saturation', id: 23, name: 'Saturation', group: 'color' },
  { mode: 'color', id: 24, name: 'Color', group: 'color' },
  { mode: 'luminosity', id: 25, name: 'Luminosity', group: 'color' },
  { mode: 'passThrough', id: 26, name: 'Pass Through', group: null },
];

/** Every mode, in stable id order (including `passThrough`). */
export const BLEND_MODES: readonly BlendModeDef[] = DEFS;

/** The 26 pixel blend modes (everything except `passThrough`), in id order. */
export const PIXEL_BLEND_MODES: readonly BlendMode[] = DEFS.filter(
  (d) => d.mode !== 'passThrough',
).map((d) => d.mode);

export const BLEND_MODE_IDS: Readonly<Record<BlendMode, number>> = Object.freeze(
  Object.fromEntries(DEFS.map((d) => [d.mode, d.id])) as Record<BlendMode, number>,
);

export const BLEND_MODE_NAMES: Readonly<Record<BlendMode, string>> = Object.freeze(
  Object.fromEntries(DEFS.map((d) => [d.mode, d.name])) as Record<BlendMode, string>,
);

export const BLEND_MODE_GROUPS: Readonly<Record<BlendMode, BlendGroup | null>> = Object.freeze(
  Object.fromEntries(DEFS.map((d) => [d.mode, d.group])) as Record<BlendMode, BlendGroup | null>,
);
