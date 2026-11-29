import { computed, reactive, ref, watch, type Ref } from 'vue';
import { randomSeed, streamImage, useCheckpointCatalog, useImageJob } from './gatewayClient';
import { validLoraStack, type LoraSelection } from './loras';
import {
  isBoolean,
  isModelName,
  isOneOf,
  isSeed,
  isText,
  loadSaved,
  loraStack,
  persist,
  pick,
} from './persisted';

const IMAGE_EDIT_KEY = 'ai-sketch:image-edit:v1';
/** The second reference is kept apart, so typing never rewrites its bytes. */
const SECOND_IMAGE_KEY = 'ai-sketch:image-edit-reference:v1';
/** Longest edge of a stored second reference: Klein scales it to about 1 MP anyway. */
const SECOND_IMAGE_EDGE = 1536;

/** The gateway's local instruction edits (ComfyUI). */
export type ImageEditModel = 'qwen21-edit' | 'flux3-klein-edit';
export const IMAGE_EDIT_MODELS: { id: ImageEditModel; label: string; layer: string }[] = [
  { id: 'qwen21-edit', label: 'Qwen 2.1 Edit', layer: 'Qwen Edit' },
  { id: 'flux3-klein-edit', label: 'Flux 3 Klein', layer: 'Klein Edit' },
];
const MODEL_IDS = IMAGE_EDIT_MODELS.map(({ id }) => id);

export interface ImageEditRequest {
  model: ImageEditModel;
  prompt: string;
  referenceImage: string;
  secondImage?: string;
  mask?: string;
  seed: number;
  checkpoint?: string;
  loras?: LoraSelection[];
}

/** A device image as a JPEG data URI, at most `SECOND_IMAGE_EDGE` pixels per side. */
async function readSecondImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, SECOND_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d')!;
    // JPEG has no alpha: transparent areas become white, like the canvas paper.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.92);
  } finally {
    bitmap.close();
  }
}

/**
 * Instruction edits of the visible canvas, or its selected area, with Qwen Image 2.1 Edit or
 * Flux 3 Klein through the gateway. Prompt and settings persist in this browser (checkpoint
 * and LoRAs per model), as does the optional second reference image. One job at a time;
 * Cancel aborts the request and the gateway cancels its ComfyUI job.
 */
export function useImageEdit(options: { passcode: Ref<string> }) {
  const saved = loadSaved(IMAGE_EDIT_KEY);
  const perModel = (field: unknown) =>
    (field && typeof field === 'object' ? field : {}) as Partial<Record<ImageEditModel, unknown>>;
  const savedCheckpoints = perModel(saved.checkpoint);
  const savedLoras = perModel(saved.loras);
  const model = ref<ImageEditModel>(pick(saved.model, isOneOf(MODEL_IDS), 'qwen21-edit'));
  const prompt = ref(pick(saved.prompt, isText(), ''));
  const randomizeSeed = ref(pick(saved.randomizeSeed, isBoolean, true));
  const seed = ref(pick(saved.seed, isSeed, randomSeed()));
  /** '' uses the gateway default checkpoint. */
  const checkpoint = reactive(
    Object.fromEntries(
      MODEL_IDS.map((id) => [id, pick(savedCheckpoints[id], isModelName, '')]),
    ) as Record<ImageEditModel, string>,
  );
  const loras = reactive(
    Object.fromEntries(MODEL_IDS.map((id) => [id, loraStack(savedLoras[id])])) as Record<
      ImageEditModel,
      LoraSelection[]
    >,
  );
  persist(IMAGE_EDIT_KEY, () => ({
    model: model.value,
    prompt: prompt.value,
    randomizeSeed: randomizeSeed.value,
    seed: seed.value,
    checkpoint,
    loras,
  }));
  const secondImage = ref(
    pick(
      loadSaved(SECOND_IMAGE_KEY).image,
      (value): value is string =>
        typeof value === 'string' && /^data:image\/(png|jpeg);base64,/.test(value),
      '',
    ),
  );
  const secondImageError = ref('');
  watch(secondImage, (image) => {
    try {
      if (image) localStorage.setItem(SECOND_IMAGE_KEY, JSON.stringify({ image }));
      else localStorage.removeItem(SECOND_IMAGE_KEY);
    } catch {
      // Too large for this browser's storage: it still applies this session.
    }
  });

  const catalog = useCheckpointCatalog(
    MODEL_IDS,
    (id) => `/api/edit/checkpoints?model=${id}`,
    model,
    options.passcode,
  );
  const job = useImageJob();
  /** Step previews received for the running job. */
  const step = ref(0);
  const lorasValid = computed(() => validLoraStack(loras[model.value]));

  async function chooseSecondImage(file: File) {
    secondImageError.value = '';
    try {
      secondImage.value = await readSecondImage(file);
    } catch {
      secondImageError.value = 'That file could not be read as an image.';
    }
  }

  /**
   * Captures the request now (canvas, mask, settings), streams step previews to `onPreview`,
   * and resolves with the final full-canvas image, or null after an error or Cancel.
   */
  async function generate(
    input: { referenceImage: string; mask?: string },
    onPreview: (image: string, step: number) => void,
  ): Promise<{ image: string; request: ImageEditRequest } | null> {
    const text = prompt.value.trim();
    if (job.generating.value || !text || !lorasValid.value) return null;
    const current = model.value;
    if (randomizeSeed.value) seed.value = randomSeed();
    const stack = loras[current].map(({ name, strength }) => ({ name, strength }));
    const request: ImageEditRequest = {
      model: current,
      prompt: text,
      referenceImage: input.referenceImage,
      ...(secondImage.value ? { secondImage: secondImage.value } : {}),
      ...(input.mask ? { mask: input.mask } : {}),
      seed: seed.value,
      ...(checkpoint[current] ? { checkpoint: checkpoint[current] } : {}),
      ...(stack.length ? { loras: stack } : {}),
    };
    step.value = 0;
    return job.run(async (signal) => {
      const image = await streamImage('/api/edit/generate', request, {
        passcode: options.passcode.value,
        label: 'Edit',
        signal,
        onPreview: (preview) => onPreview(preview, ++step.value),
      });
      return { image, request };
    });
  }

  return {
    model,
    prompt,
    randomizeSeed,
    seed,
    checkpoint,
    loras,
    secondImage,
    secondImageError,
    chooseSecondImage,
    ...catalog,
    generating: job.generating,
    step,
    error: job.error,
    cancelled: job.cancelled,
    cancel: job.cancel,
    lorasValid,
    generate,
  };
}
export type ImageEdit = ReturnType<typeof useImageEdit>;
