export interface OneEuroParams {
  /** Minimum cutoff frequency (Hz). */
  minCutoff: number;
  /** Speed coefficient; lag ≈ 1/(2π·beta) for fast motion. */
  beta: number;
  /** Cutoff for the derivative low-pass (Hz). */
  dCutoff: number;
}

/** Default "low" 1€ setting: fast strokes lag ≈ 1/(2π·0.12) ≈ 1.3 px. */
export const DEFAULT_ONE_EURO: OneEuroParams = { minCutoff: 1.0, beta: 0.12, dCutoff: 1.0 };

export interface StreamLineParams {
  /** Pulled-string radius in document px. */
  radius: number;
}

/** Weighted average of recent samples. Old samples decay linearly to zero. */
export class StabilizerState {
  private samples: SmoothPoint[] = [];
  constructor(readonly windowMs: number) {}
  push(sample: SmoothPoint): SmoothResult {
    this.samples.push(sample);
    const cutoff = sample.time - this.windowMs;
    while (this.samples.length > 1 && this.samples[0]!.time < cutoff) this.samples.shift();
    let sum = 0,
      x = 0,
      y = 0;
    for (const point of this.samples) {
      const weight = 1 + Math.max(0, point.time - cutoff) / Math.max(1, this.windowMs);
      sum += weight;
      x += point.x * weight;
      y += point.y * weight;
    }
    return { x: x / sum, y: y / sum };
  }
  clone(): StabilizerState {
    const copy = new StabilizerState(this.windowMs);
    copy.samples = this.samples.map((sample) => ({ ...sample }));
    return copy;
  }
}

export const DEFAULT_STREAM_LINE: StreamLineParams = { radius: 8 };

export interface SmoothPoint {
  x: number;
  y: number;
  time: number;
}

export interface SmoothResult {
  x: number;
  y: number;
}

function alpha(cutoff: number, teSeconds: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / teSeconds);
}

/** One Euro filter on a single scalar series (Casiez et al. 2012). */
export class OneEuroScalar {
  private prevValue = 0;
  private prevDerivative = 0;
  private prevTime = 0;
  private hasPrev = false;

  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly dCutoff: number,
  ) {}

  /** A copy with the same filter state, for speculative (preview) passes. */
  clone(): OneEuroScalar {
    const c = new OneEuroScalar(this.minCutoff, this.beta, this.dCutoff);
    c.prevValue = this.prevValue;
    c.prevDerivative = this.prevDerivative;
    c.prevTime = this.prevTime;
    c.hasPrev = this.hasPrev;
    return c;
  }

  filter(value: number, timeSeconds: number): number {
    if (!this.hasPrev) {
      this.prevValue = value;
      this.prevDerivative = 0;
      this.prevTime = timeSeconds;
      this.hasPrev = true;
      return value;
    }
    const dt = timeSeconds - this.prevTime;
    this.prevTime = timeSeconds;
    if (dt <= 0) return this.prevValue;
    // Clamp the sample period so a burst of same-timestamp events can't
    // produce a zero/negative or huge time step.
    const te = Math.min(Math.max(dt, 1 / 1000), 0.1);

    const dx = (value - this.prevValue) / te;
    const dAlpha = alpha(this.dCutoff, te);
    const edx = dAlpha * dx + (1 - dAlpha) * this.prevDerivative;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = alpha(cutoff, te);
    const filtered = a * value + (1 - a) * this.prevValue;

    this.prevValue = filtered;
    this.prevDerivative = edx;
    return filtered;
  }
}

/** Smooths x/y (in place, in time order) with the 1€ filter. */
export function smoothOneEuro(
  samples: readonly SmoothPoint[],
  params: OneEuroParams = DEFAULT_ONE_EURO,
): SmoothResult[] {
  const fx = new OneEuroScalar(params.minCutoff, params.beta, params.dCutoff);
  const fy = new OneEuroScalar(params.minCutoff, params.beta, params.dCutoff);
  return samples.map((s) => {
    const t = s.time / 1000;
    return { x: fx.filter(s.x, t), y: fy.filter(s.y, t) };
  });
}

/**
 * StreamLine "pulled string" filter: the output trails the input by at most
 * `radius` px, never closer to the input than the distance a string of that
 * length would allow.
 */
export function smoothStreamLine(
  samples: readonly { x: number; y: number }[],
  params: StreamLineParams = DEFAULT_STREAM_LINE,
): SmoothResult[] {
  const out: SmoothResult[] = [];
  let tailX = 0;
  let tailY = 0;
  let hasTail = false;
  for (const s of samples) {
    if (!hasTail) {
      tailX = s.x;
      tailY = s.y;
      hasTail = true;
    } else {
      const dx = s.x - tailX;
      const dy = s.y - tailY;
      const d = Math.hypot(dx, dy);
      if (d > params.radius) {
        const scale = (d - params.radius) / d;
        tailX += dx * scale;
        tailY += dy * scale;
      }
    }
    out.push({ x: tailX, y: tailY });
  }
  return out;
}

/**
 * Stateful StreamLine "pulled string" filter, one sample at a time. Equivalent
 * to feeding the same samples through `smoothStreamLine` in order.
 */
export class StreamLineState {
  private tailX = 0;
  private tailY = 0;
  private hasTail = false;

  constructor(readonly radius: number) {}

  /** Pushes one point and returns the smoothed position. */
  push(x: number, y: number): { x: number; y: number } {
    if (!this.hasTail) {
      this.tailX = x;
      this.tailY = y;
      this.hasTail = true;
    } else {
      const dx = x - this.tailX;
      const dy = y - this.tailY;
      const d = Math.hypot(dx, dy);
      if (d > this.radius) {
        const scale = (d - this.radius) / d;
        this.tailX += dx * scale;
        this.tailY += dy * scale;
      }
    }
    return { x: this.tailX, y: this.tailY };
  }

  /** A copy with the same tail state, for speculative (preview) passes. */
  clone(): StreamLineState {
    const c = new StreamLineState(this.radius);
    c.tailX = this.tailX;
    c.tailY = this.tailY;
    c.hasTail = this.hasTail;
    return c;
  }
}
