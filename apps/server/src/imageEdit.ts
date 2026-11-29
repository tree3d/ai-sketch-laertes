import type { Express } from 'express';
import express from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import {
  ImageInputError,
  loraStack,
  pngDataUri,
  readPng,
  selectionToGatewayMask,
} from './imageGeneration.js';
import { abortOnClose, streamGatewayImage } from './gatewayStream.js';
import { checkpointName, LOCAL_CHECKPOINT_TYPES, registerModelCatalogs } from './catalogs.js';

/** The gateway's local instruction-edit pipelines and their model folder family. */
const EDIT_MODELS = { 'qwen21-edit': 'qwen21', 'flux3-klein-edit': 'klein' } as const;
type EditModel = keyof typeof EDIT_MODELS;
const modelSchema = z.enum(Object.keys(EDIT_MODELS) as [EditModel, ...EditModel[]]);
/**
 * The Klein graph always loads these technique adapters itself and rejects them in `loras`,
 * so the catalog leaves them out.
 */
const KLEIN_BUILT_IN_LORAS = [
  'klein/edit/lenovo_flux_klein9b.safetensors',
  'klein/edit/flux2-klein-9b-consistency-v2.safetensors',
];
const builtIn = (name: string) =>
  KLEIN_BUILT_IN_LORAS.includes(name.replace(/\\/g, '/').toLowerCase());

/** The optional second reference: a PNG or JPEG from the device. */
const referenceDataUri = z.string().regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/);
const requestSchema = z
  .object({
    model: modelSchema,
    prompt: z.string().trim().min(1).max(4000),
    referenceImage: pngDataUri,
    secondImage: referenceDataUri.optional(),
    mask: pngDataUri.optional(),
    seed: z.number().int().min(0).max(4_294_967_295),
    checkpoint: checkpointName(LOCAL_CHECKPOINT_TYPES).optional(),
    loras: z.unknown().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.loras === undefined ||
      (loraStack(EDIT_MODELS[input.model]).safeParse(input.loras).success &&
        !(input.loras as { name: string }[]).some(({ name }) => builtIn(name))),
  );

async function checkSecondImage(source: string) {
  const bytes = Buffer.from(source.split(',')[1]!, 'base64');
  if (bytes.length > 25 * 1024 * 1024)
    throw new ImageInputError('Reference image is too large.', 413);
  try {
    const { format, width, height } = await sharp(bytes).metadata();
    if ((format !== 'png' && format !== 'jpeg') || !width || !height) throw new Error();
  } catch {
    throw new ImageInputError('Invalid reference image.');
  }
}

/**
 * Local instruction edits of the canvas (Qwen Image 2.1 Edit or Flux 3 Klein) through the
 * gateway's streaming route, relayed as NDJSON previews then the final image. An optional
 * browser selection mask (transparent = edit) is inverted for the gateway, which keeps
 * every unselected pixel at feather 0; the app stitches its own feather.
 */
export function registerImageEdit(app: Express): void {
  registerModelCatalogs(app, 'edit', EDIT_MODELS, builtIn);
  app.post('/api/edit/generate', express.json({ limit: '100mb' }), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({
        error:
          'Enter a prompt and choose a valid model, seed, checkpoint and LoRAs, with valid canvas, reference and mask images.',
      });
    const { model, referenceImage, secondImage, mask, loras, ...fields } = parsed.data;
    let gatewayMask: string | undefined;
    try {
      const reference = await readPng(referenceImage, 'Canvas reference');
      if (mask !== undefined) gatewayMask = await selectionToGatewayMask(mask, reference.metadata);
      if (secondImage !== undefined) await checkSecondImage(secondImage);
    } catch (error) {
      if (error instanceof ImageInputError)
        return res.status(error.status).json({ error: error.message });
      return res.status(400).json({ error: 'Invalid canvas, reference or mask image.' });
    }
    const body = {
      provider: 'comfyui',
      model,
      n: 1,
      ...fields,
      referenceImages: secondImage ? [referenceImage, secondImage] : [referenceImage],
      ...(Array.isArray(loras) && loras.length ? { loras } : {}),
      ...(gatewayMask ? { mask: gatewayMask, maskChannel: 'alpha', feather: 0 } : {}),
    };
    // The gateway waits up to 10 minutes per local image.
    await streamGatewayImage(res, body, abortOnClose(res), 660_000, 'Image edit');
  });
}
