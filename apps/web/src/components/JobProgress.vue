<script setup lang="ts">
defineProps<{
  running: boolean;
  error: string;
  /** Caption while the job runs. */
  message: string;
  /** Latest step preview, shown while the job runs. */
  image?: string;
  cancellable?: boolean;
}>();
const emit = defineEmits<{ cancel: [] }>();
</script>

<template>
  <figure class="job-progress" aria-live="polite">
    <img v-if="running && image" :src="image" alt="Generation preview" />
    <figcaption class="job-progress-row">
      <span
        class="job-progress-text"
        :class="{ 'panel-error': !running && error }"
        :role="!running && error ? 'alert' : undefined"
      >
        {{ running ? message : error || 'Cancelled' }}
      </span>
      <button
        v-if="running && cancellable"
        type="button"
        class="job-cancel"
        @click="emit('cancel')"
      >
        Cancel
      </button>
    </figcaption>
  </figure>
</template>

<style scoped>
.job-progress {
  margin: 0;
  display: grid;
  gap: 6px;
  justify-items: center;
}
.job-progress img {
  max-width: 100%;
  max-height: 180px;
  border-radius: 12px;
  background: var(--fill-soft);
}
.job-progress-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.job-progress-text {
  color: var(--text2);
  font-size: 12px;
}
.job-progress-text.panel-error {
  color: var(--danger);
}
.job-cancel {
  min-height: 44px;
  padding: 0 16px;
  border: 0;
  border-radius: 12px;
  background: #f9267233;
  color: #ff6b9a;
  font: inherit;
  font-weight: 600;
}
</style>
