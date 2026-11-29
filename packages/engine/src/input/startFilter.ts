import type { NormalizedSample } from './types';

export interface StartFilterParams {
  /** Ramp window in milliseconds. */
  rampMs: number;
  /** Number of leading samples to cover (whichever span is longer wins). */
  rampSamples: number;
}

export const DEFAULT_START_FILTER: StartFilterParams = { rampMs: 8, rampSamples: 3 };

/**
 * Start-of-stroke filter: for the first `rampMs` ms or the first
 * `rampSamples` samples (whichever is longer), output pressure ramps linearly
 * from 0 toward the real value and can never exceed the ramp. This kills the
 * Redmi Smart Pen's first-sample pressure spike.
 */
export function applyStartFilter(
  samples: readonly NormalizedSample[],
  params: StartFilterParams = DEFAULT_START_FILTER,
): NormalizedSample[] {
  if (samples.length === 0) return [];
  const first = samples[0]!;
  const t0 = first.time;
  let rampEnd = t0 + params.rampMs;
  if (samples.length >= params.rampSamples) {
    const third = samples[params.rampSamples - 1]!;
    rampEnd = Math.max(rampEnd, third.time);
  }
  const rampDuration = Math.max(rampEnd - t0, 1e-6);
  return samples.map((sample) => {
    const elapsed = sample.time - t0;
    if (elapsed >= rampDuration) return sample;
    const ramp = Math.max(0, elapsed / rampDuration);
    return { ...sample, pressure: Math.min(sample.pressure, ramp) };
  });
}

/**
 * Stateful start-of-stroke filter. Buffers the first `rampSamples` samples
 * (whose ramp end is unknown until the last of them arrives), then finalizes
 * each subsequent sample immediately. `flush()` finalizes any still-buffered
 * samples using `t0 + rampMs`, exactly as the batch `applyStartFilter` does for
 * a stroke shorter than `rampSamples`.
 */
export class StartFilterState {
  private t0: number | null = null;
  private rampEnd: number | null = null;
  private readonly held: NormalizedSample[] = [];

  constructor(private readonly params: StartFilterParams) {}

  /** Pushes one sample, returning any samples whose ramp window is now final. */
  push(sample: NormalizedSample): NormalizedSample[] {
    if (this.t0 === null) this.t0 = sample.time;
    if (this.rampEnd === null) {
      this.held.push(sample);
      if (this.held.length >= Math.max(1, this.params.rampSamples)) {
        this.rampEnd = Math.max(
          this.t0 + this.params.rampMs,
          this.held[Math.max(0, this.params.rampSamples - 1)]!.time,
        );
        const out = this.held.map((s) => this.apply(s));
        this.held.length = 0;
        return out;
      }
      return [];
    }
    return [this.apply(sample)];
  }

  /** Finalizes any buffered samples, then returns them (once). */
  flush(): NormalizedSample[] {
    if (this.t0 === null) return [];
    if (this.rampEnd === null) {
      this.rampEnd = this.t0 + this.params.rampMs;
      const out = this.held.map((s) => this.apply(s));
      this.held.length = 0;
      return out;
    }
    return [];
  }

  private apply(sample: NormalizedSample): NormalizedSample {
    const rampDuration = Math.max(this.rampEnd! - this.t0!, 1e-6);
    const elapsed = sample.time - this.t0!;
    if (elapsed >= rampDuration) return sample;
    const ramp = Math.max(0, elapsed / rampDuration);
    return { ...sample, pressure: Math.min(sample.pressure, ramp) };
  }
}
