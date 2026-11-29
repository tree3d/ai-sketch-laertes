import type { BrushPreset } from '@ai-sketch/shared';
import { sampleEmbeddedTexture, sampleGeneratedTexture } from '@ai-sketch/brushes';
import type { Dab } from '@ai-sketch/engine';
import { GpuBrushStrokeRenderer } from '../gpuBrushStroke';
import { usesPhysicalDry } from '../dryBrushPhysics';
import { usesWetPaint } from '../wetBrushPhysics';

let dryPreviewCanvas: HTMLCanvasElement | undefined;
let dryPreviewLayer: HTMLCanvasElement | undefined;

/** Brush cards for physical dry and loaded wet paint use the same GPU stroke as the canvas. */
function physicalDryPreview(canvas: HTMLCanvasElement, preset: BrushPreset): boolean {
  const wetPaint = usesWetPaint(preset);
  if (!(usesPhysicalDry(preset) || wetPaint) || preset.textures) return false;
  dryPreviewCanvas ??= document.createElement('canvas');
  dryPreviewLayer ??= document.createElement('canvas');
  for (const target of [dryPreviewCanvas, dryPreviewLayer]) {
    if (target.width !== canvas.width) target.width = canvas.width;
    if (target.height !== canvas.height) target.height = canvas.height;
  }
  const renderer = GpuBrushStrokeRenderer.tryCreate(
    dryPreviewCanvas,
    preset,
    Math.min(canvas.height * 0.65, preset.size.default),
    '#1b1b1f',
    'brush',
    dryPreviewLayer,
    preset.opacity,
  );
  if (!renderer) return false;
  try {
    const dabs: Dab[] = [];
    for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      dabs.push({
        x: 8 + (canvas.width - 16) * t,
        y: canvas.height * (0.7 - 0.35 * Math.sin(Math.PI * t) + 0.04 * Math.sin(4 * Math.PI * t)),
        pressure: 0.25 + 0.75 * Math.sin(Math.PI * t),
        tiltX: 0,
        tiltY: 0,
        twist: 0,
        altitude: Math.PI / 2,
        azimuth: 0,
        time: i * 8,
      });
    }
    renderer.paint(dabs, true);
    if (renderer.contextLost) return false;
    // Without float reservoirs the wet stroke falls back to dabs: keep the CPU card then.
    if (wetPaint && !renderer.wetPaintActive) return false;
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    // Wet paint applies its opacity while mixing into the layer.
    ctx.globalAlpha = wetPaint ? 1 : preset.opacity;
    ctx.drawImage(dryPreviewCanvas, 0, 0);
    ctx.restore();
    return true;
  } finally {
    renderer.dispose();
  }
}

function curveValue(points: readonly [number, number][], value: number): number {
  const index = points.findIndex((point) => point[0] >= value);
  if (index <= 0) return points[0]?.[1] ?? value;
  const a = points[index - 1]!,
    b = points[index]!;
  return a[1] + ((b[1] - a[1]) * (value - a[0])) / (b[0] - a[0]);
}

function dynamic(
  preset: BrushPreset,
  target: 'size' | 'flow',
  pressure: number,
  t: number,
): number {
  const rule = preset.dynamics[target];
  if (!rule) return 1;
  const source =
    rule.source === 'pressure'
      ? pressure
      : rule.source === 'strokeFade' || rule.source === 'twist'
        ? t
        : rule.source === 'random'
          ? (Math.sin(t * 172.4) + 1) / 2
          : 0.5;
  return Math.max(0.05, 1 + rule.amount * (curveValue(rule.curve, source) - 1));
}

function texture(
  preset: BrushPreset,
  kind: 'tip' | 'grain',
  id: string,
  u: number,
  v: number,
): number {
  const payload = preset.textures?.[id];
  return payload ? sampleEmbeddedTexture(payload, u, v) : sampleGeneratedTexture(kind, id, u, v);
}

