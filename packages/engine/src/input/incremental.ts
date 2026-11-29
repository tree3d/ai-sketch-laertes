import {
  normalizePressure,
  tiltToAltitudeAzimuth,
  REDMI_SMART_PEN_CURVE,
  type PressureCurve,
} from './pressure';
import { DEFAULT_START_FILTER, StartFilterState } from './startFilter';
import {
  DEFAULT_ONE_EURO,
  OneEuroScalar,
  StreamLineState,
  StabilizerState,
  type OneEuroParams,
} from './smoothing';
import { resampleSegment, resampleSegments } from './interpolation';
import { controlDab, DEFAULT_SPACING, type PipelineConfig, type SmoothingConfig } from './pipeline';
import type { Dab, NormalizedSample, RawSample } from './types';

/**
 * A smoothing stage that turns one normalized sample into one control point.
 * State lives here so preview passes can clone it (O(1)) instead of re-running
 * the smoother over the whole stroke.
 */
interface Smoother {
  push(sample: NormalizedSample): Dab;
  clone(): Smoother;
}

class OneEuroSmoother implements Smoother {
  private fx: OneEuroScalar;
  private fy: OneEuroScalar;

  constructor(private readonly params: OneEuroParams) {
    this.fx = new OneEuroScalar(params.minCutoff, params.beta, params.dCutoff);
    this.fy = new OneEuroScalar(params.minCutoff, params.beta, params.dCutoff);
  }

  push(sample: NormalizedSample): Dab {
    const t = sample.time / 1000;
    return controlDab(sample, { x: this.fx.filter(sample.x, t), y: this.fy.filter(sample.y, t) });
  }

  clone(): Smoother {
    const c = new OneEuroSmoother(this.params);
    c.fx = this.fx.clone();
    c.fy = this.fy.clone();
    return c;
  }
}

class StreamLineSmoother implements Smoother {
  private state: StreamLineState;

  constructor(private readonly radius: number) {
    this.state = new StreamLineState(radius);
  }

  push(sample: NormalizedSample): Dab {
    return controlDab(sample, this.state.push(sample.x, sample.y));
  }

  clone(): Smoother {
    const c = new StreamLineSmoother(this.radius);
    c.state = this.state.clone();
    return c;
  }
}

class StabilizerSmoother implements Smoother {
  private state: StabilizerState;
  constructor(private readonly windowMs: number) {
    this.state = new StabilizerState(windowMs);
  }
  push(sample: NormalizedSample): Dab {
    return { ...sample, ...this.state.push(sample) };
  }
  clone(): Smoother {
    const copy = new StabilizerSmoother(this.windowMs);
    copy.state = this.state.clone();
    return copy;
  }
}

function createSmoother(config: SmoothingConfig): Smoother {
  if (config.kind === 'streamLine') return new StreamLineSmoother(config.params.radius);
  if (config.kind === 'stabilizer') return new StabilizerSmoother(config.params.windowMs);
  return new OneEuroSmoother(config.params);
}

/**
 * Incremental arc-length resampler with a sliding control window. Each new
 * control point makes at most one more segment final (a Catmull-Rom segment is
 * final once its next control point arrives), and the carry across segments
 * keeps spacing uniform across update boundaries.
 */
class ResamplerState {
  private carry = 0;
  private prev: Dab | null = null;
  private w0: Dab | null = null;
  private w1: Dab | null = null;
  private lastDab: Dab | null = null;

  constructor(private readonly spacing: number) {}

  /** Adds one control point, appending any newly-final dabs to `out`. */
  addControlPoint(p: Dab, out: Dab[]): void {
    if (this.w0 === null) {
      this.w0 = p;
      this.lastDab = { ...p };
      out.push(this.lastDab);
      return;
    }
    if (this.w1 === null) {
      this.w1 = p;
      return;
    }
    // w0→w1 is now final (its next control point `p` has arrived).
    const p0 = this.prev ?? this.w0;
    const p1 = this.w0;
    const p2 = this.w1;
    const seg = resampleSegment(p0, p1, p2, p, this.spacing, this.carry);
    this.carry = seg.carry;
    for (let k = 0; k < seg.dabs.length; k++) out.push(seg.dabs[k]!);
    if (seg.dabs.length > 0) this.lastDab = seg.dabs[seg.dabs.length - 1]!;
    this.prev = p1;
    this.w0 = this.w1;
    this.w1 = p;
  }

