<script setup lang="ts">
defineProps<{ width: number; height: number; outline: string; draft: string }>();
</script>

<template>
  <svg
    class="selection-overlay"
    :viewBox="`0 0 ${width} ${height}`"
    aria-hidden="true"
    focusable="false"
  >
    <g v-if="outline" fill="none">
      <path :d="outline" class="selection-edge" />
      <path :d="outline" class="selection-ants" />
    </g>
    <path v-if="draft" :d="draft" class="selection-draft" />
  </svg>
</template>

<style scoped>
.selection-overlay {
  position: absolute;
  left: 50%;
  top: 50%;
  transform-origin: center;
  overflow: visible;
  pointer-events: none;
  z-index: 3;
}
path {
  vector-effect: non-scaling-stroke;
}
.selection-edge {
  stroke: #191919;
  stroke-width: 2;
}
.selection-ants {
  stroke: #fff;
  stroke-width: 1.5;
  stroke-dasharray: 5 5;
}
.selection-draft {
  fill: #a6e22e16;
  stroke: var(--accent);
  stroke-width: 1.5;
  stroke-dasharray: 5 5;
}
@media (prefers-reduced-motion: no-preference) {
  .selection-ants {
    animation: march 0.8s linear infinite;
  }
}
@keyframes march {
  to {
    stroke-dashoffset: -10;
  }
}
</style>
