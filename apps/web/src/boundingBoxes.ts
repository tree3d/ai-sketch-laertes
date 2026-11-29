export interface BoundingBox {
  id: string;
  label: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export type BoxMode = 'draw' | 'select' | 'edit';
export type BoxHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const BOX_COLORS = ['#f92672', '#66d9ef', '#a6e22e', '#fd971f', '#ae81ff', '#e6db74'];
export const BOX_HANDLES: BoxHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export const MAX_BOXES = 100;
export function cloneBoxes(boxes: BoundingBox[]): BoundingBox[] {
  return boxes.map((box) => ({ ...box }));
}
export function handlePoint(box: BoundingBox, handle: BoxHandle) {
  return {
    x: box.x + (handle.includes('w') ? 0 : handle.includes('e') ? box.width : box.width / 2),
    y: box.y + (handle.includes('n') ? 0 : handle.includes('s') ? box.height : box.height / 2),
  };
}
export function resizeBox(
  box: BoundingBox,
  handle: BoxHandle,
  point: { x: number; y: number },
  dimensions: { width: number; height: number },
): BoundingBox {
  let left = box.x,
    top = box.y,
    right = box.x + box.width,
    bottom = box.y + box.height;
  if (handle.includes('w')) left = Math.max(0, Math.min(right - 1, point.x));
  if (handle.includes('e')) right = Math.min(dimensions.width, Math.max(left + 1, point.x));
  if (handle.includes('n')) top = Math.max(0, Math.min(bottom - 1, point.y));
  if (handle.includes('s')) bottom = Math.min(dimensions.height, Math.max(top + 1, point.y));
  return { ...box, x: left, y: top, width: right - left, height: bottom - top };
}
/** Saved guides are optional in older documents; discard invalid rows and clamp geometry. */
export function restoreBoxes(value: unknown, width: number, height: number): BoundingBox[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const result: BoundingBox[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const box = row as BoundingBox;
    if (
      typeof box.id !== 'string' ||
      !box.id ||
      ids.has(box.id) ||
      typeof box.label !== 'string' ||
      typeof box.color !== 'string' ||
      !/^#[0-9a-f]{6}$/i.test(box.color) ||
      ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
      box.width <= 0 ||
      box.height <= 0
    )
      continue;
    const x = Math.max(0, Math.min(width - 1, box.x));
    const y = Math.max(0, Math.min(height - 1, box.y));
    result.push({
      id: box.id,
      label: box.label.slice(0, 80),
      color: box.color,
      x,
      y,
      width: Math.min(width - x, box.width),
      height: Math.min(height - y, box.height),
    });
    ids.add(box.id);
    if (result.length === MAX_BOXES) break;
  }
  return result;
}
