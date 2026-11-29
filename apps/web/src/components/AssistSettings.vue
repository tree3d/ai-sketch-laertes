<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import Icon from '../Icon.vue';
import { usePromptAssist } from '../usePromptAssist';

/** The local Ollama container (start/stop), model choice and the extra system prompt. */
const assist = usePromptAssist();
const {
  settings,
  settingsSaving,
  settingsError,
  docker,
  dockerLoaded,
  dockerError,
  models,
  modelsUp,
  modelsLoading,
  modelsError,
  powerBusy,
  powerError,
  selectedInfo,
} = assist;
let stop = () => {};
onMounted(() => (stop = assist.watchDocker()));
onUnmounted(() => stop());

const ready = computed(() => docker.value?.status === 'ready');
const starting = computed(() => docker.value?.status === 'starting');
const statusLabel = computed(() => {
  if (dockerError.value) return dockerError.value;
  if (!dockerLoaded.value || !docker.value) return 'Checking the local LLM…';
  const { status, message } = docker.value;
  if (status === 'starting') return message || 'Starting…';
  if (status === 'error') return message || 'Docker or the Ollama container is unavailable.';
  if (status === 'ready')
    return modelsUp.value
      ? `Running · ${models.value.length} model${models.value.length === 1 ? '' : 's'} installed`
      : 'Running · Ollama is not answering yet';
  return 'Stopped. Start it to enhance or refine prompts.';
});
const statusState = computed(() =>
  ready.value && modelsUp.value ? 'on' : starting.value || powerBusy.value ? 'busy' : 'off',
);
const model = computed(() => settings.model.trim());
/** Running, a model is chosen and it is not on disk: Start downloads it. */
const missing = computed(
  () => !!model.value && ready.value && modelsUp.value && !selectedInfo.value,
);
const thinkingSupported = computed(() => selectedInfo.value?.thinking ?? true);
</script>

<template>
  <section class="assist-settings" aria-label="Prompt assistant settings">
    <div class="assist-power">
      <span class="assist-dot" :class="statusState" aria-hidden="true"></span>
      <span class="assist-power-text" role="status">{{ statusLabel }}</span>
      <button
        v-if="!ready && !starting && docker"
        type="button"
        class="assist-chip"
        :title="model ? `Start Ollama and load ${model}` : 'Start Ollama'"
        :disabled="powerBusy"
        @click="assist.power('start')"
      >
        Start
      </button>
      <button
        v-else-if="ready || starting"
        type="button"
        class="assist-chip"
        title="Stop the Ollama container"
        :disabled="powerBusy"
        @click="assist.power('stop')"
      >
        Stop
      </button>
    </div>
    <p v-if="powerError" class="panel-error" role="alert">{{ powerError }}</p>
    <p v-else-if="docker?.lastError && !starting" class="panel-error" role="alert">
      Last start failed: {{ docker.lastError }}
    </p>
    <div>
      <label class="panel-label" for="assist-model">Model</label>
      <div class="live-checkpoint-row">
        <input
          id="assist-model"
          v-model.trim="settings.model"
          type="text"
          list="assist-models"
          maxlength="300"
          autocapitalize="off"
          autocomplete="off"
          spellcheck="false"
          placeholder="Ollama tag, e.g. qwen3:8b"
          @change="assist.saveSettings(0)"
        />
        <datalist id="assist-models">
          <option v-for="m in models" :key="m.name" :value="m.name">
            {{
              [m.parameterSize, m.vision ? 'vision' : '', m.loaded ? 'loaded' : '']
                .filter(Boolean)
                .join(' · ')
            }}
          </option>
        </datalist>
        <button
          type="button"
          class="icon-button live-refresh"
          :class="{ loading: modelsLoading }"
          :aria-label="modelsLoading ? 'Loading models' : 'Refresh model list'"
          :title="modelsLoading ? 'Loading models' : 'Refresh model list'"
          :disabled="modelsLoading"
          @click="assist.refreshModels()"
        >
          <Icon name="sync" />
        </button>
      </div>
      <p v-if="modelsError" class="assist-note">{{ modelsError }}</p>
      <p v-else-if="missing" class="assist-note">
        {{ model }} is not downloaded yet.
        <button
          type="button"
          class="text-button"
          :disabled="powerBusy"
          @click="assist.power('start')"
        >
          Download
        </button>
      </p>
      <p v-else-if="!model" class="assist-note">
        Pick an installed model or type any Ollama tag; Start downloads it if needed.
      </p>
      <p v-else-if="!modelsUp" class="assist-note">
        Installed models are listed while Ollama runs. Start loads {{ model }}.
      </p>
    </div>
    <label class="list-row assist-think">
      <span class="list-text"
        >Thinking
        <small>{{
          thinkingSupported ? 'Better prompts, slower answers.' : 'This model has no thinking mode.'
        }}</small></span
      >
      <input
        v-model="settings.think"
        class="switch"
        type="checkbox"
        role="switch"
        :disabled="!thinkingSupported"
        @change="assist.saveSettings(0)"
      />
    </label>
    <div>
      <div class="panel-label panel-label-row">
        <label for="assist-extra">Extra system prompt</label>
        <output>{{ settingsSaving ? 'Saving…' : '' }}</output>
      </div>
      <textarea
        id="assist-extra"
        v-model="settings.extraSystemPrompt"
        class="assist-extra"
        rows="4"
        maxlength="8000"
        placeholder="e.g. Always keep a watercolor style. Prefer warm evening light."
        @input="assist.saveSettings()"
      ></textarea>
      <p class="assist-note">
        Added to the built-in instructions for Enhance and Refine, in every prompt box.
      </p>
      <p v-if="settingsError" class="panel-error" role="alert">{{ settingsError }}</p>
    </div>
  </section>
</template>

<style scoped>
.assist-settings {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.assist-power {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 4px 0 12px;
  border-radius: 14px;
  background: var(--fill-soft);
}
.assist-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text2);
}
.assist-dot.on {
  background: var(--accent);
}
.assist-dot.busy {
  background: #e6db74;
}
.assist-power-text {
  flex: 1;
  min-width: 0;
  color: var(--text2);
  font-size: 12.5px;
  line-height: 1.35;
  padding: 6px 0;
}
.assist-chip {
  flex: none;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
}
.assist-think {
  border-radius: 14px;
  background: var(--fill-soft);
}
.assist-extra {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 0;
  border-radius: 12px;
  background: var(--fill-soft);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  resize: vertical;
}
.assist-note {
  margin: 6px 2px 0;
  color: var(--text2);
  font-size: 12px;
  line-height: 1.4;
}
@media (hover: hover) {
  .assist-chip:hover:not(:disabled) {
    background: #a6e22e33;
  }
}
</style>
