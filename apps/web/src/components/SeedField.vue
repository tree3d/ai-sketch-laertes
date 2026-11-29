<script setup lang="ts">
defineProps<{
  id: string;
  disabled?: boolean;
  /** Tooltip of the Random toggle. */ title: string;
}>();
const seed = defineModel<number>('seed', { required: true });
/** A new seed for every job; the field then shows the last one used. */
const random = defineModel<boolean>('random', { required: true });
</script>

<template>
  <div class="live-seed">
    <label class="panel-label" :for="id">Seed</label>
    <input
      :id="id"
      v-model.number="seed"
      type="number"
      min="0"
      max="4294967295"
      step="1"
      :disabled="random || disabled"
    />
    <button
      type="button"
      class="live-seed-button"
      :class="{ on: random }"
      :aria-pressed="random"
      :title="title"
      @click="random = !random"
    >
      Random
    </button>
  </div>
</template>

<style scoped>
input {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  padding: 0 12px;
  border: 0;
  border-radius: 12px;
  background: var(--fill-soft);
  color: var(--text);
  font: inherit;
  font-variant-numeric: tabular-nums;
}
input:disabled {
  color: var(--text2);
}
.live-seed-button.on {
  background: var(--accent-soft);
  color: var(--accent);
}
</style>
