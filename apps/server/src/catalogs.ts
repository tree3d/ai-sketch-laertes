import type { Express, Response as ExpressResponse } from 'express';
import { z } from 'zod';
import { gatewayUrl } from './gatewayStream.js';
import { loraName, relativeModelName } from './imageGeneration.js';

/** Checkpoint file types of the local text-to-image and edit pipelines (Krea2 has GGUF too). */
export const LOCAL_CHECKPOINT_TYPES = ['.safetensors', '.gguf'];

/** A relative ComfyUI checkpoint filename; the gateway checks it against its live catalog. */
export const checkpointName = (extensions: string[]) =>
  z
    .string()
    .min(1)
    .refine((name) => relativeModelName(name, extensions));

const catalogBase = (model: string, family: string) => ({
  supported: z.literal(true),
  provider: z.literal('comfyui'),
  model: z.literal(model),
  modelFamily: z.literal(family),
});
/** The gateway's installed checkpoints for one ComfyUI model. */
export const checkpointCatalog = (model: string, family: string, extensions: string[]) =>
  z.object({ ...catalogBase(model, family), checkpoints: z.array(checkpointName(extensions)) });
/** The gateway's installed LoRAs for one ComfyUI model, from its family folder. */
export const loraCatalog = (model: string, family: string) =>
  z.object({ ...catalogBase(model, family), loras: z.array(loraName(family)) });

/** Read-only no-store proxy of a gateway catalog, validated by `schema`. */
export async function proxyCatalog(
  res: ExpressResponse,
  path: string,
  schema: z.ZodType,
  label: string,
): Promise<void> {
  res.setHeader('cache-control', 'no-store');
  const title = label[0]!.toUpperCase() + label.slice(1);
  try {
    const gateway = await fetch(new URL(path, gatewayUrl), {
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    });
    if (!gateway.headers.get('content-type')?.includes('application/json')) {
      res
        .status(502)
        .json({ error: `The gateway ${label} is unavailable. Restart the updated gateway.` });
      return;
    }
    const payload: unknown = await gateway.json();
    if (!gateway.ok) {
      const message = z.object({ error: z.string() }).safeParse(payload);
      res
        .status(502)
        .json({ error: message.success ? message.data.error : `${title} is unavailable.` });
      return;
    }
    const catalog = schema.safeParse(payload);
    if (!catalog.success) {
      res.status(502).json({ error: `Image gateway returned an invalid ${label}.` });
      return;
    }
    res.json(catalog.data);
  } catch (error) {
    res
      .status(502)
      .json({ error: error instanceof Error ? error.message : `${title} is unavailable.` });
  }
}

/**
 * `GET /api/<prefix>/checkpoints?model=` and `/loras?model=`: read-only proxies of the gateway
 * catalogs of the ComfyUI models in `families` (model → folder family). `hideLora` leaves out
 * LoRAs the browser must not offer.
 */
export function registerModelCatalogs<M extends string>(
  app: Express,
  prefix: string,
  families: Record<M, string>,
  hideLora: (name: string) => boolean = () => false,
): void {
  const modelSchema = z.enum(Object.keys(families) as [M, ...M[]]);
  const catalogs = {
    checkpoints: (model: M) => checkpointCatalog(model, families[model], LOCAL_CHECKPOINT_TYPES),
    loras: (model: M) =>
      loraCatalog(model, families[model]).transform((catalog) => ({
        ...catalog,
        loras: catalog.loras.filter((name) => !hideLora(name)),
      })),
  };
  const labels = { checkpoints: 'checkpoint list', loras: 'LoRA list' };
  for (const kind of ['checkpoints', 'loras'] as const)
    app.get(`/api/${prefix}/${kind}`, (req, res) => {
      const model = modelSchema.safeParse(req.query.model);
      if (!model.success) return void res.status(400).json({ error: 'Unknown model.' });
      return proxyCatalog(
        res,
        `/v1/images/${kind}?provider=comfyui&model=${model.data}`,
        catalogs[kind](model.data),
        labels[kind],
      );
    });
}
