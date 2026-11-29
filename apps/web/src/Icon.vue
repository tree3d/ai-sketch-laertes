<script setup lang="ts">
import type { IconName } from './icons';
defineProps<{ name: IconName; paintColor?: string }>();
</script>

<template>
  <svg
    v-if="name === 'chevron' || name === 'close'"
    class="icon"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path
      :d="name === 'chevron' ? 'm6 9 6 6 6-6' : 'M5 5 19 19M19 5 5 19'"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
  <span v-else class="icon" aria-hidden="true">
    <span
      v-if="name === 'color'"
      class="icon-raster"
      :style="{
        '--icon-mask': 'url(/icons/color-fill.png)',
        backgroundColor: paintColor ?? '#f92672',
      }"
    />
    <span
      class="icon-raster"
      :style="{ '--icon-mask': `url(/icons/${name === 'color' ? 'color-outline' : name}.png)` }"
    />
  </span>
</template>
