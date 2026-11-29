import {
  REDMI_SMART_PEN_CURVE,
  normalizePressure,
  tiltToAltitudeAzimuth,
  type PressureCurve,
} from './pressure';
import { applyStartFilter, DEFAULT_START_FILTER, type StartFilterParams } from './startFilter';
import {
  DEFAULT_ONE_EURO,
  smoothOneEuro,
  smoothStreamLine,
  StabilizerState,
  type OneEuroParams,
  type StreamLineParams,
} from './smoothing';
import { resampleDabs } from './interpolation';
import type { Dab, NormalizedSample, RawSample } from './types';

/** The control dab for a normalized sample at its smoothed position. */
export function controlDab(sample: NormalizedSample, at: { x: number; y: number }): Dab {
  return {
    x: at.x,
    y: at.y,
    pressure: sample.pressure,
    tiltX: sample.tiltX,
    tiltY: sample.tiltY,
    twist: sample.twist,
    altitude: sample.altitude,
    azimuth: sample.azimuth,
    time: sample.time,
  };
}

export type SmoothingConfig =
  | { kind: 'oneEuro'; params: OneEuroParams }
  | { kind: 'streamLine'; params: StreamLineParams }
  | { kind: 'stabilizer'; params: { windowMs: number } };

export interface PipelineConfig {
  pressureCurve?: PressureCurve;
  startFilter?: StartFilterParams;
  smoothing?: SmoothingConfig;
  /** Resampling spacing in document px (M1.4 will pass spacing × size). */
  spacing?: number;
}

export const DEFAULT_SPACING = 2;

/**
 * The full normalize → start-filter → smooth → interpolate pipeline. Pure and
 * deterministic for a given input and config, so it can be recomputed each
 * update and diffed for `newDabs`.
 */
export function processStroke(samples: readonly RawSample[], config: PipelineConfig = {}): Dab[] {
  if (samples.length === 0) return [];
  const curve = config.pressureCurve ?? REDMI_SMART_PEN_CURVE;
  const start = config.startFilter ?? DEFAULT_START_FILTER;
  const spacing = config.spacing ?? DEFAULT_SPACING;
  const smoothing = config.smoothing ?? { kind: 'oneEuro', params: DEFAULT_ONE_EURO };

  const normalized: NormalizedSample[] = samples.map((s) => {
    const pressure = normalizePressure(s.pointerType, s.pressure, curve);
    const { altitude, azimuth } = tiltToAltitudeAzimuth(s.tiltX, s.tiltY);
    return { ...s, pressure, altitude, azimuth };
  });

  const startFiltered = applyStartFilter(normalized, start);

  const smooth =
    smoothing.kind === 'streamLine'
      ? smoothStreamLine(startFiltered, smoothing.params)
      : smoothing.kind === 'stabilizer'
        ? (() => {
            const state = new StabilizerState(smoothing.params.windowMs);
            return startFiltered.map((sample) => state.push(sample));
          })()
        : smoothOneEuro(startFiltered, smoothing.params);

  const control: Dab[] = startFiltered.map((s, i) => controlDab(s, smooth[i]!));

  return resampleDabs(control, spacing);
}
