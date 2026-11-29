import { sampleEmbeddedTexture, sampleGeneratedTexture } from '@ai-sketch/brushes';
import {
  jitterColor,
  mixCarriedPaint,
  resolveDynamicDabs,
  seededRandom,
  type Dab,
  type DynamicDab,
  type DynamicStrokeState,
} from '@ai-sketch/engine';
import type { BrushPreset } from '@ai-sketch/shared';
import { strokeBounds, type DirtyRect } from './strokeBounds';

type BrushMode = 'brush' | 'eraser' | 'smudge';
type Rgba = [number, number, number, number];
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const fract = (value: number) => ((value % 1) + 1) % 1;

function hexColor(value: string): Rgba {
  const match = /^#([0-9a-f]{6})$/i.exec(value);
  if (!match) return [27, 27, 31, 255];
  const hex = match[1]!;
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
    255,
  ];
}

function smoothstep(start: number, end: number, value: number): number {
  const t = clamp((value - start) / Math.max(0.0001, end - start));
  return t * t * (3 - 2 * t);
}

/** CPU brush path mirroring the GPU dab coverage and dynamics math. */
export class BrushStrokeRenderer {
  private readonly random = seededRandom((Math.random() * 0xffffffff) | 0);
  private readonly state: DynamicStrokeState = { distance: 0 };
  private carried: Rgba = [0, 0, 0, 0];
  private readonly ink: Rgba;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layerCtx: CanvasRenderingContext2D;
  private readonly wet: NonNullable<BrushPreset['wet']> | undefined;
  readonly writesLayer: boolean;
  readonly commitsLayerCanvas = false;
  lastDirty: DirtyRect | null = null;

  constructor(
    private readonly buffer: HTMLCanvasElement,
    private readonly layer: HTMLCanvasElement,
    private readonly preset: BrushPreset,
    private readonly size: number,
    color: string,
    private readonly mode: BrushMode,
    private readonly opacity: number,
    private readonly selection?: Uint8Array,
  ) {
    this.ctx = buffer.getContext('2d', { willReadFrequently: true })!;
    this.layerCtx = layer.getContext('2d', { willReadFrequently: true })!;
    this.ink = hexColor(color);
    this.wet =
      mode === 'smudge'
        ? {
            charge: 0,
            dilution: preset.wet?.dilution ?? 0,
            pull: preset.wet?.pull ?? 0.85,
            wetness: preset.wet?.wetness ?? 0.85,
          }
        : mode === 'eraser'
          ? undefined
          : preset.wet;
    this.writesLayer = mode === 'smudge' || (mode === 'brush' && !!this.wet);
  }

  paint(dabs: readonly Dab[], final = false): void {
    if (!dabs.length) return;
    this.state.final = final;
    const resolved = resolveDynamicDabs(dabs, this.preset, this.random, this.state, this.size);
    this.lastDirty = strokeBounds(resolved, this.buffer.width, this.buffer.height);
    for (const dab of resolved) this.paintOne(dab);
  }

  private texture(kind: 'tip' | 'grain', id: string, u: number, v: number): number {
    const embedded = this.preset.textures?.[id];
    return embedded
      ? sampleEmbeddedTexture(embedded, u, v)
      : sampleGeneratedTexture(kind, id, u, v);
  }

  private pickup(dab: DynamicDab): Rgba | null {
    const wet = this.wet;
    if (this.mode === 'eraser' || !wet)
      return this.mode === 'eraser' ? [255, 255, 255, 255] : jitterColor(this.ink, dab);
    const x = Math.floor(dab.x),
      y = Math.floor(dab.y);
    let sample: Rgba = [0, 0, 0, 0];
    if (x >= 0 && y >= 0 && x < this.layer.width && y < this.layer.height) {
      const pixel = this.layerCtx.getImageData(x, y, 1, 1).data;
      sample = [pixel[0]!, pixel[1]!, pixel[2]!, pixel[3]!];
    }
    if (!this.carried[3]) this.carried = sample;
    this.carried = mixCarriedPaint(sample, this.carried, jitterColor(this.ink, dab), wet);
    return this.carried[3] ? this.carried : null;
  }

