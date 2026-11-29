import type { Express } from 'express';
import express from 'express';
import { z } from 'zod';
import {
  DEFAULT_GPT_IMAGE_EFFORT,
  DEFAULT_GPT_IMAGE_MODEL,
  TEXT_TO_IMAGE_ASPECTS,
} from '@ai-sketch/shared/gateway';
import {
  gptModelSchema,
  gptQualityAllowed,
  gptQualitySchema,
  loraStack,
} from './imageGeneration.js';
import { abortOnClose, streamGatewayImage } from './gatewayStream.js';
import { checkpointName, LOCAL_CHECKPOINT_TYPES, registerModelCatalogs } from './catalogs.js';

/** Local gateway text-to-image pipelines and their model folder family. */
const T2I_MODELS = ['krea2', 'moss', 'qwen21'] as const;
/**
 * Paid GPT Image (a chosen GPT Image 2 family model, default 2.5 Sunburst, and effort, default
 * medium, as the Generate panel) takes no seed, checkpoint or LoRAs.
 */
const GPT = 'gpt';
const LOCAL_ONLY = ['seed', 'checkpoint', 'loras'] as const;

const MOSS_FIELDS = ['steps', 'cfg', 'sampler', 'negativePrompt', 'slg'] as const;

/**
 * GPT Image size for an aspect ratio: about 1 megapixel for 1K and 2560x1440's area for 2K
 * (larger sizes are experimental), both edges multiples of 16. Every gateway aspect ratio
 * stays within OpenAI's 1:3-3:1, 3840-pixel-edge and 655,360-8,294,400-pixel limits.
 */
export function gptImageSize(resolution: '1K' | '2K', aspectRatio: string): string {
  const [w, h] = aspectRatio.split(':').map(Number) as [number, number];
  const area = resolution === '1K' ? 1024 * 1024 : 2560 * 1440;
  const edge = (value: number) => Math.round(value / 16) * 16;
  return `${edge(Math.sqrt((area * w) / h))}x${edge(Math.sqrt((area * h) / w))}`;
}

const requestSchema = z
  .object({
    model: z.enum([...T2I_MODELS, GPT]),
    prompt: z.string().trim().min(1).max(4000),
    seed: z.number().int().min(0).max(4_294_967_295).optional(),
    resolution: z.enum(['1K', '2K']),
    aspectRatio: z.enum(TEXT_TO_IMAGE_ASPECTS),
    checkpoint: checkpointName(LOCAL_CHECKPOINT_TYPES).optional(),
    loras: z.unknown().optional(),
    steps: z.number().int().min(8).max(100).optional(),
    cfg: z.number().min(1).max(10).optional(),
    sampler: z.enum(['er_sde', 'euler']).optional(),
    negativePrompt: z.string().max(4000).optional(),
    slg: z.boolean().optional(),
    gptModel: gptModelSchema.optional(),
    gptQuality: gptQualitySchema.optional(),
  })
  .strict()
  .refine((input) =>
    input.model === GPT
      ? gptQualityAllowed(input.gptModel, input.gptQuality)
      : input.gptModel === undefined && input.gptQuality === undefined,
  )
  .refine(
    (input) => input.model === 'moss' || MOSS_FIELDS.every((field) => input[field] === undefined),
  )
  .refine((input) =>
    input.model === GPT
      ? LOCAL_ONLY.every((field) => input[field] === undefined)
      : input.seed !== undefined &&
        (input.loras === undefined || loraStack(input.model).safeParse(input.loras).success),
  );

/**
 * Text-to-image through the gateway's streaming route: local Krea2, MOSS or Qwen Image 2.1,
 * or paid GPT Image 2. Relayed as NDJSON previews then the final image, like live rendering.
 */
export function registerTextToImage(app: Express): void {
  // Each local model's LoRAs live in its own folder family (krea2/, moss/, qwen21/).
  registerModelCatalogs(app, 't2i', Object.fromEntries(T2I_MODELS.map((model) => [model, model])));
  app.post('/api/t2i/generate', express.json({ limit: '1mb' }), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({
        error:
          'Enter a prompt and choose a valid model, GPT model, size, seed, checkpoint, LoRAs and sampling settings.',
      });
    const { model, loras, gptModel, gptQuality, ...fields } = parsed.data;
    const body =
      model === GPT
        ? {
            provider: 'openai',
            model: gptModel ?? DEFAULT_GPT_IMAGE_MODEL,
            quality: gptQuality ?? DEFAULT_GPT_IMAGE_EFFORT,
            prompt: fields.prompt,
            n: 1,
            size: gptImageSize(fields.resolution, fields.aspectRatio),
          }
        : {
            provider: 'comfyui',
            model,
            n: 1,
            ...fields,
            ...(Array.isArray(loras) && loras.length ? { loras } : {}),
          };
    // The gateway waits up to 10 minutes per local image.
    await streamGatewayImage(res, body, abortOnClose(res), 660_000, 'Image generation');
  });
}