/** Small CPU rendering path for brush cards and the live Studio pad. */
export function paintPreviewDab(
  canvas: HTMLCanvasElement,
  preset: BrushPreset,
  x: number,
  y: number,
  pressure: number,
  t = 0.5,
): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  const taper =
    Math.max(
      0.05,
      Math.min(
        preset.taper.start ? t / preset.taper.start : 1,
        preset.taper.end ? (1 - t) / preset.taper.end : 1,
      ),
    ) * (preset.taper.pressureTaper ? pressure : 1);
  const size = Math.min(
    canvas.height * 0.65,
    preset.size.default * (0.2 + 0.8 * pressure) * dynamic(preset, 'size', pressure, t) * taper,
  );
  const radius = Math.max(0.5, size / 2);
  const left = Math.max(0, Math.floor(x - radius));
  const top = Math.max(0, Math.floor(y - radius));
  const right = Math.min(canvas.width, Math.ceil(x + radius));
  const bottom = Math.min(canvas.height, Math.ceil(y + radius));
  if (right <= left || bottom <= top) return;
  const image = context.getImageData(left, top, right - left, bottom - top);
  const angle = preset.tip.kind === 'round' ? preset.tip.angle : 0;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  for (let py = top; py < bottom; py++)
    for (let px = left; px < right; px++) {
      const dx = px + 0.5 - x,
        dy = py + 0.5 - y;
      const ux = dx * cos + dy * sin;
      const uy = -dx * sin + dy * cos;
      const rn = preset.tip.kind === 'round' ? Math.max(0.02, preset.tip.roundness) : 1;
      const d = Math.hypot(ux, uy / rn) / radius;
      const hardness = preset.tip.kind === 'round' ? preset.tip.hardness : 0.7;
      let coverage = Math.max(0, Math.min(1, (1 - d) / Math.max(0.01, 1 - hardness)));
      if (!coverage) continue;
      const u = dx / (radius * 2) + 0.5,
        v = dy / (radius * 2) + 0.5;
      if (preset.tip.kind === 'image')
        coverage *= texture(preset, 'tip', preset.tip.textureId, u, v);
      if (preset.dualTip?.kind === 'image')
        coverage *= texture(preset, 'tip', preset.dualTip.textureId, u, v);
      if (preset.grain) {
        const gu =
          preset.grain.mode === 'texturized'
            ? (((px / (64 * preset.grain.scale)) % 1) + 1) % 1
            : (((u / preset.grain.scale) % 1) + 1) % 1;
        const gv =
          preset.grain.mode === 'texturized'
            ? (((py / (64 * preset.grain.scale)) % 1) + 1) % 1
            : (((v / preset.grain.scale) % 1) + 1) % 1;
        const grain = Math.max(
          0,
          Math.min(
            1,
            (texture(preset, 'grain', preset.grain.textureId, gu, gv) - 0.5) *
              preset.grain.contrast +
              0.5,
          ),
        );
        coverage *= 1 - preset.grain.depth * (1 - grain);
      }
      const alpha = Math.min(
        1,
        coverage *
          preset.flow *
          dynamic(preset, 'flow', pressure, t) *
          preset.opacity *
          (preset.wet?.wetness ?? 1),
      );
      const pigment = 27 + (preset.wet?.pull ?? 0) * 70;
      const offset = ((py - top) * (right - left) + px - left) * 4;
      image.data[offset] = Math.round(pigment * alpha + image.data[offset]! * (1 - alpha));
      image.data[offset + 1] = Math.round(pigment * alpha + image.data[offset + 1]! * (1 - alpha));
      image.data[offset + 2] = Math.round(
        (pigment + 4) * alpha + image.data[offset + 2]! * (1 - alpha),
      );
      image.data[offset + 3] = 255;
    }
  context.putImageData(image, left, top);
}

export function renderPresetPreview(canvas: HTMLCanvasElement, preset: BrushPreset): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#ece6dd';
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (physicalDryPreview(canvas, preset)) return;
  const count = Math.max(
    24,
    Math.ceil(canvas.width / Math.max(2, preset.spacing * preset.size.default)),
  );
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const x = 8 + (canvas.width - 16) * t;
    const smoothing =
      1 -
      Math.min(
        0.9,
        preset.stabilization.streamline * 0.3 +
          preset.stabilization.stabilizer * 0.4 +
          preset.stabilization.motionFilter * 0.3,
      );
    const y =
      canvas.height *
      (0.7 - 0.35 * Math.sin(Math.PI * t) + 0.08 * smoothing * Math.sin(4 * Math.PI * t));
    paintPreviewDab(canvas, preset, x, y, 0.25 + 0.75 * Math.sin(Math.PI * t), t);
  }
}
