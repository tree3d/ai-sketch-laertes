<script setup lang="ts">
import type { BoundingBox } from '../boundingBoxes';
import { MAX_FLUX_BOXES } from '../generationBoxes';
import Icon from '../Icon.vue';
defineProps<{ boxes: BoundingBox[]; disabled: boolean }>();
defineEmits<{ label: [id: string, label: string]; edit: [] }>();
</script>

<template>
  <section class="flux-boxes" aria-label="Flux bounding boxes">
    <div class="flux-box-heading">
      <span
        >Bounding boxes <small>{{ boxes.length }}/{{ MAX_FLUX_BOXES }}</small></span
      >
      <button
        type="button"
        class="icon-button"
        title="Draw or edit bounding boxes"
        aria-label="Draw or edit bounding boxes"
        :disabled="disabled"
        @click="$emit('edit')"
      >
        <Icon name="transform" />
      </button>
    </div>
    <div v-if="boxes.length" class="flux-box-list">
      <label v-for="(box, index) in boxes" :key="box.id" class="flux-box-row">
        <span class="flux-box-tag" :style="{ '--box': box.color }">box_{{ index + 1 }}</span>
        <input
          :aria-label="`Description for box_${index + 1}`"
          type="text"
          :value="box.label"
          maxlength="80"
          :disabled="disabled"
          placeholder="Describe this element…"
          @change="$emit('label', box.id, ($event.target as HTMLInputElement).value)"
        />
      </label>
    </div>
    <p v-if="boxes.length" class="flux-box-hint">
      Each label describes what to create in that area. Refer to them as &lt;box_1&gt;,
      &lt;box_2&gt; in your prompt. Colors are guides only.
    </p>
    <p v-else class="flux-box-hint">
      Draw boxes to place elements, or generate from the full canvas.
    </p>
    <p v-if="boxes.length > MAX_FLUX_BOXES" class="flux-box-error" role="alert">
      Remove extra boxes: Flux 3 accepts at most 64. All guides are counted, including hidden ones.
    </p>
    <p v-else-if="boxes.some((box) => !box.label.trim())" class="flux-box-error" role="alert">
      Give every box an element description.
    </p>
  </section>
</template>

<style scoped>
.flux-boxes {
  display: grid;
  gap: 8px;
}
.flux-box-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: -4px;
}
.flux-box-heading span {
  margin-left: 2px;
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
}
.flux-box-heading small {
  margin-left: 4px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.flux-box-list {
  display: grid;
  max-height: 232px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 14px;
  background: var(--fill-soft);
}
.flux-box-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px 2px 12px;
}
.flux-box-row + .flux-box-row {
  box-shadow: inset 0 1px 0 var(--hairline);
}
.flux-box-tag {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 62px;
  color: var(--text2);
  font:
    12px/1 ui-monospace,
    'SF Mono',
    Consolas,
    monospace;
}
.flux-box-tag::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--box);
}
.flux-boxes .flux-box-row input {
  flex: 1;
  background: transparent;
}
.flux-box-hint,
.flux-box-error {
  margin: 0;
  padding: 0 2px;
  color: var(--text2);
  font-size: 12px;
  line-height: 1.45;
}
.flux-box-error {
  color: var(--danger);
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
@media (hover: hover) {
  .flux-box-heading button:hover:not(:disabled) {
    background: var(--fill-hover);
    color: var(--text);
  }
}
</style>
