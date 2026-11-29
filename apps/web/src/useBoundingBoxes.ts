import { computed, ref, shallowRef, watch } from 'vue';
import {
  BOX_COLORS,
  BOX_HANDLES,
  MAX_BOXES,
  cloneBoxes,
  handlePoint,
  resizeBox,
  type BoundingBox,
  type BoxMode,
  type BoxHandle,
} from './boundingBoxes';
import type { SketchDocument } from './document';

export function useBoundingBoxes(view: {
  document: () => SketchDocument | null;
  point: (x: number, y: number) => { x: number; y: number };
  zoom: () => number;
  commit: (before: BoundingBox[], after: BoundingBox[]) => void;
}) {
  const mode = ref<BoxMode>('draw');
  const selectedId = ref<string | null>(null);
  const color = ref(BOX_COLORS[0]!);
  const selected = computed(() =>
    view.document()?.boundingBoxes.find((b) => b.id === selectedId.value),
  );
  const draft = shallowRef<{
    pointerId: number;
    action: 'draw' | 'move' | BoxHandle;
    origin: { x: number; y: number };
    original: BoundingBox;
    box: BoundingBox;
  } | null>(null);
  const boxes = computed(() => {
    const rows = view.document()?.boundingBoxes ?? [];
    const current = draft.value;
    if (!current) return rows;
    return current.action === 'draw'
      ? [...rows, current.box]
      : rows.map((box) => (box.id === current.box.id ? current.box : box));
  });
  function cancel(pointerId?: number) {
    if (pointerId === undefined || draft.value?.pointerId === pointerId) draft.value = null;
  }
  watch(mode, (next) => {
    cancel();
    if (next !== 'draw' && selected.value) color.value = selected.value.color;
  });
  function commit(after: BoundingBox[]) {
    const doc = view.document();
    if (!doc) return;
    cancel();
    const before = cloneBoxes(doc.boundingBoxes);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    doc.boundingBoxes = cloneBoxes(after);
    view.commit(before, cloneBoxes(after));
  }
  function select(id: string | null) {
    selectedId.value = id;
    if (selected.value) color.value = selected.value.color;
  }
  function start(event: PointerEvent) {
    const doc = view.document();
    if (
      !doc ||
      draft.value ||
      !doc.boundingBoxesVisible ||
      (event.pointerType === 'mouse' && event.button !== 0)
    )
      return;
    const p = view.point(event.clientX, event.clientY);
    const tolerance = 14 / view.zoom();
    let handle: BoxHandle | undefined;
    if (mode.value === 'edit' && selected.value) {
      handle = BOX_HANDLES.find((h) => {
        const hp = handlePoint(selected.value!, h);
        return Math.hypot(p.x - hp.x, p.y - hp.y) <= tolerance;
      });
    }
    let original = handle ? selected.value : undefined;
    if (!original && mode.value !== 'draw') {
      original = [...doc.boundingBoxes]
        .reverse()
        .find(
          (box) =>
            p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height,
        );
      select(original?.id ?? null);
      if (!original || mode.value === 'select') return;
    }
    if (mode.value === 'draw') {
      if (
        doc.boundingBoxes.length >= MAX_BOXES ||
        p.x < 0 ||
        p.y < 0 ||
        p.x > doc.width ||
        p.y > doc.height
      )
        return;
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      original = {
        id: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''),
        label: `Box ${doc.boundingBoxes.length + 1}`,
        color: color.value,
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
      };
    }
    if (!original) return;
    draft.value = {
      pointerId: event.pointerId,
      action: mode.value === 'draw' ? 'draw' : (handle ?? 'move'),
      origin: p,
      original: { ...original },
      box: { ...original },
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent) {
    const current = draft.value,
      doc = view.document();
    if (!current || !doc || event.pointerId !== current.pointerId) return;
    const position = view.point(event.clientX, event.clientY);
    const p = {
      x: Math.max(0, Math.min(doc.width, position.x)),
      y: Math.max(0, Math.min(doc.height, position.y)),
    };
    let box: BoundingBox;
    if (current.action === 'draw') {
      box = {
        ...current.original,
        x: Math.min(current.origin.x, p.x),
        y: Math.min(current.origin.y, p.y),
        width: Math.abs(p.x - current.origin.x),
        height: Math.abs(p.y - current.origin.y),
      };
    } else if (current.action === 'move') {
      box = {
        ...current.original,
        x: Math.max(
          0,
          Math.min(
            doc.width - current.original.width,
            current.original.x + position.x - current.origin.x,
          ),
        ),
        y: Math.max(
          0,
          Math.min(
            doc.height - current.original.height,
            current.original.y + position.y - current.origin.y,
          ),
        ),
      };
    } else box = resizeBox(current.original, current.action, p, doc);
    draft.value = { ...current, box };
  }
  function finish(event: PointerEvent): boolean {
    const current = draft.value;
    if (!current || current.pointerId !== event.pointerId) return false;
    move(event);
    const box = draft.value!.box;
    cancel();
    const doc = view.document();
    if (!doc) return true;
    if (current.action === 'draw') {
      if (box.width * view.zoom() < 4 || box.height * view.zoom() < 4) return true;
      commit([...doc.boundingBoxes, box]);
      select(box.id);
      color.value = BOX_COLORS[(BOX_COLORS.indexOf(box.color) + 1) % BOX_COLORS.length]!;
    } else commit(doc.boundingBoxes.map((row) => (row.id === box.id ? box : row)));
    return true;
  }
  function update(id: string, changes: Partial<Pick<BoundingBox, 'label' | 'color'>>) {
    const doc = view.document();
    if (!doc) return;
    commit(
      doc.boundingBoxes.map((box) =>
        box.id === id
          ? { ...box, ...changes, label: (changes.label ?? box.label).slice(0, 80) }
          : box,
      ),
    );
  }
  function setColor(value: string) {
    color.value = value;
    if (mode.value !== 'draw' && selected.value) update(selected.value.id, { color: value });
  }
  function remove() {
    const doc = view.document();
    if (!doc || !selected.value) return;
    commit(doc.boundingBoxes.filter((box) => box.id !== selectedId.value));
    select(null);
  }
  function clear() {
    commit([]);
    select(null);
  }
  function duplicate() {
    const doc = view.document(),
      original = selected.value;
    if (!doc || !original || doc.boundingBoxes.length >= MAX_BOXES) return;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const box = {
      ...original,
      id: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''),
      label: `${original.label} copy`.slice(0, 80),
      x: Math.min(doc.width - original.width, original.x + 16 / view.zoom()),
      y: Math.min(doc.height - original.height, original.y + 16 / view.zoom()),
    };
    commit([...doc.boundingBoxes, box]);
    select(box.id);
  }
  function next() {
    const rows = view.document()?.boundingBoxes ?? [];
    const index = rows.findIndex((b) => b.id === selectedId.value);
    select(rows[(index + 1) % rows.length]?.id ?? null);
  }
  function reset() {
    cancel();
    select(null);
  }
  return {
    mode,
    selectedId,
    selected,
    color,
    draft,
    boxes,
    start,
    move,
    finish,
    cancel,
    select,
    update,
    setColor,
    remove,
    clear,
    duplicate,
    next,
    reset,
  };
}
