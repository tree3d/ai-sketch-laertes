<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { SelectionMask } from '../selection';

/** Translucent fill of the selected area, including the live feather band. It
 * draws the same stitch weight that AI results are clipped with. */
const props = defineProps<{ mask: SelectionMask; revision: number; feather: number }>();
const canvas = ref<HTMLCanvasElement | null>(null);
let frame = 0;

function draw() {
  frame = 0;
  const target = canvas.value;
  if (!target) return;
  const { coverage } = props.mask.feathered(props.feather);
  if (target.width !== props.mask.width) target.width = props.mask.width;
  if (target.height !== props.mask.height) target.height = props.mask.height;
  const ctx = target.getContext('2d')!;
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(coverage, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = '#a6e22e';
  ctx.fillRect(0, 0, target.width, target.height);
  ctx.globalCompositeOperation = 'source-over';
}
// Slider input can outpace frames; redraw at most once per frame.
function schedule() {
  if (!frame) frame = requestAnimationFrame(draw);
}
watch(() => [props.mask, props.revision, props.feather], schedule);
onMounted(draw);
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <canvas ref="canvas" class="selection-fill" aria-hidden="true"></canvas>
</template>

<style scoped>
.selection-fill {
  position: absolute;
  left: 50%;
  top: 50%;
  transform-origin: center;
  pointer-events: none;
  z-index: 3;
  opacity: 0.3;
}
</style>
