export type SelectionShape = 'lasso' | 'rectangle' | 'ellipse';
export type SelectionOperation = 'replace' | 'add' | 'subtract';
export interface SelectionPoint {
  x: number;
  y: number;
}

/** Document coordinates, shared by the preview and raster mask. */
export function selectionPath(shape: SelectionShape, points: readonly SelectionPoint[]): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return '';
  if (shape === 'lasso') return `M${points.map((point) => `${point.x},${point.y}`).join('L')}Z`;
  const x = Math.min(first.x, last.x);
  const y = Math.min(first.y, last.y);
  const width = Math.abs(last.x - first.x);
  const height = Math.abs(last.y - first.y);
  if (shape === 'rectangle') return `M${x},${y}h${width}v${height}h${-width}Z`;
  const rx = width / 2;
  const ry = height / 2;
  return `M${x},${y + ry}a${rx},${ry} 0 1 0 ${width},0a${rx},${ry} 0 1 0 ${-width},0Z`;
}

/** Largest selection feather, in document pixels. */
export const MAX_SELECTION_FEATHER = 64;

/** A feathered selection for AI edits (crop/feather/stitch approach). */
export interface FeatheredSelection {
  /** Hard edit area for the model: the selection grown outward by the feather. */
  region: HTMLCanvasElement;
  /** Stitch weight: opaque on the selection, fading linearly to 0 at `feather` px outside. */
  coverage: HTMLCanvasElement;
}

/** A transient document-wide mask. Null in the app means unrestricted painting;
 * an existing mask with no coverage means nothing is selected. */
