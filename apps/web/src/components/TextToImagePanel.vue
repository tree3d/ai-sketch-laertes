<script setup lang="ts">
import { computed } from 'vue';
import Icon from '../Icon.vue';
import { MAX_LAYERS } from '../document';
import {
  GPT_IMAGE_EFFORTS,
  GPT_IMAGE_MODELS,
  gptEffortFor,
  gptImageModelLabel,
  type TextToImageAspect,
} from '@ai-sketch/shared/gateway';
import CheckpointPicker from './CheckpointPicker.vue';
import JobProgress from './JobProgress.vue';
import GptEffortSlider from './GptEffortSlider.vue';
import KreaLoraControls from './KreaLoraControls.vue';
import PromptAssist from './PromptAssist.vue';
import PromptFocus from './PromptFocus.vue';
import SeedField from './SeedField.vue';
import {
  MOSS_PRESETS,
  TEXT_TO_IMAGE_MODELS,
  isLocalModel,
  type TextToImage,
} from '../useTextToImage';

const props = defineProps<{
  t2i: TextToImage;
  aspect: TextToImageAspect;
  layerFull: boolean;
  passcode: string;
}>();
const emit = defineEmits<{ generate: [] }>();
const {
  model,
  prompt,
  gptModel,
  gptEffort,
  resolution,
  randomizeSeed,
  seed,
  checkpoint,
  loras,
  moss,
  checkpoints,
  checkpointsLoaded,
  checkpointsLoading,
  checkpointsError,
  generating,
  preview,
  error,
  cancelled,
  lorasValid,
  mossValid,
} = props.t2i;
const effortLabel = computed(() =>
  GPT_IMAGE_EFFORTS.find(
    ({ id }) => id === gptEffortFor(gptModel.value, gptEffort.value),
  )!.label.toLowerCase(),
);
const label = computed(() => TEXT_TO_IMAGE_MODELS.find(({ id }) => id === model.value)!.label);
/** The selected local model, or null for paid GPT Image 2 (no checkpoint, seed or LoRAs). */
const local = computed(() => (isLocalModel(model.value) ? model.value : null));
const canGenerate = computed(
  () =>
    !generating.value &&
    !!prompt.value.trim() &&
    !props.layerFull &&
    lorasValid.value &&
    mossValid.value,
);
const preset = computed(() =>
  (Object.keys(MOSS_PRESETS) as (keyof typeof MOSS_PRESETS)[]).find((key) =>
    Object.entries(MOSS_PRESETS[key]).every(
      ([field, value]) => moss[field as keyof typeof moss] === value,
    ),
  ),
);
function submit(event?: KeyboardEvent) {
  if (event && (event.shiftKey || event.isComposing)) return;
  event?.preventDefault();
  if (canGenerate.value) emit('generate');
}
</script>

