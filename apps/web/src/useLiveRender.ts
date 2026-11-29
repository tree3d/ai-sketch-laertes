import { ref, type Ref } from 'vue';
import { flatten, type SketchDocument } from './document';
import { captureGenerationSelection } from './generationSelection';
import { fetchCheckpoints, randomSeed, streamImage } from './gatewayClient';
import { isInteger, isModelName, isSeed, isText, loadSaved, persist, pick } from './persisted';
import type { FeatheredSelection, SelectionMask } from './selection';

/** Wait after the last stroke before rendering. */
export const LIVE_DEBOUNCE_MS = 2000;
/** SDXL renders fastest near one megapixel; results are scaled back to the document. */
const LIVE_MAX_PIXELS = 1024 * 1024;
const LIVE_KEY = 'ai-sketch:live-render:v1';

/** The gateway pads every fast-drawing checkpoint to multiples of 16; match it so previews align. */
const LIVE_ALIGNMENT = 16;

/** Downscaled reference size: within the pixel budget, both sides multiples of 16 (rounded down). */
export function liveReferenceSize(width: number, height: number) {
  const scale = Math.min(1, Math.sqrt(LIVE_MAX_PIXELS / (width * height)));
  const align = (side: number) =>
    Math.max(LIVE_ALIGNMENT, Math.floor((side * scale) / LIVE_ALIGNMENT) * LIVE_ALIGNMENT);
  return { width: align(width), height: align(height) };
}

/**
 * Live rendering: after each stroke, sends the visible canvas to the gateway's
 * local SDXL inpaint and shows the streamed result over the canvas. At most one
 * job runs at a time: the gateway does not interrupt ComfyUI when a request is
 * abandoned, so newer strokes mark the running job stale and queue one render.
 */
