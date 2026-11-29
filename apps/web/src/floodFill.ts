/** How far (0–255, per RGBA channel) a pixel may differ from the tapped one and still fill. */
export const FILL_TOLERANCE = 40;

/** Pixels a bucket tap fills: `mask` is document-sized (255 = fill), bounds are inclusive. */
export interface FillRegion {
  mask: Uint8Array;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Contiguous (4-connected) area around (x, y) whose colour is within `tolerance` of the tapped
 * pixel, grown by one pixel so the fill slides under antialiased line edges instead of leaving
 * a light halo between the fill and the line. `pixels` is straight RGBA, `width × height`.
 */
export function floodRegion(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  tolerance = FILL_TOLERANCE,
): FillRegion | null {
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const seed = (y * width + x) * 4;
  const r = pixels[seed]!,
    g = pixels[seed + 1]!,
    b = pixels[seed + 2]!,
    a = pixels[seed + 3]!;
  const matches = (index: number) => {
    const i = index * 4;
    return (
      Math.abs(pixels[i]! - r) <= tolerance &&
      Math.abs(pixels[i + 1]! - g) <= tolerance &&
      Math.abs(pixels[i + 2]! - b) <= tolerance &&
      Math.abs(pixels[i + 3]! - a) <= tolerance
    );
  };
  const filled = new Uint8Array(width * height);
  let left = x,
    right = x,
    top = y,
    bottom = y;
  // Scanline fill: fill a whole horizontal run, then queue the run starts above and below it.
  const stack = [x, y];
  while (stack.length) {
    const sy = stack.pop()!;
    const sx = stack.pop()!;
    const row = sy * width;
    if (filled[row + sx] || !matches(row + sx)) continue;
    let start = sx;
    while (start > 0 && !filled[row + start - 1] && matches(row + start - 1)) start--;
    let end = sx;
    while (end < width - 1 && !filled[row + end + 1] && matches(row + end + 1)) end++;
    filled.fill(1, row + start, row + end + 1);
    if (start < left) left = start;
    if (end > right) right = end;
    if (sy < top) top = sy;
    if (sy > bottom) bottom = sy;
    for (const ny of [sy - 1, sy + 1]) {
      if (ny < 0 || ny >= height) continue;
      const next = ny * width;
      let inRun = false;
      for (let nx = start; nx <= end; nx++) {
        const open = !filled[next + nx] && matches(next + nx);
        if (open && !inRun) stack.push(nx, ny);
        inRun = open;
      }
    }
  }
  // Grow by one pixel (8-neighbourhood) into the antialiased edge.
  const mask = new Uint8Array(width * height);
  const growLeft = Math.max(0, left - 1),
    growRight = Math.min(width - 1, right + 1),
    growTop = Math.max(0, top - 1),
    growBottom = Math.min(height - 1, bottom + 1);
  for (let py = growTop; py <= growBottom; py++)
    for (let px = growLeft; px <= growRight; px++) {
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx >= 0 && nx < width && filled[ny * width + nx]) {
            hit = 255;
            break;
          }
        }
      }
      mask[py * width + px] = hit;
    }
  return { mask, left: growLeft, top: growTop, right: growRight, bottom: growBottom };
}
