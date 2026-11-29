<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import Icon from '../Icon.vue';
import { passcodeHeader } from '../gatewayClient';
import type { LoraSelection } from '../loras';

const props = withDefaults(
  defineProps<{ disabled: boolean; passcode: string; catalogUrl?: string; familyLabel?: string }>(),
  { catalogUrl: '/api/images/loras', familyLabel: 'Krea 2' },
);
const rows = defineModel<LoraSelection[]>({ required: true });
const available = ref<string[]>([]);
const loading = ref(false);
const error = ref('');
const activePicker = ref<number | null>(null);
const search = ref('');
const highlighted = ref(0);
const root = ref<HTMLElement | null>(null);
const normalize = (name: string) => name.replace(/\\/g, '/');
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase();
  return available.value.filter(
    (name) =>
      name.toLowerCase().includes(query) &&
      !rows.value.some(
        (row, index) => index !== activePicker.value && normalize(row.name) === normalize(name),
      ),
  );
});
const canAdd = computed(
  () =>
    !props.disabled &&
    !loading.value &&
    rows.value.length < 16 &&
    available.value.some(
      (name) => !rows.value.some((row) => normalize(row.name) === normalize(name)),
    ),
);

async function refresh() {
  if (loading.value || props.disabled) return;
  loading.value = true;
  error.value = '';
  activePicker.value = null;
  try {
    const response = await fetch(props.catalogUrl, {
      cache: 'no-store',
      headers: passcodeHeader(props.passcode),
    });
    const result: { loras?: unknown; error?: string } = await response.json();
    if (!response.ok) throw new Error(result.error ?? 'Could not load LoRAs.');
    if (!Array.isArray(result.loras) || !result.loras.every((name) => typeof name === 'string'))
      throw new Error('Could not read the LoRA list.');
    available.value = result.loras;
  } catch (reason) {
    available.value = [];
    error.value = reason instanceof Error ? reason.message : 'Could not load LoRAs.';
  } finally {
    loading.value = false;
  }
}
onMounted(refresh);
onMounted(() => window.addEventListener('pointerdown', dismiss, true));
onUnmounted(() => window.removeEventListener('pointerdown', dismiss, true));
watch(() => [props.passcode, props.catalogUrl], refresh);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) activePicker.value = null;
  },
);
watch(search, () => {
  highlighted.value = 0;
});

function add() {
  if (!canAdd.value) return;
  const name = available.value.find(
    (name) => !rows.value.some((row) => normalize(row.name) === normalize(name)),
  )!;
  const index = rows.value.length;
  rows.value = [...rows.value, { name, strength: 1 }];
  void togglePicker(index);
}
async function togglePicker(index: number) {
  if (props.disabled || loading.value) return;
  if (activePicker.value === index) {
    activePicker.value = null;
    return;
  }
  activePicker.value = index;
  search.value = '';
  highlighted.value = 0;
  await nextTick();
  root.value?.querySelector<HTMLInputElement>('.lora-search')?.focus();
}
function pick(name: string) {
  const index = activePicker.value;
  if (props.disabled || index === null || !rows.value[index]) return;
  rows.value = rows.value.map((row, i) => (i === index ? { ...row, name } : row));
  activePicker.value = null;
  void nextTick(() =>
    root.value?.querySelector<HTMLButtonElement>(`#lora-picker-${index}`)?.focus(),
  );
}
function pickerKey(event: KeyboardEvent) {
  if (activePicker.value === null) return;
  if (
    event.key !== 'Escape' &&
    !(event.target instanceof HTMLInputElement && event.target.classList.contains('lora-search'))
  )
    return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    const index = activePicker.value;
    activePicker.value = null;
    if (index !== null)
      void nextTick(() =>
        root.value?.querySelector<HTMLButtonElement>(`#lora-picker-${index}`)?.focus(),
      );
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    highlighted.value = Math.max(
      0,
      Math.min(filtered.value.length - 1, highlighted.value + (event.key === 'ArrowDown' ? 1 : -1)),
    );
    void nextTick(() =>
      root.value?.querySelector('.lora-option.highlighted')?.scrollIntoView({ block: 'nearest' }),
    );
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const name = filtered.value[highlighted.value];
    if (name) pick(name);
  }
}
function remove(index: number) {
  if (props.disabled) return;
  rows.value = rows.value.filter((_, i) => i !== index);
  activePicker.value = null;
}
function dismiss(event: FocusEvent | PointerEvent) {
  const target = event instanceof FocusEvent ? event.relatedTarget : event.target;
  if (!(target instanceof Node) || !root.value?.contains(target)) activePicker.value = null;
}
function sliderFill(strength: number) {
  if (!Number.isFinite(strength)) return '50%';
  const min = Math.min(-2, strength);
  const max = Math.max(2, strength);
  return `${((strength - min) / (max - min)) * 100}%`;
}
function isMissing(name: string) {
  return !loading.value && !error.value && !available.value.includes(name);
}
</script>

