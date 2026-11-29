/**
 * Gateway vocabulary that the browser and Express both use: the GPT Image models and
 * efforts the panels offer and the server accepts, and the text-to-image aspect ratios.
 * Express runs this file directly (Node strips the types), so it must stay free of
 * relative imports and non-erasable TypeScript.
 */

/**
 * The gateway's GPT Image 2 family (its `OPENAI_FLEXIBLE_SIZE_MODELS`): every one takes free
 * WIDTHxHEIGHT sizes and medium quality. Express accepts the same ids.
 * GPT Image 1.x (fixed sizes, being retired) and `chatgpt-image-latest` are left out.
 */
export const GPT_IMAGE_MODELS = [
  { id: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  { id: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
  { id: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst' },
  { id: 'gpt-image-2.5-sunburst-2026-09-08', label: 'GPT Image 2.5 Sunburst (2026-09-08)' },
  { id: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare' },
  { id: 'gpt-image-2.5-flare-2026-09-08', label: 'GPT Image 2.5 Flare (2026-09-08)' },
  { id: 'gpt-image-2', label: 'GPT Image 2' },
  { id: 'gpt-image-2-2026-04-21', label: 'GPT Image 2 (2026-04-21)' },
] as const;
export type GptImageModel = (typeof GPT_IMAGE_MODELS)[number]['id'];
export const GPT_IMAGE_MODEL_IDS = GPT_IMAGE_MODELS.map(({ id }) => id);
/** The model both panels used before the choice existed. */
export const DEFAULT_GPT_IMAGE_MODEL: GptImageModel = 'gpt-image-2.5-sunburst';
export const gptImageModelLabel = (id: GptImageModel) =>
  GPT_IMAGE_MODELS.find((model) => model.id === id)!.label;

/** OpenAI `quality`, shown as the effort level. Higher efforts cost more and take longer. */
export const GPT_IMAGE_EFFORTS = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' },
] as const;
export type GptImageEffort = (typeof GPT_IMAGE_EFFORTS)[number]['id'];
export const GPT_IMAGE_EFFORT_IDS = GPT_IMAGE_EFFORTS.map(({ id }) => id);
/** The effort both panels used before the choice existed. */
export const DEFAULT_GPT_IMAGE_EFFORT: GptImageEffort = 'medium';
/** Extra high and Max exist only for GPT Image 2.5 and 2.6 (the gateway rejects them otherwise). */
export const acceptsHighEfforts = (model: string) => /^gpt-image-2\.[56]-/.test(model);
export const gptEffortCount = (model: GptImageModel) =>
  acceptsHighEfforts(model) ? GPT_IMAGE_EFFORTS.length : 3;
/** The chosen effort, capped at the highest one `model` accepts (the saved choice is kept). */
export const gptEffortFor = (model: GptImageModel, effort: GptImageEffort): GptImageEffort =>
  GPT_IMAGE_EFFORT_IDS[Math.min(GPT_IMAGE_EFFORT_IDS.indexOf(effort), gptEffortCount(model) - 1)]!;

/** The gateway's text-to-image aspect ratios. */
export const TEXT_TO_IMAGE_ASPECTS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
] as const;
export type TextToImageAspect = (typeof TEXT_TO_IMAGE_ASPECTS)[number];
