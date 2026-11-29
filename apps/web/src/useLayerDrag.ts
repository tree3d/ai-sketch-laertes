import { onUnmounted, reactive, watch, type Ref } from 'vue';

/** Pixels a mouse, pen or thumbnail press moves before it becomes a drag. */
const DRAG_SLOP = 5;
/** A finger elsewhere on the row holds this long (moving less than HOLD_SLOP) to start dragging,
 * so a finger swipe still scrolls the list. */
const HOLD_MS = 300;
const HOLD_SLOP = 8;
/** Distance from the list's top/bottom edge where a drag scrolls it. */
const EDGE = 40;

interface Press {
  pointerId: number;
  pointerType: string;
  row: number;
  x: number;
  y: number;
  /** Started on the thumbnail handle (touch-action: none), which drags at once for any pointer. */
  handle: boolean;
  timer: number;
}

/**
 * Drag-and-drop reordering of the Layers list, for pen, finger and mouse (pointer events).
 * Rows are in display order (top layer first). While dragging, the pressed row follows the
 * pointer and the rows it passes slide aside to open its slot; the list scrolls near its edges.
 * `drop(from, to)` gets display indices when the order changed. Escape or a cancelled pointer
 * puts everything back.
 */
export function useLayerDrag(
  list: Ref<HTMLElement | null>,
  drop: (from: number, to: number) => void,
) {
  const state = reactive({
    /** Display index of the dragged row, or -1. */
    from: -1,
    to: -1,
    offset: 0,
    pitch: 0,
    /** Rows jump to their new places without animating after a drop. */
    settling: false,
  });
  let press: Press | null = null;
  let centers: number[] = [];
  let startContentY = 0;
  let lastClientY = 0;
  let scrollFrame = 0;
  let suppressClick = false;

  const contentY = (clientY: number) => {
    const element = list.value!;
    return clientY - element.getBoundingClientRect().top + element.scrollTop;
  };

  function rows(): HTMLElement[] {
    return [...(list.value?.querySelectorAll<HTMLElement>('.layer-row') ?? [])];
  }

  function begin() {
    if (!press || !list.value) return;
    clearTimeout(press.timer);
    const elements = rows();
    const top = list.value.getBoundingClientRect().top - list.value.scrollTop;
    centers = elements.map((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top - top + rect.height / 2;
    });
    if (centers.length < 2) {
      end();
      return;
    }
    state.pitch = centers[1]! - centers[0]!;
    state.from = state.to = press.row;
    state.offset = contentY(lastClientY) - startContentY;
    suppressClick = true;
    if (press.pointerType === 'touch') {
      try {
        navigator.vibrate?.(12);
      } catch {
        // Vibration is optional feedback.
      }
    }
    update();
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function update() {
    if (state.from < 0) return;
    state.offset = contentY(lastClientY) - startContentY;
    const center = centers[state.from]! + state.offset;
    let to = 0;
    for (let index = 0; index < centers.length; index++)
      if (index !== state.from && centers[index]! < center) to++;
    state.to = to;
  }

  function autoScroll() {
    const element = list.value;
    if (state.from < 0 || !element) return;
    const rect = element.getBoundingClientRect();
    const speed =
      lastClientY < rect.top + EDGE
        ? -Math.ceil((rect.top + EDGE - lastClientY) / 4)
        : lastClientY > rect.bottom - EDGE
          ? Math.ceil((lastClientY - rect.bottom + EDGE) / 4)
          : 0;
    if (speed) {
      element.scrollTop += speed;
      update();
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  }

  function pointerDown(event: PointerEvent, row: number) {
    if (press || state.from >= 0 || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest('.layer-visibility')) return;
    suppressClick = false;
    lastClientY = event.clientY;
    startContentY = contentY(event.clientY);
    press = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      row,
      x: event.clientX,
      y: event.clientY,
      handle: !!target.closest('.layer-thumb'),
      timer: 0,
    };
    if (event.pointerType === 'touch' && !press.handle)
      press.timer = window.setTimeout(begin, HOLD_MS);
    window.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', keyDown, true);
  }

  function pointerMove(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointerId) return;
    lastClientY = event.clientY;
    if (state.from >= 0) {
      update();
      return;
    }
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    if (press.pointerType === 'touch' && !press.handle) {
      // A finger that moves before the hold ends is scrolling the list.
      if (moved > HOLD_SLOP) end();
    } else if (moved > DRAG_SLOP) begin();
  }

  function touchMove(event: TouchEvent) {
    if (!press || !event.cancelable) return;
    if (state.from >= 0 || press.handle || press.pointerType === 'pen') event.preventDefault();
  }

  function pointerUp(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointerId) return;
    lastClientY = event.clientY;
    if (state.from >= 0) {
      update();
      const { from, to } = state;
      end();
      if (from !== to) drop(from, to);
    } else end();
  }

  function cancel(event?: Event) {
    if (event instanceof PointerEvent && press && event.pointerId !== press.pointerId) return;
    end();
  }

  function keyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || state.from < 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    end();
  }

  function end() {
    if (press) clearTimeout(press.timer);
    press = null;
    cancelAnimationFrame(scrollFrame);
    window.removeEventListener('pointermove', pointerMove);
    window.removeEventListener('pointerup', pointerUp);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', keyDown, true);
    if (state.from >= 0) {
      state.settling = true;
      requestAnimationFrame(() => requestAnimationFrame(() => (state.settling = false)));
    }
    state.from = state.to = -1;
    state.offset = 0;
  }

  /** Swallows the click that ends a drag, so it does not also select a layer. */
  function click(event: MouseEvent) {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function rowStyle(row: number): Record<string, string> | undefined {
    if (state.from < 0) return undefined;
    if (row === state.from) return { transform: `translateY(${state.offset}px)` };
    if (state.from < state.to && row > state.from && row <= state.to)
      return { transform: `translateY(${-state.pitch}px)` };
    if (state.from > state.to && row >= state.to && row < state.from)
      return { transform: `translateY(${state.pitch}px)` };
    return undefined;
  }

  // Non-passive and attached for the list's whole life: Chrome decides at touch start whether
  // a blocking listener exists, so adding it on pointerdown could not stop the list scrolling.
  watch(
    list,
    (element, previous) => {
      previous?.removeEventListener('touchmove', touchMove);
      element?.addEventListener('touchmove', touchMove, { passive: false });
      if (!element) end();
    },
    { immediate: true },
  );
  onUnmounted(() => {
    list.value?.removeEventListener('touchmove', touchMove);
    end();
  });
  return { state, pointerDown, click, rowStyle, cancel: end };
}
