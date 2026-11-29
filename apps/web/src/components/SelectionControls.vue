<script setup lang="ts">
import { MAX_SELECTION_FEATHER, type SelectionOperation, type SelectionShape } from '../selection';
import Icon from '../Icon.vue';
const shapes = [
  { value: 'lasso', icon: 'selectionLasso', label: 'Lasso selection' },
  { value: 'rectangle', icon: 'selectionRectangle', label: 'Rectangle selection' },
  { value: 'ellipse', icon: 'selectionEllipse', label: 'Ellipse selection' },
] as const;
const operations = [
  { value: 'replace', icon: 'selectionReplace', label: 'Replace selection' },
  { value: 'add', icon: 'selectionAdd', label: 'Add to selection' },
  { value: 'subtract', icon: 'selectionSubtract', label: 'Subtract from selection' },
] as const;
defineProps<{
  shape: SelectionShape;
  operation: SelectionOperation;
  selected: boolean;
  feather: number;
}>();
defineEmits<{
  shape: [shape: SelectionShape];
  operation: [operation: SelectionOperation];
  feather: [feather: number];
  invert: [];
  clear: [];
}>();
</script>

<template>
  <div class="selection-controls" role="toolbar" aria-label="Selection tools">
    <div class="selection-options" role="group" aria-label="Selection shape">
      <button
        v-for="option in shapes"
        :key="option.value"
        type="button"
        :title="option.label"
        :aria-label="option.label"
        :aria-pressed="shape === option.value"
        @click="$emit('shape', option.value)"
      >
        <Icon :name="option.icon" />
      </button>
    </div>
    <div class="selection-options" role="group" aria-label="Selection operation">
      <button
        v-for="option in operations"
        :key="option.value"
        type="button"
        :title="option.label"
        :aria-label="option.label"
        :aria-pressed="operation === option.value"
        @click="$emit('operation', option.value)"
      >
        <Icon :name="option.icon" />
      </button>
    </div>
    <div class="selection-options selection-actions">
      <button
        type="button"
        title="Invert selection"
        aria-label="Invert selection"
        :disabled="!selected"
        @click="$emit('invert')"
      >
        <Icon name="selectionInvert" />
      </button>
      <button
        type="button"
        title="Deselect"
        aria-label="Deselect"
        :disabled="!selected"
        @click="$emit('clear')"
      >
        <Icon name="selectionClear" />
      </button>
    </div>
    <label
      class="selection-options selection-feather"
      title="Feather: soften the AI edit outward past the selection edge"
    >
      <span>Feather</span>
      <input
        type="range"
        min="0"
        :max="MAX_SELECTION_FEATHER"
        step="1"
        :value="feather"
        :style="{ '--fill': `${(feather / MAX_SELECTION_FEATHER) * 100}%` }"
        aria-label="Selection feather"
        :aria-valuetext="`${feather} pixels`"
        @input="$emit('feather', Number(($event.target as HTMLInputElement).value))"
      />
      <output>{{ feather }} px</output>
    </label>
  </div>
</template>

<style scoped>
.selection-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: max-content;
  min-width: 100%;
  padding: 4px 6px;
}
.selection-options {
  display: flex;
  flex: none;
}
.selection-options + .selection-options {
  border-left: 1px solid var(--border);
  padding-left: 4px;
}
button {
  width: 44px;
  height: 44px;
  flex: none;
  padding: 0;
  background: transparent;
  color: #f8f8f2;
  border: 0;
  border-radius: 8px;
  touch-action: manipulation;
}
button[aria-pressed='true'] {
  background: var(--accent-soft, #a6e22e29);
  color: var(--accent);
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
button:hover:not(:disabled):not([aria-pressed='true']) {
  background: var(--surface3);
}
.selection-feather {
  align-items: center;
  gap: 8px;
  height: 44px;
  padding-right: 6px;
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
}
.selection-feather input {
  width: 112px;
  height: 44px;
}
.selection-feather output {
  min-width: 38px;
  color: #f8f8f2;
  font-variant-numeric: tabular-nums;
}
:deep(.icon) {
  width: 30px;
  height: 30px;
}
</style>