export class SelectionMask {
  readonly canvas: HTMLCanvasElement;
  readonly coverage: Uint8Array;
  outline = '';
  hasPixels = false;
  /** Increments on every edit, so views can redraw an unchanged object. */
  revision = 0;
  private distance: { revision: number; field: Float32Array } | null = null;
  private featherCache: ({ revision: number; feather: number } & FeatheredSelection) | null = null;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.coverage = new Uint8Array(width * height);
  }

  apply(path: string, operation: SelectionOperation): void {
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.save();
    if (operation === 'replace') ctx.clearRect(0, 0, this.width, this.height);
    ctx.globalCompositeOperation = operation === 'subtract' ? 'destination-out' : 'source-over';
    ctx.fillStyle = '#fff';
    ctx.fill(new Path2D(path));
    ctx.restore();
    this.update();
  }

  invert(): void {
    const inverted = document.createElement('canvas');
    inverted.width = this.width;
    inverted.height = this.height;
    const ctx = inverted.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(this.canvas, 0, 0);
    const target = this.canvas.getContext('2d')!;
    target.clearRect(0, 0, this.width, this.height);
    target.drawImage(inverted, 0, 0);
    this.update();
  }

  /**
   * Feathers outward: the selection grows by
   * `feather` px for the model, and the stitch weight stays opaque on everything
   * selected, fading linearly (chamfer distance) to 0 at `feather` px outside. So the
   * whole selection gets the full edit; only the band past its edge blends back.
   * The distance field is cached per edit, so dragging the slider only remaps it.
   * Feather 0 returns the hard mask for both. Callers must not draw into the
   * result and must copy it before the feather or selection changes again.
   */
  feathered(feather: number): FeatheredSelection {
    if (feather <= 0) return { region: this.canvas, coverage: this.canvas };
    const cached = this.featherCache;
    if (cached?.revision === this.revision && cached.feather === feather) return cached;
    const { width, height, coverage } = this;
    const field = this.distanceField();
    // Reuse the canvases across slider moves; callers copy them before the next change.
    const canvases = {
      region: cached?.region ?? document.createElement('canvas'),
      coverage: cached?.coverage ?? document.createElement('canvas'),
    };
    const soft = new ImageData(width, height);
    const hard = new ImageData(width, height);
    for (let index = 0; index < field.length; index++) {
      const distance = field[index]!;
      const weight = Math.max(
        coverage[index]!,
        Math.round(Math.max(0, 1 - distance / feather) * 255),
      );
      const offset = index * 4;
      soft.data[offset] = soft.data[offset + 1] = soft.data[offset + 2] = 255;
      soft.data[offset + 3] = weight;
      hard.data[offset] = hard.data[offset + 1] = hard.data[offset + 2] = 255;
      hard.data[offset + 3] = weight > 0 ? 255 : 0;
    }
    for (const [canvas, image] of [
      [canvases.coverage, soft],
      [canvases.region, hard],
    ] as const) {
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')!.putImageData(image, 0, 0);
    }
    this.featherCache = { revision: this.revision, feather, ...canvases };
    return this.featherCache;
  }

  /** Chamfer distance in pixels from each unselected pixel to the selection; 0 inside. */
  private distanceField(): Float32Array {
    if (this.distance?.revision === this.revision) return this.distance.field;
    const { width, height, coverage } = this;
    const field = this.distance?.field ?? new Float32Array(width * height);
    for (let index = 0; index < field.length; index++)
      field[index] = coverage[index]! >= 128 ? 0 : 1e9;
    const diagonal = Math.SQRT2;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        let distance = field[index]!;
        if (!distance) continue;
        if (x > 0) distance = Math.min(distance, field[index - 1]! + 1);
        if (y > 0) {
          distance = Math.min(distance, field[index - width]! + 1);
          if (x > 0) distance = Math.min(distance, field[index - width - 1]! + diagonal);
          if (x < width - 1) distance = Math.min(distance, field[index - width + 1]! + diagonal);
        }
        field[index] = distance;
      }
    for (let y = height - 1; y >= 0; y--)
      for (let x = width - 1; x >= 0; x--) {
        const index = y * width + x;
        let distance = field[index]!;
        if (!distance) continue;
        if (x < width - 1) distance = Math.min(distance, field[index + 1]! + 1);
        if (y < height - 1) {
          distance = Math.min(distance, field[index + width]! + 1);
          if (x < width - 1) distance = Math.min(distance, field[index + width + 1]! + diagonal);
          if (x > 0) distance = Math.min(distance, field[index + width - 1]! + diagonal);
        }
        field[index] = distance;
      }
    this.distance = { revision: this.revision, field };
    return field;
  }

  private update(): void {
    this.revision++;
    const pixels = this.canvas.getContext('2d')!.getImageData(0, 0, this.width, this.height).data;
    this.hasPixels = false;
    for (let index = 0; index < this.coverage.length; index++) {
      this.coverage[index] = pixels[index * 4 + 3]!;
      if (this.coverage[index]) this.hasPixels = true;
    }
    this.outline = maskOutline(this.coverage, this.width, this.height);
  }
}

/** Trace the final mask, including holes and unions, rather than drawing the
 * construction shapes. Merge adjacent boundary pixels into line segments.
 * Runs only on selection edits, never on brush samples or animation frames. */
function maskOutline(coverage: Uint8Array, width: number, height: number): string {
  const segments: string[] = [];
  const selected = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && coverage[y * width + x]! >= 128;
  for (let y = 0; y <= height; y++) {
    let start = -1;
    for (let x = 0; x <= width; x++) {
      const edge = x < width && selected(x, y - 1) !== selected(x, y);
      if (edge && start < 0) start = x;
      if (!edge && start >= 0) {
        segments.push(`M${start},${y}h${x - start}`);
        start = -1;
      }
    }
  }
  for (let x = 0; x <= width; x++) {
    let start = -1;
    for (let y = 0; y <= height; y++) {
      const edge = y < height && selected(x - 1, y) !== selected(x, y);
      if (edge && start < 0) start = y;
      if (!edge && start >= 0) {
        segments.push(`M${x},${start}v${y - start}`);
        start = -1;
      }
    }
  }
  return segments.join('');
}
