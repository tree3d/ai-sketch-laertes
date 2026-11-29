/** Shared types for the pen input pipeline. */

export type PointerKind = 'pen' | 'mouse' | 'touch';

/**
 * A single raw pointer sample in document space, after capture converts the
 * client position through the view (screenToDoc). `time` is a
 * DOMHighResTimeStamp in milliseconds; `tiltX`/`tiltY`/`twist` are degrees.
 */
export interface RawSample {
  x: number;
  y: number;
  /** Raw 0–1 as reported by the pointer. */
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  time: number;
  pointerType: PointerKind;
}

/** A normalized sample: pressure through the curve plus derived tilt angles. */
export interface NormalizedSample extends RawSample {
  /** Altitude angle in radians: 0 flat on the surface, π/2 perpendicular. */
  altitude: number;
  /** Azimuth angle in radians. */
  azimuth: number;
}

/** A resampled dab — the unit the renderer draws. */
export interface Dab {
  x: number;
  y: number;
  /** Normalized 0–1. */
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  altitude: number;
  azimuth: number;
  time: number;
}

/** The completed stroke captured for the test hook. */
export interface LastStroke {
  pointerType: PointerKind;
  eraser: boolean;
  rawSamples: RawSample[];
  dabs: Dab[];
}

export interface InputState {
  penSeen: boolean;
  penOnly: boolean;
  /** Pen/mouse hover position in document space, or null when not hovering. */
  hover: { x: number; y: number } | null;
}

/** Events emitted to an onStroke listener. */
export type StrokeEvent =
  | { type: 'strokeStart'; pointerType: PointerKind; eraser: boolean }
  | { type: 'strokeUpdate'; newDabs: Dab[]; previewDabs: Dab[]; final?: boolean }
  | { type: 'strokeEnd' }
  | { type: 'strokeCancel' };

/** The DOM PointerEvent surface the input capture needs (kept structural). */
export interface PointerEventLike {
  pointerId: number;
  pointerType: string;
  buttons: number;
  width: number;
  height: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  clientX: number;
  clientY: number;
  timeStamp: number;
  getCoalescedEvents(): PointerEventLike[];
  getPredictedEvents(): PointerEventLike[];
}