<template>
  <form class="panel-body panel-stack t2i-panel" @submit.prevent="submit()">
    <div class="segmented t2i-models" role="group" aria-label="Text-to-image model">
      <button
        v-for="item in TEXT_TO_IMAGE_MODELS"
        :key="item.id"
        type="button"
        :aria-pressed="model === item.id"
        :disabled="generating"
        :title="item.label"
        @click="model = item.id"
      >
        {{ item.short ?? item.label }}
      </button>
    </div>
    <div v-if="!local">
      <label class="panel-label" for="t2i-gpt-model">Model</label>
      <select id="t2i-gpt-model" v-model="gptModel" :disabled="generating">
        <option v-for="item in GPT_IMAGE_MODELS" :key="item.id" :value="item.id">
          {{ item.label }}
        </option>
      </select>
      <p class="panel-hint t2i-paid">
        <strong>Paid.</strong> OpenAI {{ gptImageModelLabel(gptModel) }} at {{ effortLabel }} effort
        through the gateway; each image is billed and, once started, runs to the end.
      </p>
    </div>
    <CheckpointPicker
      v-else
      id="t2i-checkpoint"
      :key="local"
      v-model="checkpoint[local]"
      :names="checkpoints[local]"
      :loaded="checkpointsLoaded[local]"
      :loading="checkpointsLoading"
      :error="checkpointsError"
      :disabled="generating"
      @refresh="t2i.loadCheckpoints()"
    />
    <PromptFocus>
      <div class="composer">
        <textarea
          id="t2i-prompt"
          v-model="prompt"
          rows="4"
          maxlength="4000"
          aria-label="Text-to-image prompt"
          placeholder="Describe the image to create…"
          :disabled="generating"
          @keydown.enter="submit"
        ></textarea>
        <div class="composer-footer">
          <small>{{
            layerFull ? `Layer limit reached (${MAX_LAYERS})` : 'Adds a new layer'
          }}</small>
          <button class="primary" type="submit" :disabled="!canGenerate">
            <Icon name="textToImage" />{{ generating ? 'Generating…' : 'Generate' }}
          </button>
        </div>
      </div>
      <PromptAssist v-model="prompt" :target="`t2i-${model}`" :disabled="generating" />
    </PromptFocus>
    <!-- A started GPT image is billed anyway, so it offers no Cancel. -->
    <JobProgress
      v-if="generating || error || cancelled"
      :running="generating"
      :error="error"
      :image="preview"
      :message="
        preview ? 'Rendering preview…' : local ? 'Waiting for ComfyUI…' : 'Waiting for OpenAI…'
      "
      :cancellable="!!local"
      @cancel="t2i.cancel()"
    />
    <GptEffortSlider
      v-if="!local"
      id="t2i-gpt-effort"
      v-model="gptEffort"
      :model="gptModel"
      :disabled="generating"
    />
    <div>
      <span class="panel-label">Size</span>
      <div class="segmented" role="group" aria-label="Output size">
        <button
          v-for="size in ['1K', '2K'] as const"
          :key="size"
          type="button"
          :aria-pressed="resolution === size"
          :disabled="generating"
          @click="resolution = size"
        >
          {{ size }}
        </button>
      </div>
      <p class="panel-hint t2i-hint">
        {{ aspect }}, the closest shape to this canvas, scaled to cover it (edges may crop).
      </p>
    </div>
    <SeedField
      v-if="local"
      id="t2i-seed"
      v-model:seed="seed"
      v-model:random="randomizeSeed"
      :disabled="generating"
      title="Pick a new seed for every image"
    />
    <details v-if="model === 'moss'" class="t2i-sampling">
      <summary>
        Sampling · {{ moss.steps }} steps · CFG {{ moss.cfg
        }}{{ preset ? ` · ${preset === 'quality' ? 'Quality' : 'Standard'}` : '' }}
      </summary>
      <div class="t2i-sampling-body">
        <div class="segmented" role="group" aria-label="Sampling preset">
          <button
            v-for="key in ['standard', 'quality'] as const"
            :key="key"
            type="button"
            :aria-pressed="preset === key"
            :disabled="generating"
            @click="Object.assign(moss, MOSS_PRESETS[key])"
          >
            {{ key === 'quality' ? 'Quality' : 'Standard' }}
          </button>
        </div>
        <label class="t2i-field"
          >Steps
          <input
            v-model.number="moss.steps"
            type="number"
            min="8"
            max="100"
            step="1"
            :disabled="generating"
        /></label>
        <label class="t2i-field"
          >CFG
          <input
            v-model.number="moss.cfg"
            type="number"
            min="1"
            max="10"
            step="0.1"
            :disabled="generating"
        /></label>
        <label class="t2i-field"
          >Sampler
          <select v-model="moss.sampler" :disabled="generating">
            <option value="er_sde">ER SDE</option>
            <option value="euler">Euler</option>
          </select></label
        >
        <label class="t2i-field"
          >Layer 22 guidance
          <input
            v-model="moss.slg"
            class="switch"
            type="checkbox"
            role="switch"
            :disabled="generating"
        /></label>
        <p v-if="!mossValid" class="panel-error" role="alert">
          Steps must be a whole number from 8 to 100, CFG from 1 to 10.
        </p>
        <label class="panel-label" for="t2i-negative">Negative prompt</label>
        <textarea
          id="t2i-negative"
          v-model="moss.negativePrompt"
          class="t2i-negative"
          rows="2"
          maxlength="4000"
          placeholder="What to avoid…"
          :disabled="generating"
        ></textarea>
      </div>
    </details>
    <KreaLoraControls
      v-if="local"
      :key="local"
      v-model="loras[local]"
      :disabled="generating"
      :passcode="passcode"
      :catalog-url="`/api/t2i/loras?model=${local}`"
      :family-label="label"
    />
  </form>
</template>

<style scoped>
/* Four models: columns follow their labels so "Qwen 2.1" fits a 320-pixel sheet. */
.t2i-models {
  grid-auto-columns: auto;
}
.t2i-models button {
  padding: 0 4px;
}
.t2i-paid {
  margin: 6px 0 0;
}
.t2i-paid strong {
  color: #fd971f;
}
.t2i-hint {
  margin-top: 6px;
}
.t2i-sampling {
  border-radius: 14px;
  background: var(--fill-soft);
}
.t2i-sampling summary {
  min-height: 44px;
  display: flex;
  align-items: center;
  padding: 0 12px;
  color: var(--text2);
  font-size: 13px;
  cursor: pointer;
}
.t2i-sampling-body {
  display: grid;
  gap: 8px;
  padding: 0 10px 10px;
}
.t2i-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 44px;
  font-size: 13px;
}
.t2i-field input[type='number'],
.t2i-field select {
  width: 104px;
  min-height: 40px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: #0000002e;
  color: var(--text);
  font: inherit;
}
.t2i-negative {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 0;
  border-radius: 10px;
  background: #0000002e;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  resize: vertical;
}
</style>
