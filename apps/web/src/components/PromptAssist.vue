<script setup lang="ts">
import { computed, nextTick, onMounted, ref, toRefs } from 'vue';
import Icon from '../Icon.vue';
import AssistSettings from './AssistSettings.vue';
import { assistPanel, usePromptAssist, type AssistTarget } from '../usePromptAssist';

/**
 * Enhance / Refine for one prompt box, on the gateway's local Ollama. The job and
 * its state belong to the shared assist store, so closing the panel loses nothing.
 */
const props = defineProps<{
  target: AssistTarget;
  /** Live render checkpoint (tags vs prose). */
  checkpoint?: string;
  /** The canvas as an image, sent only to vision models. */
  canvas?: () => string | undefined;
  disabled?: boolean;
}>();
const prompt = defineModel<string>({ required: true });
const assist = usePromptAssist();
const { running, selectedInfo } = assist;
onMounted(assist.ensureModels);
const panel = assistPanel(props.target);
const { busy, error, errorCode, refineOpen, instructions, undo } = toRefs(assist.panels[panel]);
const settingsOpen = ref(false);
const root = ref<HTMLElement | null>(null);
const blocked = computed(() => props.disabled || running.value || !prompt.value.trim());

function run(kind: 'enhance' | 'refine') {
  if (blocked.value) return;
  const image = selectedInfo.value?.vision ? props.canvas?.() : undefined;
  void assist.run(panel, kind, {
    prompt: prompt.value,
    target: props.target,
    ...(props.checkpoint ? { checkpoint: props.checkpoint } : {}),
    ...(image ? { image } : {}),
    ...(kind === 'refine' && instructions.value.trim()
      ? { instructions: instructions.value.trim() }
      : {}),
  });
}
async function toggleRefine() {
  refineOpen.value = !refineOpen.value;
  if (refineOpen.value) {
    await nextTick();
    root.value?.querySelector<HTMLInputElement>('.assist-instructions')?.focus();
  }
}
function restore() {
  if (!undo.value) return;
  const { before } = undo.value;
  undo.value = null;
  prompt.value = before;
}
</script>

<template>
  <div ref="root" class="prompt-assist">
    <div class="assist-row">
      <button
        type="button"
        class="assist-button"
        title="Enhance the prompt with the local LLM"
        :disabled="blocked"
        @click="run('enhance')"
      >
        <Icon name="promptEnhance" />{{ busy === 'enhance' ? 'Enhancing…' : 'Enhance' }}
      </button>
      <button
        type="button"
        class="assist-button"
        title="Refine the prompt with your own instructions"
        :aria-expanded="refineOpen"
        :disabled="disabled || running || !prompt.trim()"
        @click="toggleRefine"
      >
        <Icon name="promptRefine" />{{ busy === 'refine' ? 'Refining…' : 'Refine' }}
      </button>
      <button v-if="undo && !busy" type="button" class="assist-button assist-undo" @click="restore">
        <Icon name="undo" />Undo
      </button>
      <button
        type="button"
        class="icon-button assist-gear"
        title="Prompt assistant settings"
        aria-label="Prompt assistant settings"
        :aria-expanded="settingsOpen"
        :class="{ open: settingsOpen }"
        @click="settingsOpen = !settingsOpen"
      >
        <Icon name="adjustments" />
      </button>
    </div>
    <form v-if="refineOpen" class="assist-refine" @submit.prevent="run('refine')">
      <input
        v-model="instructions"
        class="assist-instructions"
        type="text"
        maxlength="4000"
        aria-label="What should change?"
        placeholder="What should change? (optional)"
        :disabled="!!busy"
      />
      <button class="primary" type="submit" :disabled="blocked">
        {{ busy === 'refine' ? 'Refining…' : 'Refine' }}
      </button>
    </form>
    <p v-if="busy" class="assist-status" role="status">
      Working on the local LLM… the first answer after loading a model can take a minute.
    </p>
    <p v-else-if="error" class="assist-status assist-error" role="alert">
      {{ error }}
      <button
        v-if="errorCode === 'NO_MODEL'"
        type="button"
        class="text-button"
        @click="settingsOpen = true"
      >
        Choose a model
      </button>
      <button
        v-else-if="errorCode === 'OLLAMA_UNAVAILABLE' || errorCode === 'MODEL_NOT_INSTALLED'"
        type="button"
        class="text-button"
        :disabled="assist.powerBusy.value"
        @click="
          assist.power('start');
          settingsOpen = true;
        "
      >
        {{ errorCode === 'MODEL_NOT_INSTALLED' ? 'Download it' : 'Start it' }}
      </button>
    </p>
    <AssistSettings v-if="settingsOpen" class="assist-popover" />
  </div>
</template>

<style scoped>
.prompt-assist {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.assist-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.assist-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: var(--fill-soft);
  color: var(--text);
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
}
.assist-button .icon {
  width: 18px;
  height: 18px;
}
.assist-button:disabled {
  opacity: 0.45;
}
.assist-undo {
  color: var(--text2);
}
.assist-gear {
  margin-left: auto;
}
.assist-gear.open {
  background: var(--accent-soft);
  color: var(--accent);
}
.assist-refine {
  display: flex;
  gap: 6px;
}
.assist-refine input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
}
.assist-refine button {
  min-height: 44px;
}
.assist-status {
  margin: 0;
  color: var(--text2);
  font-size: 12px;
  line-height: 1.45;
}
.assist-error {
  color: var(--danger);
}
.assist-error .text-button {
  margin-left: 6px;
}
.assist-popover {
  padding: 12px;
  border-radius: 16px;
  background: #0000001f;
}
@media (hover: hover) {
  .assist-button:hover:not(:disabled) {
    background: var(--fill-hover);
  }
}
</style>