  /** Finalizes the last segment (end tangent = last two points) and endpoint. */
  flush(): Dab[] {
    const out: Dab[] = [];
    if (this.w0 !== null && this.w1 !== null) {
      const p0 = this.prev ?? this.w0;
      const seg = resampleSegment(p0, this.w0, this.w1, this.w1, this.spacing, this.carry);
      this.carry = seg.carry;
      for (let k = 0; k < seg.dabs.length; k++) out.push(seg.dabs[k]!);
    }
    const lastPoint = this.w1 ?? this.w0;
    if (lastPoint) {
      const lastDab = out.length > 0 ? out[out.length - 1]! : this.lastDab;
      if (!lastDab || Math.hypot(lastPoint.x - lastDab.x, lastPoint.y - lastDab.y) > 1e-6) {
        out.push({ ...lastPoint });
      }
    }
    if (out.length > 0) this.lastDab = out[out.length - 1]!;
    return out;
  }

  snapshot(): { carry: number; prev: Dab | null; w: Dab[] } {
    const w: Dab[] = [];
    if (this.w0) w.push({ ...this.w0 });
    if (this.w1) w.push({ ...this.w1 });
    return {
      carry: this.carry,
      prev: this.prev ? { ...this.prev } : null,
      w,
    };
  }
}

/**
 * The stateful equivalent of `processStroke`: normalize → start filter → smooth
 * → spline, one raw sample at a time. `push` returns newly-final dabs; `flush`
 * finalizes the tail so the last dab lands on the last filtered point.
 *
 * Feeding samples one at a time and concatenating every `push` result plus the
 * `flush` result yields exactly the same dabs as the batch `processStroke`.
 */
export class StrokePipeline {
  private readonly curve: PressureCurve;
  private readonly startFilter: StartFilterState;
  private readonly smoother: Smoother;
  private readonly resampler: ResamplerState;
  private readonly spacing: number;

  constructor(config: PipelineConfig = {}) {
    this.curve = config.pressureCurve ?? REDMI_SMART_PEN_CURVE;
    this.startFilter = new StartFilterState(config.startFilter ?? DEFAULT_START_FILTER);
    this.smoother = createSmoother(
      config.smoothing ?? { kind: 'oneEuro', params: DEFAULT_ONE_EURO },
    );
    this.spacing = config.spacing ?? DEFAULT_SPACING;
    this.resampler = new ResamplerState(this.spacing);
  }

  /** Pushes one raw sample, returning the newly-final dabs (possibly empty). */
  push(sample: RawSample): Dab[] {
    const out: Dab[] = [];
    this.pushInto(sample, out);
    return out;
  }

  /**
   * Hot path: appends newly-final dabs to `out` without allocating a return
   * array. Callers that already accumulate dabs (e.g. one pointer event's worth
   * of coalesced samples) use this to avoid an extra array per sample.
   */
  pushInto(sample: RawSample, out: Dab[]): void {
    const normalized = this.normalize(sample);
    for (const f of this.startFilter.push(normalized)) {
      this.resampler.addControlPoint(this.smoother.push(f), out);
    }
  }

  /** Finalizes the pending segment and endpoint, returning the remaining dabs. */
  flush(): Dab[] {
    const out: Dab[] = [];
    for (const f of this.startFilter.flush()) {
      this.resampler.addControlPoint(this.smoother.push(f), out);
    }
    for (const d of this.resampler.flush()) out.push(d);
    return out;
  }

  /**
   * Speculative dabs for the not-yet-final tail plus `predicted` samples. Uses
   * clones of the smoother/resampler state, so it never disturbs committed
   * dabs. Empty until at least a pending segment (or a prediction) exists.
   */
  preview(predicted: readonly RawSample[]): Dab[] {
    const snap = this.resampler.snapshot();
    const smoother = this.smoother.clone();
    const predictedCtrl: Dab[] = predicted.map((p) => smoother.push(this.normalize(p)));
    const ctrl = [...snap.w, ...predictedCtrl];
    if (ctrl.length < 2) return [];
    return resampleSegments(ctrl, this.spacing, snap.carry, snap.prev, true).dabs;
  }

  private normalize(sample: RawSample): NormalizedSample {
    const pressure = normalizePressure(sample.pointerType, sample.pressure, this.curve);
    const { altitude, azimuth } = tiltToAltitudeAzimuth(sample.tiltX, sample.tiltY);
    return { ...sample, pressure, altitude, azimuth };
  }
}