<template>
  <section
    ref="root"
    class="krea-loras"
    :aria-label="`${familyLabel} LoRAs`"
    @focusout="dismiss"
    @keydown="pickerKey"
  >
    <div class="lora-heading">
      <span
        >LoRAs <small>{{ rows.length }}/16</small></span
      >
      <button
        type="button"
        class="lora-icon-button"
        :class="{ loading }"
        :title="loading ? 'Loading…' : 'Refresh list'"
        :aria-label="loading ? 'Loading LoRAs' : 'Refresh list'"
        :disabled="disabled || loading"
        @click="refresh"
      >
        <Icon name="sync" />
      </button>
      <button class="lora-add" type="button" :disabled="!canAdd" @click="add">Add LoRA</button>
    </div>
    <p v-if="error" class="lora-status" role="alert">{{ error }} Refresh to try again.</p>
    <p v-else-if="!loading && !available.length" class="lora-status">
      No {{ familyLabel }} LoRAs are available.
    </p>
    <div class="lora-rows">
      <div v-for="(row, index) in rows" :key="index" class="lora-row">
        <div class="lora-row-heading">
          <button
            :id="`lora-picker-${index}`"
            type="button"
            class="lora-picker"
            :title="row.name"
            :aria-label="`Choose LoRA ${index + 1}: ${row.name}`"
            :aria-expanded="activePicker === index"
            :aria-controls="`lora-options-${index}`"
            aria-haspopup="listbox"
            :disabled="disabled || loading || !!error"
            @click="togglePicker(index)"
          >
            <span>{{ row.name }}</span
            ><Icon name="chevron" />
          </button>
          <button
            type="button"
            class="lora-remove"
            :aria-label="`Remove LoRA ${index + 1}`"
            :disabled="disabled"
            @click="remove(index)"
          >
            <Icon name="delete" />
          </button>
        </div>
        <div v-if="activePicker === index" class="lora-dropdown">
          <input
            v-model="search"
            type="search"
            class="lora-search"
            role="combobox"
            :aria-label="`Search LoRAs for slot ${index + 1}`"
            aria-autocomplete="list"
            aria-expanded="true"
            :aria-controls="`lora-options-${index}`"
            :aria-activedescendant="
              filtered.length ? `lora-option-${index}-${highlighted}` : undefined
            "
            placeholder="Search LoRAs…"
          />
          <div
            :id="`lora-options-${index}`"
            class="lora-options"
            role="listbox"
            :aria-label="`Available ${familyLabel} LoRAs`"
          >
            <button
              v-for="(name, option) in filtered"
              :id="`lora-option-${index}-${option}`"
              :key="name"
              type="button"
              role="option"
              class="lora-option"
              :class="{ highlighted: highlighted === option }"
              :aria-selected="row.name === name"
              :title="name"
              @click="pick(name)"
            >
              {{ name }}
            </button>
            <p v-if="!filtered.length" class="lora-status">No matches.</p>
          </div>
        </div>
        <p v-if="isMissing(row.name)" class="lora-status" role="alert">
          This LoRA is no longer in the list. Choose another or remove it.
        </p>
        <div class="lora-weight">
          <input
            v-model.number="row.strength"
            class="lora-slider"
            type="range"
            :min="Number.isFinite(row.strength) ? Math.min(-2, row.strength) : -2"
            :max="Number.isFinite(row.strength) ? Math.max(2, row.strength) : 2"
            step="0.05"
            :style="{ '--fill': sliderFill(row.strength) }"
            :disabled="disabled"
            :aria-label="`Adjust LoRA ${index + 1} strength`"
          />
          <input
            :id="`lora-weight-${index}`"
            v-model.number="row.strength"
            type="number"
            min="-100"
            max="100"
            step="any"
            :disabled="disabled"
            :aria-label="`LoRA ${index + 1} strength`"
          />
        </div>
      </div>
    </div>
    <p v-if="rows.length" class="lora-status">
      Applied top to bottom. Strength is a weight; 0 keeps the LoRA’s effect off.
    </p>
  </section>
