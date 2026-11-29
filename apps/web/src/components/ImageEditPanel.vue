<script setup lang="ts">
import { computed, ref } from 'vue';
import Icon from '../Icon.vue';
import { MAX_LAYERS } from '../document';
import CheckpointPicker from './CheckpointPicker.vue';
import JobProgress from './JobProgress.vue';
import KreaLoraControls from './KreaLoraControls.vue';
import PromptAssist from './PromptAssist.vue';
import PromptFocus from './PromptFocus.vue';
import SeedField from './SeedField.vue';
import { IMAGE_EDIT_MODELS, type ImageEdit } from '../useImageEdit';

const props = defineProps<{
  edit: ImageEdit;
  /** 'none', 'empty' or the selected area's feather in pixels. */
  selection: 'none' | 'empty' | number;
  layerFull: boolean;
  /** Another canvas job (Generate image) is running. */
  busy: boolean;
  passcode: string;
  canvas: () => string | undefined;
}>();
const emit = defineEmits<{ generate: [] }>();
const {
  model,
  prompt,
  randomizeSeed,
  seed,
  checkpoint,
  loras,
  secondImage,
  secondImageError,
  checkpoints,
  checkpointsLoaded,
  checkpointsLoading,
  checkpointsError,
  generating,
  step,
  error,
  cancelled,
  lorasValid,
} = props.edit;
const label = computed(() => IMAGE_EDIT_MODELS.find(({ id }) => id === model.value)!.label);
const qwen = computed(() => model.value === 'qwen21-edit');
const canGenerate = computed(
  () =>
    !generating.value &&
    !props.busy &&
    !!prompt.value.trim() &&
    !props.layerFull &&
    props.selection !== 'empty' &&
    lorasValid.value,
);
const hint = computed(() =>
  props.selection === 'empty'
    ? 'Selection is empty. Add an area or deselect before editing.'
    : props.selection === 'none'
      ? 'Edits the whole visible canvas. Select an area to edit only that part.'
      : props.selection
        ? `Edits the selected areas and blends ${props.selection} px past their edge. Everything else stays untouched.`
        : 'Edits only the selected areas. Everything else stays untouched.',
);
const referenceHint = computed(() =>
  qwen.value
    ? 'The canvas is <image1> and this image is <image2>; name them in the instruction.'
    : 'Say in the instruction what to take from this image.',
);
const fileInput = ref<HTMLInputElement | null>(null);

function submit(event?: KeyboardEvent) {
  if (event && (event.shiftKey || event.isComposing)) return;
  event?.preventDefault();
  if (canGenerate.value) emit('generate');
}
function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void props.edit.chooseSecondImage(file);
}
</script>

<template>
  <form class="panel-body panel-stack edit-panel" @submit.prevent="submit()">
    <div class="segmented" role="group" aria-label="Edit model">
      <button
        v-for="item in IMAGE_EDIT_MODELS"
        :key="item.id"
        type="button"
        :aria-pressed="model === item.id"
        :disabled="generating"
        @click="model = item.id"
      >
        {{ item.label }}
      </button>
    </div>
    <p class="panel-hint" :class="{ 'panel-error': selection === 'empty' }">{{ hint }}</p>
    <CheckpointPicker
      id="edit-checkpoint"
      :key="model"
      v-model="checkpoint[model]"
      :names="checkpoints[model]"
      :loaded="checkpointsLoaded[model]"
      :loading="checkpointsLoading"
      :error="checkpointsError"
      :disabled="generating"
      @refresh="edit.loadCheckpoints()"
    />
    <PromptFocus>
      <div class="composer">
        <textarea
          id="edit-prompt"
          v-model="prompt"
          rows="4"
          maxlength="4000"
          aria-label="Edit instruction"
          placeholder="Describe the change, e.g. “turn the cup into a glass of orange juice”…"
          :disabled="generating"
          @keydown.enter="submit"
        ></textarea>
        <div class="composer-footer">
          <small>{{
            layerFull ? `Layer limit reached (${MAX_LAYERS})` : 'Adds a new layer'
          }}</small>
          <button class="primary" type="submit" :disabled="!canGenerate">
            <Icon name="imageEdit" />{{ generating ? 'Editing…' : 'Edit' }}
          </button>
        </div>
      </div>
      <PromptAssist
        v-model="prompt"
        :target="qwen ? 'edit-qwen21' : 'edit-klein'"
        :canvas="canvas"
        :disabled="generating"
      />
    </PromptFocus>
    <JobProgress
      v-if="generating || error || cancelled"
      :running="generating"
      :error="error"
      :message="step ? `Editing on the canvas (step ${step})…` : 'Waiting for ComfyUI…'"
      cancellable
      @cancel="edit.cancel()"
    />
    <p v-else-if="busy" class="panel-hint">Wait for the running image generation to finish.</p>
    <div>
      <span class="panel-label">Second image (optional)</span>
      <div class="edit-reference">
        <img v-if="secondImage" :src="secondImage" alt="Second reference image" />
        <button
          type="button"
          class="edit-reference-button"
          :disabled="generating"
          @click="fileInput?.click()"
        >
          {{ secondImage ? 'Replace' : 'Add image' }}
        </button>
        <button
          v-if="secondImage"
          type="button"
          class="edit-reference-button"
          :disabled="generating"
          @click="secondImage = ''"
        >
          Remove
        </button>
        <input
          ref="fileInput"
          class="edit-file"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          tabindex="-1"
          aria-hidden="true"
          @change="chooseFile"
        />
      </div>
      <p v-if="secondImageError" class="panel-error" role="alert">{{ secondImageError }}</p>
      <p v-else class="panel-hint edit-reference-hint">
        {{ referenceHint }}
      </p>
    </div>
    <SeedField
      id="edit-seed"
      v-model:seed="seed"
      v-model:random="randomizeSeed"
      :disabled="generating"
      title="Pick a new seed for every edit"
    />
    <KreaLoraControls
      :key="model"
      v-model="loras[model]"
      :disabled="generating"
      :passcode="passcode"
      :catalog-url="`/api/edit/loras?model=${model}`"
      :family-label="label"
    />
  </form>
</template>

<style scoped>
.edit-reference {
  display: flex;
  align-items: center;
  gap: 8px;
}
.edit-reference img {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 10px;
  background: var(--fill-soft);
}
.edit-reference-button {
  min-height: 44px;
  padding: 0 14px;
  border: 0;
  border-radius: 12px;
  background: var(--fill-soft);
  color: var(--text);
  font: inherit;
}
.edit-reference-button:disabled {
  color: var(--text2);
}
.edit-file {
  display: none;
}
.edit-reference-hint {
  margin-top: 6px;
}
</style>
