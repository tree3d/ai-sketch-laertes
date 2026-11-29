import type { Express } from 'express';
import express from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import {
  acceptsHighEfforts,
  DEFAULT_GPT_IMAGE_EFFORT,
  DEFAULT_GPT_IMAGE_MODEL,
  GPT_IMAGE_EFFORT_IDS,
  GPT_IMAGE_MODEL_IDS,
} from '@ai-sketch/shared/gateway';
import { loraCatalog, proxyCatalog } from './catalogs.js';
import { abortOnClose, gatewayUrl, streamGatewayImage } from './gatewayStream.js';
import { downloadHostedImage } from './hostedImage.js';

const boxCoordinate = z.number().int().min(0).max(1000);
const fluxBoxCoordinates = z
  .tuple([boxCoordinate, boxCoordinate, boxCoordinate, boxCoordinate])
  .refine(([top, left, bottom, right]) => top < bottom && left < right);
// This app sends one canvas reference, so new/replacement edit rows are required.
const fluxBoxesSchema = z
  .array(
    z
      .object({
        id: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[A-Za-z_][A-Za-z0-9_-]*$/),
        from: z.null(),
        src_bbox: z.null(),
        tgt_bbox: fluxBoxCoordinates,
        desc: z.string().trim().min(1).max(4000),
      })
      .strict(),
  )
  .max(64)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);

export const pngDataUri = z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
const normalizeLoraName = (name: string) => name.replace(/\\/g, '/');
/** A relative ComfyUI model filename with one of `extensions`, optionally inside `folder`. */
export function relativeModelName(name: string, extensions: string[], folder?: string): boolean {
  const parts = normalizeLoraName(name).split('/');
  return (
    name.length <= 256 &&
    !name.includes(':') &&
    ![...name].some((character) => character.charCodeAt(0) < 32) &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..') &&
    (folder === undefined || (parts.length > 1 && parts[0]!.toLowerCase() === folder)) &&
    extensions.some((extension) => name.toLowerCase().endsWith(extension))
  );
}
/** LoRA names live in their model family's folder (`krea2/`, `moss/`, …). */
export const loraName = (family: string) =>
  z
    .string()
    .min(1)
    .refine((name) => relativeModelName(name, ['.safetensors'], family));
export const loraStack = (family: string) =>
  z
    .array(
      z
        .object({ name: loraName(family), strength: z.number().finite().min(-100).max(100) })
        .strict(),
    )
    .max(16)
    .refine(
      (stack) => new Set(stack.map((lora) => normalizeLoraName(lora.name))).size === stack.length,
    );
/** The GPT Image models the panels offer (`@ai-sketch/shared/gateway`). */
export const gptModelSchema = z.enum(GPT_IMAGE_MODEL_IDS);
/** OpenAI `quality`, the effort level; xhigh/max exist only for 2.5/2.6 (gateway check). */
export const gptQualitySchema = z.enum(GPT_IMAGE_EFFORT_IDS);
export const gptQualityAllowed = (model: string = DEFAULT_GPT_IMAGE_MODEL, quality?: string) =>
  (quality !== 'xhigh' && quality !== 'max') || acceptsHighEfforts(model);

const GPT_MIN_AREA = 655_360;
/** 1536x1024's area, the largest standard GPT frame, keeping the cost of a standard-size request. */
const GPT_EDIT_MAX_AREA = 1536 * 1024;
/**
 * GPT output size with the canvas's aspect ratio. Without a size OpenAI chose its own
 * fixed frame and the app stretched it onto the canvas (user report 2026-11-11). Edges are
 * multiples of 16, the ratio stays inside OpenAI's 1:3-3:1 (a more extreme canvas is cropped
 * by the client's cover placement), and the area is the canvas's, clamped to
 * 655,360-1,572,864 pixels.
 */
