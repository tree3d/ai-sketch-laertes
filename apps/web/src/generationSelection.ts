import type { FeatheredSelection } from './selection';

/** Snapshot the selection once when Generate is pressed. The edit API expects
 * transparent pixels where it should edit, the inverse of painting coverage.
 * The mask uses the feathered edit region; the returned coverage is the soft
 * stitch weight for clipping the result. `size` scales the mask for a
 * downscaled reference; coverage keeps document size. */
export function captureGenerationSelection(
  selection: FeatheredSelection,
  size: { width: number; height: number } = selection.region,
): {
  mask: string;
  coverage: HTMLCanvasElement;
} {
  const coverage = document.createElement('canvas');
  coverage.width = selection.coverage.width;
  coverage.height = selection.coverage.height;
  coverage.getContext('2d')!.drawImage(selection.coverage, 0, 0);

  const editMask = document.createElement('canvas');
  editMask.width = size.width;
  editMask.height = size.height;
  const ctx = editMask.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, editMask.width, editMask.height);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(selection.region, 0, 0, size.width, size.height);
  return { mask: editMask.toDataURL('image/png'), coverage };
}

export interface CanvasArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where the gateway's Qwen 2.1 Edit works on the canvas, so its step previews (the sampler's
 * crop, not the stitched canvas) can be placed: the gateway's square window around the mask
 * (35% context, at least 512 px, clamped to the canvas) at feather 0. Without a selection
 * the window is the whole canvas.
 */
export function qwenEditArea(
  width: number,
  height: number,
  region?: HTMLCanvasElement,
): CanvasArea {
  let minX = 0;
  let minY = 0;
  let maxX = width - 1;
  let maxY = height - 1;
  if (region) {
    const alpha = region.getContext('2d')!.getImageData(0, 0, width, height).data;
    minX = width;
    minY = height;
    maxX = maxY = -1;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        if (!alpha[(y * width + x) * 4 + 3]) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    if (maxX < 0) return { left: 0, top: 0, width, height };
  }
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  const padding = Math.max(4, Math.round(span * 0.35));
  const size = Math.max(512, Math.ceil((span + 2 * padding) / 16) * 16);
  const cx = Math.round((minX + maxX) / 2);
  const cy = Math.round((minY + maxY) / 2);
  return {
    left: Math.max(0, Math.min(width - size, cx - size / 2)),
    top: Math.max(0, Math.min(height - size, cy - size / 2)),
    width: Math.min(size, width),
    height: Math.min(size, height),
  };
}
