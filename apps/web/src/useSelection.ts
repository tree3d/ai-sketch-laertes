import { computed, ref, shallowRef, triggerRef, watch } from 'vue';
import {
  MAX_SELECTION_FEATHER,
  SelectionMask,
  type FeatheredSelection,
  selectionPath,
  type SelectionOperation,
  type SelectionPoint,
  type SelectionShape,
} from './selection';

const FEATHER_KEY = 'ai-sketch:selection-feather:v1';
function loadFeather(): number {
  try {
    const value = Number(localStorage.getItem(FEATHER_KEY));
    return Number.isFinite(value)
      ? Math.max(0, Math.min(MAX_SELECTION_FEATHER, Math.round(value)))
      : 0;
  } catch {
    return 0;
  }
}

export function useSelection(view: {
  dimensions: () => { width: number; height: number } | null;
  point: (x: number, y: number) => SelectionPoint;
  zoom: () => number;
}) {
  const shape = ref<SelectionShape>('lasso');
  const operation = ref<SelectionOperation>('replace');
  /** Outward feather for AI masks and result stitching, in document pixels. Painting stays hard. */
  const feather = ref(loadFeather());
  watch(feather, (value) => {
    try {
      localStorage.setItem(FEATHER_KEY, String(value));
    } catch {
      // Storage can be unavailable; the value still applies this session.
    }
  });
  const mask = shallowRef<SelectionMask | null>(null);
  const draft = shallowRef<{
    pointerId: number;
    shape: SelectionShape;
    operation: SelectionOperation;
    points: SelectionPoint[];
  } | null>(null);
  const preview = computed(() =>
    draft.value ? selectionPath(draft.value.shape, draft.value.points) : '',
  );

  function point(event: PointerEvent): SelectionPoint {
    const dimensions = view.dimensions()!;
    const position = view.point(event.clientX, event.clientY);
    return {
      x: Math.max(0, Math.min(dimensions.width, position.x)),
      y: Math.max(0, Math.min(dimensions.height, position.y)),
    };
  }
  function start(event: PointerEvent): void {
    if (draft.value || !view.dimensions()) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const position = view.point(event.clientX, event.clientY);
    const dimensions = view.dimensions()!;
    if (
      position.x < 0 ||
      position.y < 0 ||
      position.x > dimensions.width ||
      position.y > dimensions.height
    )
      return;
    draft.value = {
      pointerId: event.pointerId,
      shape: shape.value,
      operation: operation.value,
      points: [position],
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent): void {
    const current = draft.value;
    if (!current || current.pointerId !== event.pointerId) return;
    const events = event.getCoalescedEvents?.();
    for (const sample of events?.length ? events : [event]) {
      const position = point(sample);
      if (current.shape === 'lasso') {
        const last = current.points.at(-1)!;
        if (Math.hypot(position.x - last.x, position.y - last.y) * view.zoom() >= 1)
          current.points.push(position);
      } else current.points[1] = position;
    }
    triggerRef(draft);
  }
  function finish(event: PointerEvent): boolean {
    const current = draft.value;
    if (!current || current.pointerId !== event.pointerId) return false;
    move(event);
    draft.value = null;
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const point of current.points) {
      left = Math.min(left, point.x);
      top = Math.min(top, point.y);
      right = Math.max(right, point.x);
      bottom = Math.max(bottom, point.y);
    }
    const width = right - left;
    const height = bottom - top;
    if (
      width * view.zoom() < 2 ||
      height * view.zoom() < 2 ||
      (current.shape === 'lasso' && current.points.length < 3)
    )
      return true;
    const dimensions = view.dimensions()!;
    mask.value ??= new SelectionMask(dimensions.width, dimensions.height);
    mask.value.apply(selectionPath(current.shape, current.points), current.operation);
    triggerRef(mask);
    return true;
  }
  function cancel(pointerId?: number): void {
    if (pointerId === undefined || draft.value?.pointerId === pointerId) draft.value = null;
  }
  function clear(): void {
    cancel();
    mask.value = null;
  }
  function invert(): void {
    cancel();
    mask.value?.invert();
    triggerRef(mask);
  }
  /** The current mask's feathered edit area and stitch weight; null without a selection. */
  function feathered(): FeatheredSelection | null {
    return mask.value?.feathered(feather.value) ?? null;
  }
  return {
    shape,
    operation,
    feather,
    mask,
    preview,
    start,
    move,
    finish,
    cancel,
    clear,
    invert,
    feathered,
  };
}
