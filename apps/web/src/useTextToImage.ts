import { computed, reactive, ref, type Ref } from 'vue';
import {
  DEFAULT_GPT_IMAGE_EFFORT,
  DEFAULT_GPT_IMAGE_MODEL,
  GPT_IMAGE_EFFORT_IDS,
  GPT_IMAGE_MODEL_IDS,
  gptEffortFor,
  TEXT_TO_IMAGE_ASPECTS,
  type TextToImageAspect,
  type GptImageEffort,
  type GptImageModel,
} from '@ai-sketch/shared/gateway';
import { randomSeed, streamImage, useCheckpointCatalog, useImageJob } from './gatewayClient';
import { validLoraStack, type LoraSelection } from './loras';
import {
  isBoolean,
  isModelName,
  isNumber,
  isOneOf,
  isSeed,
  isText,
  loadSaved,
  loraStack,
  persist,
  pick,
} from './persisted';

const TEXT_TO_IMAGE_KEY = 'ai-sketch:text-to-image:v1';
const LOCAL_MODELS = ['krea2', 'moss', 'qwen21'] as const;

/** Gateway text-to-image: three local ComfyUI pipelines and paid GPT Image (2 family). */
export type TextToImageModel = 'krea2' | 'moss' | 'qwen21' | 'gpt';
export type LocalTextToImageModel = Exclude<TextToImageModel, 'gpt'>;
/** `short` labels the segmented control, where four full names do not fit. */
export const TEXT_TO_IMAGE_MODELS: { id: TextToImageModel; label: string; short?: string }[] = [
  { id: 'krea2', label: 'Krea 2' },
  { id: 'moss', label: 'MOSS' },
  { id: 'qwen21', label: 'Qwen 2.1' },
  { id: 'gpt', label: 'GPT Image 2', short: 'GPT' },
];
/** GPT has no seed, checkpoint or LoRAs, and each image is billed by OpenAI. */
export const isLocalModel = (model: TextToImageModel): model is LocalTextToImageModel =>
  model !== 'gpt';

/** The gateway aspect ratio closest to the canvas shape (compared logarithmically). */
export function nearestAspect(width: number, height: number): TextToImageAspect {
  const target = Math.log(width / height);
  const distance = (aspect: string) => {
    const [w, h] = aspect.split(':').map(Number) as [number, number];
    return Math.abs(Math.log(w / h) - target);
  };
  return TEXT_TO_IMAGE_ASPECTS.reduce((best, aspect) =>
    distance(aspect) < distance(best) ? aspect : best,
  );
}

/** MOSS presets: Standard is the gateway default, Quality is slower. */
export const MOSS_PRESETS = {
  standard: { steps: 25, cfg: 2.5, sampler: 'er_sde', slg: false },
  quality: { steps: 50, cfg: 3, sampler: 'euler', slg: true },
} as const;
export interface MossSettings {
  steps: number;
  cfg: number;
  sampler: 'er_sde' | 'euler';
  slg: boolean;
  negativePrompt: string;
}

export interface TextToImageRequest {
  model: TextToImageModel;
  prompt: string;
  /** Local models only. */
  seed?: number;
  resolution: '1K' | '2K';
  aspectRatio: TextToImageAspect;
  checkpoint?: string;
  loras?: LoraSelection[];
  steps?: number;
  cfg?: number;
  sampler?: 'er_sde' | 'euler';
  negativePrompt?: string;
  slg?: boolean;
  /** GPT only. */
  gptModel?: GptImageModel;
  gptQuality?: GptImageEffort;
}

/**
 * Text-to-image through the gateway: local pipelines, or paid GPT Image 2. Prompt and settings
 * persist in this browser, per model for checkpoints and LoRAs. One job at a time. Cancel aborts the request;
 * the gateway then removes or interrupts that one ComfyUI job (never other apps' jobs).
 */
