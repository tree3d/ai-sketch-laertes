<script setup lang="ts">
import Icon from '../Icon.vue';
import { MAX_BOXES, type BoxMode } from '../boundingBoxes';
defineProps<{ mode: BoxMode; color: string; selected: boolean; count: number; visible: boolean }>();
defineEmits<{
  mode: [mode: BoxMode];
  color: [color: string];
  delete: [];
  clear: [];
  duplicate: [];
  next: [];
  visibility: [];
}>();
const modes = [
  { value: 'draw', icon: 'quickshape', label: 'Draw bounding boxes' },
  { value: 'select', icon: 'selection', label: 'Select bounding box' },
  { value: 'edit', icon: 'transform', label: 'Edit bounding box: move, resize and label' },
] as const;
</script>

<template>
  <div class="box-controls" role="toolbar" aria-label="Bounding box tools">
    <button
      v-for="option in modes"
      :key="option.value"
      :title="option.label"
      :aria-label="option.label"
      :aria-pressed="mode === option.value"
      @click="$emit('mode', option.value)"
    >
      <Icon :name="option.icon" />
    </button>
    <span class="separator"></span>
    <label class="box-color" title="Bounding box color">
      <Icon name="color" :paint-color="color" />
      <input
        type="color"
        aria-label="Bounding box color"
        :value="color"
        @change="$emit('color', ($event.target as HTMLInputElement).value)"
      />
    </label>
    <button
      title="Select next bounding box"
      aria-label="Select next bounding box"
      :disabled="!count || !visible"
      @click="$emit('next')"
    >
      <Icon name="redo" />
    </button>
    <button
      title="Duplicate bounding box"
      aria-label="Duplicate bounding box"
      :disabled="!selected || count >= MAX_BOXES"
      @click="$emit('duplicate')"
    >
      <Icon name="duplicate" />
    </button>
    <button
      title="Delete bounding box"
      aria-label="Delete bounding box"
      :disabled="!selected"
      @click="$emit('delete')"
    >
      <Icon name="delete" />
    </button>
    <button
      title="Clear all bounding boxes"
      aria-label="Clear all bounding boxes"
      :disabled="!count"
      @click="$emit('clear')"
    >
      <Icon name="selectionClear" />
    </button>
    <span class="separator"></span>
    <button
      :title="visible ? 'Hide bounding boxes' : 'Show bounding boxes'"
      :aria-label="visible ? 'Hide bounding boxes' : 'Show bounding boxes'"
      :aria-pressed="visible"
      @click="$emit('visibility')"
    >
      <Icon :name="visible ? 'visible' : 'hidden'" />
    </button>
  </div>
</template>

<style scoped>
.box-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: max-content;
  min-width: 100%;
  padding: 4px 6px;
}
button,
.box-color {
  position: relative;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 8px;
  color: #f8f8f2;
  touch-action: manipulation;
}
button[aria-pressed='true'] {
  background: var(--accent-soft, #a6e22e29);
  color: var(--accent);
}
button:hover:not(:disabled) {
  background: var(--surface3);
}
button:focus-visible,
.box-color:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.box-color input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.separator {
  height: 28px;
  width: 1px;
  background: var(--border);
  margin: 0 3px;
  flex: none;
}
:deep(.icon) {
  width: 30px;
  height: 30px;
}
</style>