</template>

<style scoped>
.krea-loras {
  min-width: 0;
  display: grid;
  gap: 8px;
}
.lora-heading,
.lora-row-heading {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.lora-heading > span {
  margin: 0 auto 0 2px;
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
}
.lora-heading small {
  margin-left: 4px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.krea-loras button {
  min-height: 44px;
  padding: 0 10px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--text);
}
.krea-loras button:focus-visible,
.krea-loras input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.lora-icon-button,
.lora-remove {
  flex: none;
  width: 44px;
  display: grid;
  place-items: center;
  color: var(--text2) !important;
}
.lora-icon-button .icon,
.lora-remove .icon {
  width: 20px;
  height: 20px;
}
.lora-icon-button.loading .icon {
  animation: lora-spin 1s linear infinite;
}
.krea-loras .lora-add {
  min-height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
}
.lora-rows {
  display: grid;
  gap: 6px;
}
.lora-rows:empty {
  display: none;
}
.lora-row {
  min-width: 0;
  display: grid;
  gap: 2px;
  padding: 2px 4px 4px 4px;
  border-radius: 14px;
  background: var(--fill-soft);
}
.lora-picker {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  font-size: 13px;
  text-align: left;
}
.lora-picker span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lora-picker .icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--text2);
}
.lora-picker[aria-expanded='true'] .icon {
  transform: rotate(180deg);
}
.lora-dropdown {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 4px;
  border-radius: 12px;
  background: var(--raised);
  box-shadow: 0 8px 24px -6px #0009;
}
.krea-loras input:not([type='range']) {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px 10px;
  border: 0;
  border-radius: 10px;
  background: #0000002e;
  color: var(--text);
  font-size: 13px;
}
.lora-options {
  max-height: 200px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.krea-loras .lora-option {
  display: block;
  width: 100%;
  min-height: 40px;
  border-radius: 8px;
  font-size: 12.5px;
  text-align: left;
  overflow-wrap: anywhere;
}
.krea-loras .lora-option[aria-selected='true'],
.krea-loras .lora-option.highlighted {
  background: var(--accent-soft);
  color: var(--accent);
}
.lora-weight {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 68px;
  align-items: center;
  gap: 10px;
  padding: 0 4px 0 8px;
}
.lora-slider {
  height: 40px;
}
.krea-loras .lora-weight input[type='number'] {
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.lora-status {
  margin: 0;
  padding: 0 2px;
  color: var(--text2);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.lora-row .lora-status[role='alert'] {
  padding: 0 8px;
  color: var(--danger);
}
@media (hover: hover) {
  .krea-loras button:hover:not(:disabled) {
    background: var(--fill-hover);
  }
  .krea-loras .lora-add:hover:not(:disabled) {
    background: #a6e22e33;
  }
}
@keyframes lora-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
