<script setup lang="ts">
import { onMounted } from 'vue';
import Icon from '../Icon.vue';
import type { useMailbox } from '../useMailbox';
const props = defineProps<{
  mailbox: ReturnType<typeof useMailbox>;
  busy: boolean;
  hasCanvas: boolean;
}>();
onMounted(() => void props.mailbox.refresh());
</script>

<template>
  <div class="mailbox-content">
    <div class="mailbox-identity">
      <span class="mailbox-dot" :class="{ live: mailbox.running.value }"></span>
      <span class="mailbox-name"
        >{{ mailbox.name.value }} · {{ mailbox.running.value ? 'Connected' : 'Connecting' }}</span
      >
      <button
        class="icon-button"
        title="Refresh apps and inbox"
        aria-label="Refresh mailbox"
        :disabled="mailbox.loading.value"
        @click="mailbox.refresh"
      >
        <Icon name="sync" />
      </button>
    </div>
    <form class="mailbox-send" @submit.prevent="mailbox.send">
      <label class="panel-label" for="mailbox-destination">Send canvas to</label>
      <div class="mailbox-send-row">
        <select
          id="mailbox-destination"
          v-model="mailbox.destination.value"
          :disabled="mailbox.sending.value || mailbox.loading.value"
        >
          <option value="" disabled>Choose an app</option>
          <option
            v-for="app in mailbox.compatibleApps.value"
            :key="app.name"
            :value="app.name"
            :disabled="app.status !== 'live'"
          >
            {{ app.name }} · {{ app.status === 'live' ? 'Live' : 'Offline' }}
          </option>
        </select>
        <button
          class="primary"
          type="submit"
          :disabled="!hasCanvas || busy || mailbox.sending.value || !mailbox.destination.value"
        >
          {{ mailbox.sending.value ? 'Sending…' : 'Send' }}
        </button>
      </div>
      <p v-if="!mailbox.compatibleApps.value.length && !mailbox.loading.value" class="panel-hint">
        No image receivers are registered yet.
      </p>
      <p v-else class="panel-hint">Sends the visible canvas as PNG, without selection or guides.</p>
    </form>
    <p v-if="mailbox.error.value" class="panel-error" role="alert">{{ mailbox.error.value }}</p>
    <p v-if="mailbox.receipt.value" class="panel-success" role="status">
      {{ mailbox.receipt.value }}
    </p>
    <section class="mailbox-received" aria-labelledby="mailbox-received-heading">
      <h3 id="mailbox-received-heading" class="panel-label panel-label-row">
        Received <output>{{ mailbox.images.value.length || '' }}</output>
      </h3>
      <p v-if="mailbox.pending.value" class="panel-hint">
        {{ mailbox.pending.value }} waiting. The latest opens when drawing or generation finishes.
      </p>
      <p v-if="!mailbox.images.value.length" class="panel-hint">
        Images sent to {{ mailbox.name.value }} appear here and open as a new canvas.
      </p>
      <div v-else class="list-group mailbox-inbox">
        <button
          v-for="image in mailbox.images.value"
          :key="image.id"
          class="list-row"
          :disabled="busy || mailbox.opening.value || mailbox.sending.value"
          @click="mailbox.openImage(image)"
        >
          <span class="list-text"
            ><span class="mailbox-title">{{ image.title }}</span
            ><small>{{ image.sender }} · {{ image.width }} × {{ image.height }}</small></span
          >
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.mailbox-content {
  display: grid;
  gap: 14px;
}
.mailbox-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: -6px -6px -4px 2px;
  color: var(--text2);
  font-size: 12.5px;
}
.mailbox-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #fd971f;
  box-shadow: 0 0 0 3px #fd971f26;
}
.mailbox-dot.live {
  background: var(--accent);
  box-shadow: 0 0 0 3px #a6e22e26;
}
.mailbox-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mailbox-send {
  display: grid;
  gap: 6px;
}
.mailbox-send .panel-label {
  margin-bottom: 0;
}
.mailbox-send-row {
  display: flex;
  gap: 8px;
}
.mailbox-send-row select {
  flex: 1;
}
.mailbox-send-row .primary {
  flex: none;
}
.mailbox-received {
  display: grid;
  gap: 6px;
}
.mailbox-received h3 {
  margin: 0 2px;
}
.mailbox-received output {
  color: var(--text2);
  font-weight: 500;
}
.mailbox-inbox {
  max-height: 232px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.mailbox-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
}
.mailbox-inbox .list-row:disabled {
  opacity: 0.5;
}
</style>