  private paintOne(dab: DynamicDab): void {
    const color = this.pickup(dab);
    if (!color) return;
    const ctx = this.writesLayer ? this.layerCtx : this.ctx;
    const radius = Math.max(0.5, dab.diameter / 2);
    const left = Math.max(0, Math.floor(dab.x - radius - 1));
    const top = Math.max(0, Math.floor(dab.y - radius - 1));
    const right = Math.min(this.buffer.width, Math.ceil(dab.x + radius + 1));
    const bottom = Math.min(this.buffer.height, Math.ceil(dab.y + radius + 1));
    if (right <= left || bottom <= top) return;
    const image = ctx.getImageData(left, top, right - left, bottom - top);
    const data = image.data;
    const cos = Math.cos(dab.angle),
      sin = Math.sin(dab.angle);
    const hardness = this.preset.tip.kind === 'round' ? this.preset.tip.hardness : 0.7;
    const core = (radius * hardness) / (radius + 1);
    const roundness = Math.max(0.02, dab.roundness);
    const wetness = this.wet?.wetness ?? 1;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const dx = x + 0.5 - dab.x,
          dy = y + 0.5 - dab.y;
        const rotatedX = dx * cos + dy * sin;
        const rotatedY = (-dx * sin + dy * cos) / roundness;
        const distance = Math.hypot(rotatedX, rotatedY) / radius;
        if (distance >= 1) continue;
        let coverage = 1 - smoothstep(core, 1, distance);
        const u = rotatedX / (radius * 2) + 0.5;
        const v = rotatedY / (radius * 2) + 0.5;
        if (this.preset.tip.kind === 'image')
          coverage *= this.texture('tip', this.preset.tip.textureId, u, v);
        if (this.preset.dualTip?.kind === 'image')
          coverage *= this.texture('tip', this.preset.dualTip.textureId, u, v);
        const grain = this.preset.grain;
        if (grain) {
          const gu =
            grain.mode === 'texturized' ? fract(x / (64 * grain.scale)) : fract(u / grain.scale);
          const gv =
            grain.mode === 'texturized' ? fract(y / (64 * grain.scale)) : fract(v / grain.scale);
          const value = clamp(
            (this.texture('grain', grain.textureId, gu, gv) - 0.5) * grain.contrast + 0.5,
          );
          const blend =
            grain.blend === 'screen' ? 1 - (1 - coverage) * (1 - value) : coverage * value;
          coverage = Math.min(coverage, coverage * (1 - dab.grainDepth) + blend * dab.grainDepth);
        }
        if (this.preset.accumulation === 'wetEdges')
          coverage *= 1 + 0.35 * Math.max(0, distance - 0.6);
        if (this.selection) coverage *= this.selection[y * this.buffer.width + x]! / 255;
        const sourceAlpha = clamp(
          ((coverage * dab.alpha * wetness * color[3]) / 255) *
            (this.writesLayer ? this.opacity : 1),
        );
        if (sourceAlpha <= 0) continue;
        const index = ((y - top) * image.width + x - left) * 4;
        const oldAlpha = data[index + 3]! / 255;
        if (this.preset.accumulation === 'glaze' && sourceAlpha <= oldAlpha) continue;
        const glaze = this.preset.accumulation === 'glaze';
        const nextAlpha = glaze ? sourceAlpha : sourceAlpha + oldAlpha * (1 - sourceAlpha);
        for (let channel = 0; channel < 3; channel++) {
          const old = data[index + channel]!;
          data[index + channel] = glaze
            ? color[channel]!
            : Math.round(
                (color[channel]! * sourceAlpha + old * oldAlpha * (1 - sourceAlpha)) / nextAlpha,
              );
        }
        data[index + 3] = Math.round(nextAlpha * 255);
      }
    }
    ctx.putImageData(image, left, top);
  }
}
