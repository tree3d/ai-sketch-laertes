<script setup lang="ts">
import { computed } from 'vue';
import {
  GPT_IMAGE_EFFORTS,
  gptEffortCount,
  gptEffortFor,
  type GptImageEffort,
  type GptImageModel,
} from '@ai-sketch/shared/gateway';

/**
 * GPT Image effort (OpenAI quality) as a stepped slider, shared by Generate image and Text to
 * image. Its stops follow the model: Extra high and Max only for GPT Image 2.5/2.6.
 */
const props = defineProps<{ id: string; model: GptImageModel; disabled?: boolean }>();
const effort = defineModel<GptImageEffort>({ required: true });
const stops = computed(() => gptEffortCount(props.model));
const index = computed(() =>
  GPT_IMAGE_EFFORTS.findIndex(({ id }) => id === gptEffortFor(props.model, effort.value)),
);
const label = computed(() => GPT_IMAGE_EFFORTS[index.value]!.label);
/** A remembered Extra high/Max on a model that stops at High. */
const capped = computed(() => gptEffortFor(props.model, effort.value) !== effort.value);
function slide(event: Event) {
  effort.value = GPT_IMAGE_EFFORTS[Number((event.target as HTMLInputElement).value)]!.id;
}
</script>

<template>
  <div>
    <div class="panel-label panel-label-row">
      <label :for="id">Effort</label>
      <output :for="id">{{ label }}</output>
    </div>
    <input
      :id="id"
      type="range"
      min="0"
      :max="stops - 1"
      step="1"
      :value="index"
      :style="{ '--fill': `${(index / (stops - 1)) * 100}%` }"
      :disabled="disabled"
      :aria-valuetext="label"
      :aria-describedby="`${id}-hint`"
      @input="slide"
    />
    <div :id="`${id}-hint`" class="slider-ends">
      <span>Faster, cheaper</span><span>More detail, costs more</span>
    </div>
    <p v-if="capped" class="panel-hint gpt-capped">
      This model stops at High; Extra high and Max need GPT Image 2.5 or 2.6.
    </p>
  </div>
</template>

<style scoped>
.gpt-capped {
  margin: 6px 0 0;
}
</style>
