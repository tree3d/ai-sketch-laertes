/**
 * Brush parameters and the pure math that turns a dab's normalized pressure
 * into its size and per-dab alpha. Kept free of WebGL so the
 * formulas are unit-testable without a context.
 */
import { clamp01 } from './input/pressure';
type Rgba8 = [number, number, number, number];
import type { BrushPreset } from '@ai-sketch/shared';

export type ToolId = 'brush' | 'smudge' | 'eraser';

export interface BrushParams {
  preset?: BrushPreset;
  /** Diameter in document px at full pressure. */
  size: number;
  /** Stroke opacity 0–1, applied once at composite/merge time (never > stroke). */
  opacity: number;
  /** Flow 0–1: the per-dab alpha ceiling (builds up within a stroke). */
  flow: number;
  /** Hardness 0–1: the opaque-core fraction of the tip radius. */
  hardness: number;
  /** Smallest diameter as a fraction of `size` (0–1) at zero pressure. */
  minSize: number;
  /** Dab spacing as a fraction of `size` (clamped to ≥0.5 doc px at resolve). */
  spacing: number;
  /** Opaque premultiplied RGBA8 ink colour (the alpha channel is unused). */
  color: Rgba8;
  /** Tip roundness 0–1 (1 = circle); uniforms exist but default to round. */
  roundness: number;
  /** Tip angle in radians; defaults to 0. */
  angle: number;
}

export function brushParamsFromPreset(
  preset: BrushPreset,
  color: Rgba8 = DEFAULT_INK_COLOR,
): BrushParams {
  return {
    preset,
    size: preset.size.default,
    opacity: preset.opacity,
    flow: preset.flow,
    hardness: preset.tip.kind === 'round' ? preset.tip.hardness : 0.75,
    minSize: Math.round((preset.size.min / preset.size.default) * 1_000_000) / 1_000_000,
    spacing: preset.spacing,
    color,
    roundness: preset.tip.kind === 'round' ? preset.tip.roundness : 1,
    angle: preset.tip.kind === 'round' ? preset.tip.angle : 0,
  };
}

/** The default ink colour, a near-black blue-grey (§5.4 --text-1 #1b1b1f). */
export const DEFAULT_INK_COLOR: Rgba8 = [0x1b, 0x1b, 0x1f, 255];

/** The brush the app opens with (matches the tools store defaults). */
export const DEFAULT_BRUSH: BrushParams = {
  size: 12,
  opacity: 0.8,
  flow: 0.9,
  hardness: 0.8,
  minSize: 0.1,
  spacing: 0.08,
  color: DEFAULT_INK_COLOR,
  roundness: 1,
  angle: 0,
};

/** Resampling spacing in document px for the given brush (min 0.5). */
export function resolveSpacing(brush: Pick<BrushParams, 'size' | 'spacing'>): number {
  return Math.max(0.5, brush.spacing * brush.size);
}

/** Dab diameter in document px at a normalized pressure (0–1). */
export function dabDiameter(
  brush: Pick<BrushParams, 'size' | 'minSize'>,
  pressure: number,
): number {
  const p = clamp01(pressure);
  return brush.size * (brush.minSize + (1 - brush.minSize) * p);
}

/** Dab radius in document px at a normalized pressure (0–1). */
export function dabRadius(brush: Pick<BrushParams, 'size' | 'minSize'>, pressure: number): number {
  return dabDiameter(brush, pressure) / 2;
}

/** Per-dab alpha 0–1 from flow and normalized pressure. */
export function dabAlpha(brush: Pick<BrushParams, 'flow'>, pressure: number): number {
  const p = clamp01(pressure);
  return brush.flow * (0.25 + 0.75 * p);
}