export function gptEditSize(width: number, height: number): string {
  const aspect = Math.min(2.9, Math.max(1 / 2.9, width / height));
  const area = Math.min(GPT_EDIT_MAX_AREA, Math.max(GPT_MIN_AREA, width * height));
  const fit = (round: (value: number) => number) => [
    round(Math.sqrt(area * aspect) / 16) * 16,
    round(Math.sqrt(area / aspect) / 16) * 16,
  ];
  let [w, h] = fit(Math.round) as [number, number];
  if (w * h < GPT_MIN_AREA) [w, h] = fit(Math.ceil) as [number, number];
  return `${w}x${h}`;
}
const loraStackSchema = loraStack('krea2');
const requestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(4000),
    referenceImage: pngDataUri,
    mask: pngDataUri.optional(),
    mode: z.enum(['gpt-image-2', 'krea2-inpaint', 'flux-3']).default('gpt-image-2'),
    strength: z.number().int().min(1).max(100).optional(),
    loras: loraStackSchema.optional(),
    boundingBoxes: fluxBoxesSchema.optional(),
    gptModel: gptModelSchema.optional(),
    gptQuality: gptQualitySchema.optional(),
  })
  .refine((input) =>
    input.mode === 'gpt-image-2'
      ? gptQualityAllowed(input.gptModel, input.gptQuality)
      : input.gptModel === undefined && input.gptQuality === undefined,
  )
  .refine(
    (input) =>
      input.mode === 'krea2-inpaint' || (input.strength === undefined && input.loras === undefined),
  )
  .refine((input) => input.mode === 'flux-3' || input.boundingBoxes === undefined)
  .refine((input) => input.mode !== 'flux-3' || input.mask === undefined);

export class ImageInputError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

export async function readPng(source: string, label: string) {
  const bytes = Buffer.from(source.split(',')[1]!, 'base64');
  if (bytes.length > 25 * 1024 * 1024) throw new ImageInputError(`${label} is too large.`, 413);
  try {
    const metadata = await sharp(bytes).metadata();
    if (metadata.format !== 'png' || !metadata.width || !metadata.height)
      throw new Error('Not a PNG');
    return { bytes, metadata };
  } catch {
    throw new ImageInputError(`Invalid ${label.toLowerCase()} PNG.`);
  }
}

/** Validates a browser transparent-to-edit mask against the reference dimensions. */
async function checkSelectionMask(source: string, reference: sharp.Metadata) {
  const mask = await readPng(source, 'Mask');
  if (mask.metadata.width !== reference.width || mask.metadata.height !== reference.height)
    throw new ImageInputError('Mask dimensions must match the canvas reference.');
  if (!mask.metadata.hasAlpha) throw new ImageInputError('Mask PNG must have an alpha channel.');
  let alpha: Buffer;
  try {
    alpha = await sharp(mask.bytes).extractChannel('alpha').raw().toBuffer();
  } catch {
    throw new ImageInputError('Invalid mask PNG.');
  }
  if (!alpha.some((value) => value < 255))
    throw new ImageInputError('Mask has no selected areas to edit.');
  return { source, alpha, width: mask.metadata.width!, height: mask.metadata.height! };
}

/**
 * ComfyUI inpaint selects opaque alpha, the inverse of the browser mask. Write
 * explicit RGBA so fully selected masks also use alpha, never RGB.
 */
export async function selectionToGatewayMask(
  source: string,
  reference: sharp.Metadata,
): Promise<string> {
  const { alpha, width, height } = await checkSelectionMask(source, reference);
  const pixels = Buffer.alloc(alpha.length * 4, 255);
  for (let i = 0; i < alpha.length; i++) pixels[i * 4 + 3] = 255 - alpha[i]!;
  const inverted = await sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  return `data:image/png;base64,${inverted.toString('base64')}`;
}

const INVALID_REQUEST =
  'Enter a prompt, choose valid generation settings and bounding boxes, and provide valid canvas/mask PNG images. Flux 3 accepts up to 64 target boxes and no mask, strength or LoRAs; only GPT Image takes a GPT model and effort (Extra high and Max need GPT Image 2.5 or 2.6).';

