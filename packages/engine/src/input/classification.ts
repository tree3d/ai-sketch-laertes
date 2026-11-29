import type { PointerEventLike, PointerKind } from './types';

/** Contact width/height (CSS px) above which a touch is treated as a palm. */
export const PALM_THRESHOLD = 40;

/** The barrel-switch bit in PointerEvent.buttons that marks an eraser stroke. */
export const ERASER_BUTTON = 32;

/** Normalizes a DOM pointerType string to the union the pipeline understands. */
export function pointerKind(pointerType: string): PointerKind {
  return pointerType === 'pen' || pointerType === 'mouse' || pointerType === 'touch'
    ? pointerType
    : 'touch';
}

/** A touch with a contact width or height above the palm threshold is a palm. */
export function isPalm(event: Pick<PointerEventLike, 'width' | 'height'>): boolean {
  return event.width > PALM_THRESHOLD || event.height > PALM_THRESHOLD;
}

export type InputAction =
  | { kind: 'stroke'; pointerType: PointerKind; eraser: boolean }
  | { kind: 'hover' }
  | { kind: 'gesture' }
  | { kind: 'ignore' };

export interface ClassificationContext {
  penSeen: boolean;
  penOnly: boolean;
  /** Touch pointers already down (excluding the event being classified). */
  activeTouchCount: number;
}

/**
 * Decides what one pointer event means for the pipeline:
 * - pen/mouse with buttons pressed → a stroke (pen barrel marks an eraser);
 * - pen/mouse with no buttons → hover;
 * - a palm-sized touch → ignored;
 * - a second concurrent touch → the two-finger view gesture;
 * - a single touch → a stroke only while pen-only allows it.
 */
export function classifyPointer(event: PointerEventLike, ctx: ClassificationContext): InputAction {
  const kind = pointerKind(event.pointerType);
  if (kind === 'pen') {
    if (event.buttons === 0) return { kind: 'hover' };
    return {
      kind: 'stroke',
      pointerType: 'pen',
      eraser: (event.buttons & ERASER_BUTTON) !== 0,
    };
  }
  if (kind === 'mouse') {
    if (event.buttons === 0) return { kind: 'hover' };
    return { kind: 'stroke', pointerType: 'mouse', eraser: false };
  }
  // touch
  if (isPalm(event)) return { kind: 'ignore' };
  if (ctx.activeTouchCount >= 1) return { kind: 'gesture' };
  if (ctx.penOnly && ctx.penSeen) return { kind: 'ignore' };
  return { kind: 'stroke', pointerType: 'touch', eraser: false };
}