export function useTextToImage(options: { passcode: Ref<string> }) {
  const saved = loadSaved(TEXT_TO_IMAGE_KEY);
  const savedPerModel = (field: unknown) =>
    (field && typeof field === 'object' ? field : {}) as Partial<
      Record<LocalTextToImageModel, unknown>
    >;
  const savedCheckpoints = savedPerModel(saved.checkpoint);
  const savedLoras = savedPerModel(saved.loras);
  const savedMoss = savedPerModel(saved.moss) as Partial<Record<keyof MossSettings, unknown>>;
  const model = ref<TextToImageModel>(
    pick(saved.model, isOneOf(TEXT_TO_IMAGE_MODELS.map(({ id }) => id)), 'krea2'),
  );
  const prompt = ref(pick(saved.prompt, isText(), ''));
  const gptModel = ref<GptImageModel>(
    pick(saved.gptModel, isOneOf(GPT_IMAGE_MODEL_IDS), DEFAULT_GPT_IMAGE_MODEL),
  );
  const gptEffort = ref<GptImageEffort>(
    pick(saved.gptEffort, isOneOf(GPT_IMAGE_EFFORT_IDS), DEFAULT_GPT_IMAGE_EFFORT),
  );
  const resolution = ref(pick(saved.resolution, isOneOf(['1K', '2K'] as const), '1K'));
  const randomizeSeed = ref(pick(saved.randomizeSeed, isBoolean, true));
  const seed = ref(pick(saved.seed, isSeed, randomSeed()));
  /** '' uses the gateway default checkpoint. */
  const checkpoint = reactive(
    Object.fromEntries(
      LOCAL_MODELS.map((id) => [id, pick(savedCheckpoints[id], isModelName, '')]),
    ) as Record<LocalTextToImageModel, string>,
  );
  const loras = reactive(
    Object.fromEntries(LOCAL_MODELS.map((id) => [id, loraStack(savedLoras[id])])) as Record<
      LocalTextToImageModel,
      LoraSelection[]
    >,
  );
  // Out-of-range steps/CFG are kept: the panel flags them, as while typing.
  const moss = reactive<MossSettings>({
    steps: pick(savedMoss.steps, isNumber(0, 1000), MOSS_PRESETS.standard.steps),
    cfg: pick(savedMoss.cfg, isNumber(0, 1000), MOSS_PRESETS.standard.cfg),
    sampler: pick(savedMoss.sampler, isOneOf(['er_sde', 'euler'] as const), 'er_sde'),
    slg: pick(savedMoss.slg, isBoolean, MOSS_PRESETS.standard.slg),
    negativePrompt: pick(savedMoss.negativePrompt, isText(), ''),
  });
  persist(TEXT_TO_IMAGE_KEY, () => ({
    model: model.value,
    prompt: prompt.value,
    gptModel: gptModel.value,
    gptEffort: gptEffort.value,
    resolution: resolution.value,
    randomizeSeed: randomizeSeed.value,
    seed: seed.value,
    checkpoint,
    loras,
    moss,
  }));
  const catalog = useCheckpointCatalog(
    LOCAL_MODELS,
    (id) => `/api/t2i/checkpoints?model=${id}`,
    model,
    options.passcode,
  );
  const job = useImageJob();
  const preview = ref('');
  const lorasValid = computed(() => {
    const current = model.value;
    return !isLocalModel(current) || validLoraStack(loras[current]);
  });
  const mossValid = computed(
    () =>
      model.value !== 'moss' ||
      (Number.isInteger(moss.steps) &&
        moss.steps >= 8 &&
        moss.steps <= 100 &&
        Number.isFinite(moss.cfg) &&
        moss.cfg >= 1 &&
        moss.cfg <= 10),
  );

  /** Captures the request now, streams previews, and resolves with the final image. */
  async function generate(aspectRatio: TextToImageAspect): Promise<{
    image: string;
    request: TextToImageRequest;
  } | null> {
    const text = prompt.value.trim();
    if (job.generating.value || !text || !lorasValid.value || !mossValid.value) return null;
    const current = model.value;
    const local = isLocalModel(current);
    if (local && randomizeSeed.value) seed.value = randomSeed();
    const stack = local ? loras[current].map(({ name, strength }) => ({ name, strength })) : [];
    const request: TextToImageRequest = {
      model: current,
      prompt: text,
      ...(local
        ? { seed: seed.value }
        : {
            gptModel: gptModel.value,
            gptQuality: gptEffortFor(gptModel.value, gptEffort.value),
          }),
      resolution: resolution.value,
      aspectRatio,
      ...(local && checkpoint[current] ? { checkpoint: checkpoint[current] } : {}),
      ...(stack.length ? { loras: stack } : {}),
      ...(current === 'moss'
        ? {
            steps: moss.steps,
            cfg: moss.cfg,
            sampler: moss.sampler,
            slg: moss.slg,
            ...(moss.negativePrompt.trim() ? { negativePrompt: moss.negativePrompt } : {}),
          }
        : {}),
    };
    preview.value = '';
    return job.run(async (signal) => {
      const image = await streamImage('/api/t2i/generate', request, {
        passcode: options.passcode.value,
        label: 'Generation',
        signal,
        onPreview: (image) => (preview.value = image),
      });
      preview.value = image;
      return { image, request };
    });
  }

  return {
    model,
    prompt,
    gptModel,
    gptEffort,
    resolution,
    randomizeSeed,
    seed,
    checkpoint,
    loras,
    moss,
    ...catalog,
    generating: job.generating,
    preview,
    error: job.error,
    cancelled: job.cancelled,
    cancel: job.cancel,
    lorasValid,
    mossValid,
    generate,
    shuffleSeed() {
      seed.value = randomSeed();
    },
  };
}
export type TextToImage = ReturnType<typeof useTextToImage>;
