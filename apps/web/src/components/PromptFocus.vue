<script setup lang="ts">
import { nextTick, onUnmounted, ref } from 'vue';

/**
 * Wraps a prompt composer and its assist row. Focusing the prompt lifts them into a large
 * box over a dimmed screen; a press outside, Generate/Render, a submitting Enter, or Escape
 * returns them to the panel. The elements never move in the DOM (focus, the soft keyboard
 * and form submission stay intact): the box becomes `position: fixed` while a spacer keeps
 * its place, and the panel drops its backdrop filter so fixed positioning uses the viewport.
 */
const root = ref<HTMLElement>();
const expanded = ref(false);
const height = ref(0);
// The visual viewport shrinks for the soft keyboard; the box fits what is left.
const viewport = ref({ top: 0, height: 0 });

function measureViewport() {
  const view = window.visualViewport;
  viewport.value = view
    ? { top: view.offsetTop, height: view.height }
    : { top: 0, height: window.innerHeight };
}
function expand() {
  if (expanded.value || !root.value) return;
  height.value = root.value.offsetHeight;
  measureViewport();
  window.visualViewport?.addEventListener('resize', measureViewport);
  window.visualViewport?.addEventListener('scroll', measureViewport);
  expanded.value = true;
}
function collapse() {
  if (!expanded.value) return;
  expanded.value = false;
  window.visualViewport?.removeEventListener('resize', measureViewport);
  window.visualViewport?.removeEventListener('scroll', measureViewport);
  const active = document.activeElement;
  if (active instanceof HTMLElement && root.value?.contains(active)) active.blur();
}
onUnmounted(collapse);

function focusIn(event: FocusEvent) {
  if (event.target instanceof HTMLTextAreaElement && event.target.closest('.composer')) expand();
}
function focusOut(event: FocusEvent) {
  // Keyboard focus leaving the box (Tab) puts it back; pointer presses outside hit the scrim.
  const next = event.relatedTarget;
  if (next instanceof Node && !root.value?.contains(next)) collapse();
}
function click(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('.composer .primary'))
    void nextTick(collapse);
}
function keydown(event: KeyboardEvent) {
  if (!expanded.value) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    collapse();
  } else if (
    event.key === 'Enter' &&
    event.defaultPrevented &&
    event.target instanceof HTMLTextAreaElement
  ) {
    // The panel's Enter handler prevented the newline: it submitted.
    void nextTick(collapse);
  }
}
function scrimPress(event: PointerEvent) {
  event.preventDefault();
  event.stopPropagation();
  collapse();
}
</script>

<template>
  <div
    ref="root"
    class="prompt-focus"
    :class="{ expanded }"
    :style="expanded ? { height: `${height}px` } : undefined"
    @focusin="focusIn"
    @focusout="focusOut"
    @click="click"
    @keydown="keydown"
  >
    <div v-if="expanded" class="prompt-focus-scrim" aria-hidden="true" @pointerdown="scrimPress" />
    <div
      class="prompt-focus-box"
      :style="
        expanded
          ? { '--prompt-top': `${viewport.top}px`, '--prompt-vh': `${viewport.height}px` }
          : undefined
      "
    >
      <slot />
    </div>
  </div>
</template>
