import type { Express } from 'express';
import express from 'express';
import { z } from 'zod';
import { ImageInputError, pngDataUri, readPng, selectionToGatewayMask } from './imageGeneration.js';
import { checkpointCatalog, checkpointName, proxyCatalog } from './catalogs.js';
import { abortOnClose, streamGatewayImage } from './gatewayStream.js';

const checkpointNameSchema = checkpointName(['.safetensors']);

const liveRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(4000),
    referenceImage: pngDataUri,
    mask: pngDataUri.optional(),
    strength: z.number().int().min(1).max(100),
    seed: z.number().int().min(0).max(4_294_967_295),
    checkpoint: checkpointNameSchema.optional(),
  })
  .strict();

const LIVE_MAX_PIXELS = 1536 * 1536;

/**
 * Live rendering: one local SDXL inpaint job through the gateway's streaming route.
 * Responds with NDJSON events (`partial` previews, then `done` or `error`).
 * A closed browser request aborts the gateway stream.
 */
export function registerLiveRender(app: Express): void {
  /** Read-only proxy of the gateway's installed fast-drawing checkpoints. */
  app.get('/api/live/checkpoints', (_req, res) =>
    proxyCatalog(
      res,
      '/v1/images/checkpoints?provider=comfyui&model=sdxl-inpaint',
      checkpointCatalog('sdxl-inpaint', 'sdxl', ['.safetensors']),
      'checkpoint list',
    ),
  );
  app.post('/api/live/render', express.json({ limit: '40mb' }), async (req, res) => {
    const parsed = liveRequestSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({
        error:
          'Enter a prompt and provide a valid canvas PNG, strength (1–100), seed and checkpoint name.',
      });
    const abort = abortOnClose(res);
    let gatewayMask: string | undefined;
    try {
      const reference = await readPng(parsed.data.referenceImage, 'Canvas reference');
      if (reference.metadata.width! * reference.metadata.height! > LIVE_MAX_PIXELS)
        throw new ImageInputError('Live canvas reference is too large.', 413);
      if (parsed.data.mask !== undefined)
        gatewayMask = await selectionToGatewayMask(parsed.data.mask, reference.metadata);
    } catch (error) {
      if (error instanceof ImageInputError)
        return res.status(error.status).json({ error: error.message });
      return res.status(400).json({ error: 'Invalid live render input.' });
    }

    await streamGatewayImage(
      res,
      {
        provider: 'comfyui',
        model: 'sdxl-inpaint',
        prompt: parsed.data.prompt,
        n: 1,
        strength: parsed.data.strength,
        seed: parsed.data.seed,
        ...(parsed.data.checkpoint ? { checkpoint: parsed.data.checkpoint } : {}),
        referenceImages: [parsed.data.referenceImage],
        ...(gatewayMask ? { mask: gatewayMask, maskChannel: 'alpha', feather: 0 } : {}),
      },
      abort,
      180_000,
      'Live render',
    );
  });
}