/** Checks the images and builds the gateway request body; throws `ImageInputError`. */
async function gatewayBody(data: z.infer<typeof requestSchema>) {
  const reference = await readPng(data.referenceImage, 'Canvas reference');
  const isKrea = data.mode === 'krea2-inpaint';
  const gatewayMask =
    data.mask === undefined
      ? undefined
      : isKrea
        ? await selectionToGatewayMask(data.mask, reference.metadata)
        : (await checkSelectionMask(data.mask, reference.metadata)).source;
  return {
    ...(isKrea
      ? {
          provider: 'comfyui',
          model: 'krea2-inpaint',
          strength: data.strength ?? 90,
          ...(data.loras !== undefined ? { loras: data.loras } : {}),
        }
      : data.mode === 'flux-3'
        ? {
            provider: 'bfl',
            model: 'flux-3-image',
            resolution: '1k',
            aspectRatio: 'auto',
            grounding: false,
            safetyTolerance: 4,
            ...(data.boundingBoxes !== undefined ? { boundingBoxes: data.boundingBoxes } : {}),
          }
        : {
            provider: 'openai',
            model: data.gptModel ?? DEFAULT_GPT_IMAGE_MODEL,
            quality: data.gptQuality ?? DEFAULT_GPT_IMAGE_EFFORT,
            size: gptEditSize(reference.metadata.width!, reference.metadata.height!),
          }),
    prompt: data.prompt,
    n: 1,
    referenceImages: [data.referenceImage],
    ...(gatewayMask !== undefined
      ? { mask: gatewayMask, ...(isKrea ? { maskChannel: 'alpha', feather: 0 } : {}) }
      : {}),
  };
}

export function registerImageGeneration(
  app: Express,
  dependencies = { downloadImage: downloadHostedImage },
): void {
  app.get('/api/images/loras', (_req, res) =>
    proxyCatalog(
      res,
      '/v1/images/loras?provider=comfyui&model=krea2-inpaint',
      loraCatalog('krea2-inpaint', 'krea2'),
      'LoRA list',
    ),
  );
  /**
   * Krea 2 Inpaint through the gateway's streaming route: the same request as
   * `/api/images/generate`, answered with NDJSON `partial` step previews of the
   * (right/bottom padded) frame, then `done` or `error`. Closing the browser
   * request closes the gateway stream, which cancels the ComfyUI job.
   */
  app.post('/api/images/generate/stream', express.json({ limit: '70mb' }), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.mode !== 'krea2-inpaint')
      return res.status(400).json({
        error: parsed.success ? 'Only Krea 2 Inpaint streams previews.' : INVALID_REQUEST,
      });
    const abort = abortOnClose(res);
    let body: Awaited<ReturnType<typeof gatewayBody>>;
    try {
      body = await gatewayBody(parsed.data);
    } catch (error) {
      if (error instanceof ImageInputError)
        return res.status(error.status).json({ error: error.message });
      return res.status(400).json({ error: INVALID_REQUEST });
    }
    await streamGatewayImage(res, body, abort, 360_000, 'Image generation');
  });
  app.post('/api/images/generate', express.json({ limit: '70mb' }), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: INVALID_REQUEST });

    try {
      const isFlux = parsed.data.mode === 'flux-3';
      const body = await gatewayBody(parsed.data);
      // High GPT efforts can run long, and a dropped GPT request is still billed.
      const signal = AbortSignal.timeout(
        isFlux ? 960_000 : parsed.data.mode === 'gpt-image-2' ? 660_000 : 360_000,
      );
      const gateway = await fetch(new URL('/v1/images/generate', gatewayUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      const payload: unknown = await gateway.json();
      if (!gateway.ok) {
        const message = z.object({ error: z.string() }).safeParse(payload);
        return res
          .status(502)
          .json({ error: message.success ? message.data.error : 'Image gateway failed.' });
      }
      const result = z
        .object({
          images: z
            .array(
              z.object({
                mimeType: z.string().optional(),
                base64: z.string().optional(),
                url: z.string().optional(),
              }),
            )
            .min(1),
        })
        .safeParse(payload);
      let image = result.success ? result.data.images[0] : undefined;
      if (isFlux && !image?.base64 && image?.url)
        image = await dependencies.downloadImage(image.url, signal);
      if (
        !image?.base64 ||
        !image.mimeType ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)
      ) {
        return res.status(502).json({ error: 'Image gateway returned no usable image.' });
      }
      res.json({ image: `data:${image.mimeType};base64,${image.base64}` });
    } catch (error) {
      if (error instanceof ImageInputError)
        return res.status(error.status).json({ error: error.message });
      const message = error instanceof Error ? error.message : 'Image generation failed.';
      res.status(502).json({ error: message });
    }
  });
}
