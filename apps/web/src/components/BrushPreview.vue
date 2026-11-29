<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import type { BrushPreset } from '@ai-sketch/shared';
import { renderPresetPreview } from './brushPreview';

const props = defineProps<{ preset: BrushPreset }>();
const canvas = ref<HTMLCanvasElement | null>(null);
onMounted(() => {
  if (canvas.value) renderPresetPreview(canvas.value, props.preset);
});
watch(
  () => props.preset,
  (preset) => {
    if (canvas.value) renderPresetPreview(canvas.value, preset);
  },
);
</script>

<template>
  <canvas
    ref="canvas"
    width="160"
    height="42"
    aria-hidden="true"
    data-testid="brush-stroke-preview"
  />
</template>

<style scoped>
canvas {
  width: 100%;
  height: 42px;
  border-radius: 4px;
}
</style>
