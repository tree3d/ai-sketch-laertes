<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const SWATCHES = [
  '#1b1b1f',
  '#f8f8f2',
  '#f92672',
  '#fd971f',
  '#e6db74',
  '#a6e22e',
  '#66d9ef',
  '#ae81ff',
];
const color = defineModel<string>({ required: true });
const hue = ref(0);
const saturation = ref(0);
const value = ref(0);
const hexDraft = ref(color.value);
const area = ref<HTMLElement | null>(null);
let emitted = '';

function hexToHsv(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((part) => part / 255);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  let h = hue.value;
  if (delta) {
    if (max === r) h = 60 * (((g - b) / delta + 6) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
  }
  return { h, s: max ? delta / max : 0, v: max };
}
function hsvToHex(h: number, s: number, v: number) {
  const channel = (offset: number) => {
    const k = (offset + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return `#${[channel(5), channel(3), channel(1)].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}
function sync(hex: string) {
  hexDraft.value = hex;
  // Keep hue and saturation stable when the color comes back from our own edits.
  if (hex === emitted || !/^#[0-9a-f]{6}$/i.test(hex)) return;
  const next = hexToHsv(hex.toLowerCase());
  hue.value = next.h;
  saturation.value = next.s;
  value.value = next.v;
}
watch(color, sync, { immediate: true });

function commit() {
  emitted = hsvToHex(hue.value, saturation.value, value.value);
  color.value = emitted;
}
function pickArea(event: PointerEvent) {
  const rect = area.value!.getBoundingClientRect();
  saturation.value = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  value.value = 1 - Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
  commit();
}
function startArea(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  pickArea(event);
}
function moveArea(event: PointerEvent) {
  if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) pickArea(event);
}
function keyArea(event: KeyboardEvent) {
  const step = event.shiftKey ? 0.1 : 0.02;
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, step],
    ArrowDown: [0, -step],
  };
  const move = moves[event.key];
  if (!move) return;
  event.preventDefault();
  saturation.value = Math.min(1, Math.max(0, saturation.value + move[0]));
  value.value = Math.min(1, Math.max(0, value.value + move[1]));
  commit();
}
function setHue(event: Event) {
  hue.value = Number((event.target as HTMLInputElement).value);
  commit();
}
function typeHex() {
  const text = hexDraft.value.trim();
  const hex = (text.startsWith('#') ? text : `#${text}`).toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(hex)) color.value = hex;
}
const pureHue = computed(() => `hsl(${hue.value} 100% 50%)`);
</script>

<template>
  <div class="color-picker">
    <div
      ref="area"
      class="color-area"
      role="slider"
      tabindex="0"
      aria-label="Saturation and brightness. Use arrow keys to adjust."
      :aria-valuetext="`Saturation ${Math.round(saturation * 100)}%, brightness ${Math.round(value * 100)}%`"
      :style="{ '--hue': pureHue }"
      @pointerdown="startArea"
      @pointermove="moveArea"
      @keydown="keyArea"
    >
      <span
        class="color-area-thumb"
        :style="{
          left: `${saturation * 100}%`,
          top: `${(1 - value) * 100}%`,
          background: color,
        }"
      ></span>
    </div>
    <input
      class="hue-slider"
      type="range"
      min="0"
      max="359"
      step="1"
      aria-label="Hue"
      :value="Math.round(hue)"
      :style="{ '--hue': pureHue }"
      @input="setHue"
    />
    <div class="color-row">
      <span class="color-current" :style="{ background: color }"></span>
      <input
        v-model="hexDraft"
        class="color-hex"
        type="text"
        maxlength="7"
        spellcheck="false"
        autocomplete="off"
        aria-label="Hex color"
        @input="typeHex"
        @change="hexDraft = color"
      />
    </div>
    <div class="swatches" role="group" aria-label="Swatches">
      <button
        v-for="swatch in SWATCHES"
        :key="swatch"
        type="button"
        :aria-label="`Use ${swatch}`"
        :aria-pressed="color.toLowerCase() === swatch"
        :style="{ '--swatch': swatch }"
        @click="color = swatch"
      ></button>
    </div>
  </div>
</template>

<style scoped>
.color-picker {
  display: grid;
  gap: 12px;
}
.color-area {
  position: relative;
  height: 156px;
  border-radius: 12px;
  background:
    linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, var(--hue));
  touch-action: none;
  cursor: crosshair;
  box-shadow: inset 0 0 0 1px #ffffff14;
}
.color-area:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.color-area-thumb {
  position: absolute;
  width: 22px;
  height: 22px;
  border: 3px solid #fff;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  box-shadow:
    0 0 0 1px #0006,
    0 2px 6px #0008;
  pointer-events: none;
}
.hue-slider {
  --track: linear-gradient(
    to right,
    #f00 0%,
    #ff0 17%,
    #0f0 33%,
    #0ff 50%,
    #00f 67%,
    #f0f 83%,
    #f00 100%
  );
  --track-height: 14px;
  --thumb: var(--hue);
}
.color-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.color-current {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px #ffffff26;
}
.color-hex {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, 'SF Mono', Consolas, monospace;
  text-transform: uppercase;
}
.swatches {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
}
.swatches button {
  position: relative;
  aspect-ratio: 1;
  min-height: 36px;
  padding: 0;
  border: 0;
  background: none;
}
.swatches button::before {
  content: '';
  position: absolute;
  inset: 5px;
  border-radius: 50%;
  background: var(--swatch);
  box-shadow: inset 0 0 0 1px #ffffff26;
  transition: transform 0.12s;
}
.swatches button[aria-pressed='true']::before {
  box-shadow:
    0 0 0 2px var(--surface),
    0 0 0 4px var(--accent);
  inset: 7px;
}
.swatches button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: 50%;
}
@media (hover: hover) {
  .swatches button:hover::before {
    transform: scale(1.08);
  }
}
</style>
