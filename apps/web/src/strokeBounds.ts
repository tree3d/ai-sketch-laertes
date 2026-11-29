import type { DynamicDab } from '@ai-sketch/engine';

export type DirtyRect = { x: number; y: number; width: number; height: number };

/** Document-space pixels touched by one batch, including antialiasing at each dab edge. */
export function strokeBounds(
  dabs: readonly DynamicDab[],
  width: number,
  height: number,
): DirtyRect | null {
  if (!dabs.length) return null;
  let left = width,
    top = height,
    right = 0,
    bottom = 0;
  for (const dab of dabs) {
    const radius = Math.max(0.5, dab.diameter / 2) + 2;
    left = Math.min(left, dab.x - radius);
    top = Math.min(top, dab.y - radius);
    right = Math.max(right, dab.x + radius);
    bottom = Math.max(bottom, dab.y + radius);
  }
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  const endX = Math.min(width, Math.ceil(right));
  const endY = Math.min(height, Math.ceil(bottom));
  return endX > x && endY > y ? { x, y, width: endX - x, height: endY - y } : null;
}