export function useLiveRender(options: {
  document: () => SketchDocument | null;
  selection: () => SelectionMask | null;
  /** The feathered edit area and stitch weight for the current selection. */
  feathered: () => FeatheredSelection | null;
  passcode: Ref<string>;
  /** True while a stroke is in progress; renders wait for its end. */
  drawing: () => boolean;
  /** The document-sized overlay canvas shown above the artboard. */
  overlay: () => HTMLCanvasElement | null;
}) {
  // Prompt and options survive reloads; rendering itself always starts off.
  const saved = loadSaved(LIVE_KEY);
  const enabled = ref(false);
  const prompt = ref(pick(saved.prompt, isText(), ''));
  const strength = ref(pick(saved.strength, isInteger(1, 100), 50));
  const seed = ref(pick(saved.seed, isSeed, randomSeed()));
  const rendering = ref(false);
  const shown = ref(false);
  const error = ref('');
  /** Empty uses the gateway's default checkpoint (omitted from the request). */
  const checkpoint = ref(pick(saved.checkpoint, isModelName, ''));
  const checkpoints = ref<string[]>([]);
  const checkpointsLoading = ref(false);
  const checkpointsLoaded = ref(false);
  const checkpointsError = ref('');
  persist(LIVE_KEY, () => ({
    prompt: prompt.value,
    strength: strength.value,
    seed: seed.value,
    checkpoint: checkpoint.value,
  }));
  let timer = 0;
  let generation = 0;
  let queued = false;
  let request: AbortController | null = null;

  function hide() {
    shown.value = false;
  }
  /** The canvas or settings changed: anything still rendering is stale. */
  function invalidate() {
    generation++;
    clearTimeout(timer);
    timer = 0;
    queued = false;
  }
  function schedule(delay = LIVE_DEBOUNCE_MS) {
    clearTimeout(timer);
    timer = 0;
    if (!enabled.value) return;
    timer = window.setTimeout(() => {
      timer = 0;
      void render();
    }, delay);
  }
  async function draw(image: string, coverage?: HTMLCanvasElement, documentId?: string) {
    const target = options.overlay();
    const current = options.document();
    if (!target || !current || current.id !== documentId) return false;
    const bitmap = await createImageBitmap(await (await fetch(image)).blob());
    try {
      if (target.width !== current.width) target.width = current.width;
      if (target.height !== current.height) target.height = current.height;
      const ctx = target.getContext('2d')!;
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.drawImage(bitmap, 0, 0, target.width, target.height);
      if (coverage) {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-in';
        ctx.drawImage(coverage, 0, 0);
        ctx.restore();
      }
      return true;
    } finally {
      bitmap.close();
    }
  }
  async function render() {
    const current = options.document();
    if (!enabled.value || !current || options.drawing()) return;
    if (request) {
      queued = true;
      return;
    }
    const text = prompt.value.trim();
    if (!text) {
      error.value = 'Enter a prompt to start live rendering.';
      return;
    }
    const mask = options.selection();
    if (mask && !mask.hasPixels) {
      error.value = 'Selection is empty. Add an area or deselect.';
      return;
    }
    error.value = '';
    const ticket = ++generation;
    const fresh = () => ticket === generation && enabled.value;
    const size = liveReferenceSize(current.width, current.height);
    const reference = document.createElement('canvas');
    reference.width = size.width;
    reference.height = size.height;
    reference.getContext('2d')!.drawImage(flatten(current), 0, 0, size.width, size.height);
    const feathered = mask ? options.feathered() : null;
    const edit = feathered ? captureGenerationSelection(feathered, size) : undefined;
    request = new AbortController();
    rendering.value = true;
    try {
      // Step previews and the result draw alike; a stale job's images are ignored.
      const show = async (image: string) => {
        if (fresh() && (await draw(image, edit?.coverage, current.id))) shown.value = fresh();
      };
      const image = await streamImage(
        '/api/live/render',
        {
          prompt: text,
          referenceImage: reference.toDataURL('image/png'),
          strength: strength.value,
          seed: seed.value,
          ...(checkpoint.value ? { checkpoint: checkpoint.value } : {}),
          ...(edit ? { mask: edit.mask } : {}),
        },
        {
          passcode: options.passcode.value,
          label: 'Live render',
          signal: request.signal,
          onPreview: show,
        },
      );
      await show(image);
    } catch (failure) {
      if (fresh() && !(failure instanceof DOMException && failure.name === 'AbortError'))
        error.value = failure instanceof Error ? failure.message : String(failure);
    } finally {
      request = null;
      rendering.value = false;
      if (queued && enabled.value) {
        queued = false;
        void render();
      }
    }
  }

  async function loadCheckpoints() {
    if (checkpointsLoading.value) return;
    checkpointsLoading.value = true;
    checkpointsError.value = '';
    try {
      checkpoints.value = await fetchCheckpoints('/api/live/checkpoints', options.passcode.value);
      checkpointsLoaded.value = true;
    } catch (failure) {
      checkpointsError.value = failure instanceof Error ? failure.message : String(failure);
    } finally {
      checkpointsLoading.value = false;
    }
  }

  return {
    enabled,
    prompt,
    strength,
    seed,
    checkpoint,
    checkpoints,
    checkpointsLoading,
    checkpointsLoaded,
    checkpointsError,
    loadCheckpoints,
    rendering,
    shown,
    error,
    /** Hide the stale result as soon as a stroke begins. */
    strokeStarted() {
      if (!enabled.value) return;
      invalidate();
      hide();
    },
    /** A stroke or undo changed the pixels: render after the pause. */
    canvasChanged() {
      if (!enabled.value) return;
      invalidate();
      hide();
      schedule();
    },
    /** Settings changed: render again soon. */
    settingsChanged() {
      if (!enabled.value) return;
      invalidate();
      schedule(250);
    },
    renderNow() {
      if (!enabled.value) return;
      invalidate();
      schedule(0);
    },
    start() {
      enabled.value = true;
      error.value = '';
      invalidate();
      schedule(0);
    },
    /** Turn off, abandoning any running job and its result. */
    stop() {
      enabled.value = false;
      invalidate();
      request?.abort();
      error.value = '';
      hide();
    },
    shuffleSeed() {
      seed.value = randomSeed();
    },
    discard: hide,
  };
}
