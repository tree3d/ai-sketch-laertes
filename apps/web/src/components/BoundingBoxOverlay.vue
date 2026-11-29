<script setup lang="ts">
import { BOX_HANDLES, handlePoint, type BoundingBox, type BoxMode } from '../boundingBoxes';
defineProps<{
  boxes: BoundingBox[];
  selectedId: string | null;
  active: boolean;
  mode: BoxMode;
  zoom: number;
  draftId?: string;
}>();
const emit = defineEmits<{ select: [id: string]; label: [id: string, label: string] }>();
function finishLabel(event: Event, id: string) {
  const input = event.target as HTMLInputElement;
  const value = input.value.trim() || 'Box';
  input.value = value;
  // change fires once per edit, keeping label changes atomic in undo history.
  emit('label', id, value);
}
function selectLabel(event: PointerEvent, id: string, active: boolean) {
  if (!active) return;
  event.stopPropagation();
  emit('select', id);
}
</script>

<template>
  <div class="bounding-box-overlay" aria-label="Bounding box guides">
    <svg class="box-lines" width="100%" height="100%" aria-hidden="true">
      <g v-for="box in boxes" :key="box.id" :data-box-id="box.id" fill="none">
        <rect :x="box.x" :y="box.y" :width="box.width" :height="box.height" class="box-shadow" />
        <rect
          :x="box.x"
          :y="box.y"
          :width="box.width"
          :height="box.height"
          :stroke="box.color"
          class="box-line"
          :class="{ chosen: active && box.id === selectedId, draft: box.id === draftId }"
        />
        <template v-if="active && mode === 'edit' && box.id === selectedId && box.id !== draftId">
          <rect
            v-for="handle in BOX_HANDLES"
            :key="handle"
            :x="handlePoint(box, handle).x - 5 / zoom"
            :y="handlePoint(box, handle).y - 5 / zoom"
            :width="10 / zoom"
            :height="10 / zoom"
            :fill="box.color"
            stroke="#191919"
            class="box-handle"
          />
        </template>
      </g>
    </svg>
    <div
      v-for="box in boxes"
      :key="box.id"
      class="box-label"
      :class="{ interactive: active }"
      :style="{
        left: `${box.x}px`,
        top: `${box.y}px`,
        transform: `scale(${1 / zoom}) translate(14px, 4px)`,
        '--box-color': box.color,
      }"
      @pointerdown="selectLabel($event, box.id, active)"
      @pointermove.stop
      @pointerup.stop
    >
      <input
        v-if="active && mode === 'edit' && box.id === selectedId && box.id !== draftId"
        :key="box.id + box.label"
        :value="box.label"
        maxlength="80"
        :aria-label="`Label for ${box.label}`"
        @change="finishLabel($event, box.id)"
        @keydown.enter="($event.target as HTMLInputElement).blur()"
        @keydown.esc.stop="
          ($event.target as HTMLInputElement).value = box.label;
          ($event.target as HTMLInputElement).blur();
        "
      />
      <button
        v-else-if="active"
        :aria-label="`Select ${box.label}`"
        :title="box.label"
        @click="$emit('select', box.id)"
      >
        {{ box.label }}
      </button>
      <span v-else>{{ box.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.bounding-box-overlay {
  position: absolute;
  left: 50%;
  top: 50%;
  transform-origin: center;
  pointer-events: none;
  z-index: 4;
  overflow: visible;
}
.box-lines {
  position: absolute;
  inset: 0;
  overflow: visible;
}
rect {
  vector-effect: non-scaling-stroke;
}
.box-shadow {
  stroke: #191919aa;
  stroke-width: 4;
}
.box-line {
  stroke-width: 2;
}
.chosen {
  stroke-width: 3;
}
.draft {
  stroke-dasharray: 6 4;
}
.box-label {
  position: absolute;
  transform-origin: top left;
  padding: 0;
}
.interactive {
  pointer-events: auto;
}
.box-label input,
.box-label button,
.box-label span {
  display: block;
  max-width: 160px;
  min-height: 28px;
  padding: 4px 7px;
  border: 1px solid var(--box-color);
  border-radius: 4px;
  background: #191919ed;
  color: var(--box-color);
  font:
    600 12px/18px system-ui,
    sans-serif;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.box-label input {
  width: 140px;
  min-height: 36px;
  user-select: text;
}
.box-label button {
  min-height: 36px;
  cursor: pointer;
}
.box-label :focus-visible {
  outline: 2px solid var(--box-color);
  outline-offset: 2px;
}
</style>
