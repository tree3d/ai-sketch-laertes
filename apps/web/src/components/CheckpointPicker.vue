<script setup lang="ts">
import { computed, onMounted } from 'vue';
import Icon from '../Icon.vue';

const props = defineProps<{
  id: string;
  /** Installed checkpoints for the selected model. */
  names: string[];
  loaded: boolean;
  loading: boolean;
  error: string;
  disabled?: boolean;
}>();
/** The chosen checkpoint; '' uses the gateway default. */
const checkpoint = defineModel<string>({ required: true });
const emit = defineEmits<{ refresh: []; change: [] }>();

/** A saved choice the gateway does not list stays selected and is flagged, never replaced. */
const unlisted = computed(() => !!checkpoint.value && !props.names.includes(checkpoint.value));
const missing = computed(() => unlisted.value && props.loaded);
const label = (name: string) => name.replace(/\.(safetensors|gguf)$/i, '');
// Mounted with its panel (and per model, by key): fetch a list not loaded yet.
onMounted(() => {
  if (!props.loaded) emit('refresh');
});
</script>

<template>
  <div>
    <label class="panel-label" :for="id">Checkpoint</label>
    <div class="live-checkpoint-row">
      <select :id="id" v-model="checkpoint" :disabled="disabled" @change="emit('change')">
        <option value="">Gateway default</option>
        <option v-if="unlisted" :value="checkpoint">
          {{ label(checkpoint) }}{{ missing ? ' (not installed)' : '' }}
        </option>
        <option v-for="name in names" :key="name" :value="name">{{ label(name) }}</option>
      </select>
      <button
        type="button"
        class="icon-button live-refresh"
        :class="{ loading }"
        :title="loading ? 'Loading checkpoints' : 'Refresh checkpoint list'"
        :aria-label="loading ? 'Loading checkpoints' : 'Refresh checkpoint list'"
        :disabled="loading"
        @click="emit('refresh')"
      >
        <Icon name="sync" />
      </button>
    </div>
    <p v-if="error" class="panel-error live-checkpoint-note" role="alert">{{ error }}</p>
    <p v-else-if="missing" class="panel-error live-checkpoint-note" role="alert">
      This checkpoint is no longer installed. Choose another one.
    </p>
  </div>
</template>
