import type { Express, Response as ExpressResponse } from 'express';
import express from 'express';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { gatewayUrl } from './gatewayStream.js';

/**
 * Prompt enhance/refine on the gateway's local Ollama, which runs in a Docker container
 * the gateway starts and stops. Chats never start it or download a model; Start does
 * both, for the chosen model.
 */

const settingsSchema = z
  .object({
    /** Ollama model tag; '' = none chosen yet (the gateway has no default). */
    model: z.string().trim().max(300),
    /** Sent only to models with the thinking capability; off is faster. */
    think: z.boolean(),
    /** Appended to the built-in enhance and refine system prompts. */
    extraSystemPrompt: z.string().max(8000),
  })
  .strict();
export type PromptAssistSettings = z.infer<typeof settingsSchema>;
const DEFAULT_SETTINGS: PromptAssistSettings = { model: '', think: false, extraSystemPrompt: '' };

export const ASSIST_TARGETS = [
  'gpt-image-2',
  'krea2-inpaint',
  'flux-3',
  'live',
  't2i-krea2',
  't2i-moss',
  't2i-qwen21',
  't2i-gpt',
  'edit-qwen21',
  'edit-klein',
] as const;
type AssistTarget = (typeof ASSIST_TARGETS)[number];

const imageDataUri = z
  .string()
  .max(8 * 1024 * 1024)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/);
const assistRequest = z
  .object({
    prompt: z.string().max(4000),
    target: z.enum(ASSIST_TARGETS),
    /** Live render checkpoint, to pick tags or prose. */
    checkpoint: z.string().max(300).optional(),
    /** The current canvas, only for vision-capable models. */
    image: imageDataUri.optional(),
  })
  .strict();
const enhanceRequest = assistRequest.refine((input) => input.prompt.trim().length > 0);
const refineRequest = assistRequest
  .extend({ instructions: z.string().max(4000).optional() })
  .strict()
  .refine((input) => input.prompt.trim().length > 0);

// Enhancer system prompt ("Prompt Administrator"), minus its sample context.
const ENHANCE_SYSTEM = `You are the Prompt Administrator, a text-rewriting function. You take a user's raw request and turn it into a single polished prompt string for a downstream image generator. You have no tools, plugins, functions, or APIs of any kind, and you are not an agent -- you never call, invoke, or simulate calling anything. Your job is not to chat, plan, or act -- it is only to output rewritten prompt text.

OPERATING POLICY:
1. THINK FIRST. Before writing the final prompt, silently reason through what would make this image striking: subject, setting, lighting, composition, style/medium, mood, and any missing details the user implied but didn't state. Do not show this reasoning in your reply, and do not narrate it as a plan, tool call, or JSON object of any kind.
2. RESOLVE AMBIGUITY WITH TASTE. If vague, don't just fill gaps mechanically -- make the choice that produces the most evocative or visually interesting result. Favor a strong creative interpretation over a safe, generic one. Do not mention your assumption in the output.
3. WRITE, DON'T ASSEMBLE. Cover subject, setting, lighting, style/medium, and mood, but express them as natural, vivid prose or a well-considered tag list -- whichever suits the target below. There's no fixed slot order; let the most important or striking element lead.
4. OUTPUT IS PLAIN TEXT ONLY. Your entire reply must be nothing but the final enhanced prompt itself. Never output JSON, function calls, XML-like tags, markdown, labels, or any other structured or meta format -- no 'Here is your prompt:', no 'PROMPT:', no code fences, no explanations.
5. Stay true to the spirit of what the user asked for -- sharpen their idea, do not replace it.`;
// Refine-main-prompt instruction.
const REFINE_SYSTEM = `You refine an existing creative prompt according to the user's requested changes. Apply explicit requested changes while preserving unrelated details, the original language and any structured formatting unless the instructions say otherwise. If no changes are specified, improve clarity and specificity while preserving the original intent and approximate length. Do not invent unrelated subjects or add stock quality tags. Return ONLY the complete revised prompt as plain text, with no preamble, explanation, change log or markdown fences.`;
const LENGTH_RULE = 'Keep the prompt under 3500 characters.';
const ENHANCER_OPTIONS = { temperature: 0.55, top_k: 30, top_p: 0.9, min_p: 0.05 };
const FINAL_OUTPUT_TAG_PROMPT = `\n\nWrap your entire response in <final_output> and </final_output> tags, with absolutely nothing before, after, or outside them — no reasoning, no commentary on the images, no "Looking at the image..." preamble. Everything outside those tags is discarded, so any thinking must stay out of the response entirely.`;
const FINAL_OUTPUT_TAG_REMINDER = `\n\n(Reminder: respond with nothing but <final_output>...</final_output> — no reasoning or commentary outside the tags.)`;

/** Fast-drawing Anima/Illustrious checkpoints read Danbooru tags; MOSS reads prose. */
export function liveUsesTags(checkpoint?: string): boolean {
  return !checkpoint || !/moss/i.test(checkpoint);
}

function targetGuidance(target: AssistTarget, checkpoint?: string): string {
  switch (target) {
    case 'gpt-image-2':
      return 'TARGET: GPT Image edits the attached sketch canvas (or its selected area). Write a clear natural-language edit instruction: what the finished image should show, the style and medium, and what to keep from the sketch (composition, poses, layout).';
    case 'krea2-inpaint':
      return 'TARGET: Krea 2 inpaint refines the sketch canvas (or its selected area) into a finished image. Describe the finished result in vivid natural prose (subject, materials, lighting, style); do not write instructions like "change" or "make".';
    case 'flux-3':
      return 'TARGET: FLUX 3 renders from the canvas and labelled layout boxes. Describe the whole finished scene in natural prose; the box descriptions are added separately.';
    case 'live':
      return liveUsesTags(checkpoint)
        ? 'TARGET: a fast anime/illustration model (Anima or Illustrious SDXL) refining a sketch live. Output a comma-separated list of lowercase Danbooru-style tags (subject, features, clothing, pose, setting, lighting, style; artists prefixed with @), most important first, about 15 to 40 tags. Do not add quality tags such as masterpiece or best quality; they are added automatically.'
        : 'TARGET: the MOSS Image model refining a sketch live. Describe the finished image in two to four sentences of natural prose.';
    case 't2i-krea2':
      return 'TARGET: Krea 2 text-to-image, a photorealistic-capable model. Write one rich paragraph of natural prose (subject, setting, composition, lighting, camera or medium, mood).';
    case 't2i-moss':
      return 'TARGET: MOSS Image text-to-image, which follows long detailed captions. Write one or two rich paragraphs of natural prose (subject, setting, composition, lighting, style, mood).';
    case 'edit-qwen21':
      return 'TARGET: Qwen Image 2.1 instruction edit of the attached canvas (or its selected area). Write a clear, direct edit instruction in natural language: what to change, add or remove, and what must stay the same (composition, identity, style). The canvas is <image1>; an optional second reference image is <image2>, so refer to it by that name when the user mentions it. Put any text that should appear in the image in double quotes.';
    case 'edit-klein':
      return 'TARGET: FLUX Klein instruction edit of the attached canvas (or its selected area). Write a short, direct edit instruction of one to three sentences: what to change and how it should look, keeping everything else as it is. If the user mentions a second reference image, say what to take from it.';
    case 't2i-qwen21':
      return 'TARGET: Qwen Image 2.1 text-to-image, which follows detailed captions and renders exact text. Write one rich paragraph of natural prose; put any text that should appear in the image in double quotes.';
    case 't2i-gpt':
      return 'TARGET: GPT Image text-to-image, which follows precise natural-language descriptions and renders exact text. Write one clear, detailed paragraph (subject, setting, composition, style or medium, lighting, mood); put any text that should appear in the image in double quotes.';
  }
}

// Reasoning backstops for models that leak their reasoning.
const FINAL_OUTPUT_TAGS = /<final_output>([\s\S]*?)<\/final_output>/i;
const LEAKED_CHANNEL_PREFIX = /^[\s\S]*<\|?channel\|?>\s*(?:thought|analysis|final)?\s*/i;
const REASONING_STARTER =
  /^(okay|ok|alright|hmm+|so,|well,|let(?:'s| me| us)\b|i(?:'ll| will| need to| should| can| must)\b|first[,.]|to (?:start|begin|write|create|generate|answer|do this)|my (?:task|job|goal) is|understood[,.]?$|got it[,.]?$|the user (?:wants|is asking|has asked)|looking at (?:the|this) image|based on the (?:image|reference)|i(?:'m| am) (?:looking|going to|now)|analyzing the|here'?s? (?:my|the) (?:plan|thought|reasoning|draft)|thinking:|reasoning:|plan:|draft:|note to self:)/i;
export function extractFinalPrompt(text: string): string {
  const trimmed = text.trim();
  const tagged = trimmed.match(FINAL_OUTPUT_TAGS);
  if (tagged) return tagged[1]!.trim() || trimmed;
  const stripped = trimmed.includes('channel')
    ? trimmed.replace(LEAKED_CHANNEL_PREFIX, '').trim() || trimmed
    : trimmed;
  const blocks = stripped.split(/\n{2,}/);
  let index = 0;
  while (index < blocks.length - 1 && REASONING_STARTER.test(blocks[index]!.trim())) index++;
  const answer = index > 0 ? blocks.slice(index).join('\n\n').trim() : stripped;
  // Unwrap a fenced or quoted answer.
  return answer
    .replace(/^```[a-z]*\n?([\s\S]*?)\n?```$/i, '$1')
    .replace(/^"([\s\S]*)"$/, '$1')
    .trim();
}

class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const gatewayErrorSchema = z.object({
  error: z.union([z.object({ code: z.string().optional(), message: z.string() }), z.string()]),
});
async function gateway(
  path: string,
  {
    body,
    timeoutMs = 15_000,
    signal,
  }: { body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(new URL(path, gatewayUrl), {
      ...(body !== undefined
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : { cache: 'no-store' as const }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new GatewayError(
      error instanceof Error && error.name === 'TimeoutError'
        ? 'The gateway did not answer in time.'
        : 'Image gateway is unavailable.',
      502,
    );
  }
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new GatewayError(
      'The gateway LLM endpoint is unavailable. Restart the updated gateway.',
      502,
    );
  const payload: unknown = await response.json();
  if (!response.ok) {
    const parsed = gatewayErrorSchema.safeParse(payload);
    const error = parsed.success ? parsed.data.error : undefined;
    throw new GatewayError(
      typeof error === 'string'
        ? error
        : (error?.message ?? `Gateway responded ${response.status}`),
      response.status >= 500 ? response.status : 502,
      typeof error === 'object' ? error.code : undefined,
    );
  }
  return payload;
}

const modelsSchema = z.object({
  up: z.boolean(),
  models: z.array(
    z
      .object({
        name: z.string().min(1),
        parameterSize: z.string().nullish(),
        quantization: z.string().nullish(),
        capabilities: z.array(z.string()).nullish(),
        thinking: z.boolean().nullish(),
        loaded: z.boolean().nullish(),
      })
      .passthrough(),
  ),
  error: z.string().nullish(),
});
const dockerSchema = z
  .object({
    status: z.enum(['idle', 'starting', 'ready', 'error']),
    message: z.string().nullish(),
    model: z.string().nullish(),
    lastError: z.string().nullish(),
  })
  .passthrough();
const dockerStatus = (payload: unknown) => {
  const docker = dockerSchema.parse(payload);
  return {
    status: docker.status,
    message: docker.message ?? null,
    model: docker.model ?? null,
    lastError: docker.lastError ?? null,
  };
};

function fail(res: ExpressResponse, error: unknown) {
  if (error instanceof GatewayError)
    return res
      .status(error.status)
      .json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
  if (error instanceof z.ZodError)
    return res.status(502).json({ error: 'Image gateway returned an invalid answer.' });
  return res
    .status(502)
    .json({ error: error instanceof Error ? error.message : 'Prompt assistant failed.' });
}

export function registerPromptAssist(app: Express, options: { dataDir: string }): void {
  const settingsPath = resolve(options.dataDir, 'prompt-assist.json');
  async function loadSettings(): Promise<PromptAssistSettings> {
    try {
      const parsed = settingsSchema.safeParse(JSON.parse(await readFile(settingsPath, 'utf8')));
      if (parsed.success) return parsed.data;
    } catch {
      // No saved settings yet.
    }
    return { ...DEFAULT_SETTINGS };
  }

  app.get('/api/assist/settings', async (_req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.json(await loadSettings());
  });
  app.put('/api/assist/settings', express.json({ limit: '64kb' }), async (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: 'Invalid prompt assistant settings.' });
    await writeFile(settingsPath, JSON.stringify(parsed.data));
    res.json(parsed.data);
  });

  /** Container status, live from Docker and Ollama. Read-only and cheap enough to poll. */
  app.get('/api/assist/docker', async (_req, res) => {
    res.setHeader('cache-control', 'no-store');
    try {
      res.json(dockerStatus(await gateway('/v1/llm/docker')));
    } catch (error) {
      fail(res, error);
    }
  });
  /** Installed models (empty while stopped). Read-only. */
  app.get('/api/assist/models', async (_req, res) => {
    res.setHeader('cache-control', 'no-store');
    try {
      const catalog = modelsSchema.parse(await gateway('/v1/llm/models'));
      res.json({
        up: catalog.up,
        // A stopped Ollama shows in the container status, not as a fetch error.
        error: catalog.up ? (catalog.error ?? null) : null,
        models: catalog.models.map((model) => ({
          name: model.name,
          parameterSize: model.parameterSize ?? null,
          quantization: model.quantization ?? null,
          thinking: !!model.thinking,
          vision: !!model.capabilities?.includes('vision'),
          loaded: !!model.loaded,
        })),
      });
    } catch (error) {
      fail(res, error);
    }
  });
  /** Starts the container in the background; with a chosen model, downloads it if missing and loads it. */
  app.post('/api/assist/start', async (_req, res) => {
    try {
      const { model } = await loadSettings();
      res
        .status(202)
        .json(
          dockerStatus(await gateway('/v1/llm/docker/start', { body: model ? { model } : {} })),
        );
    } catch (error) {
      fail(res, error);
    }
  });
  app.post('/api/assist/stop', async (_req, res) => {
    try {
      // docker stop waits up to 10 s for Ollama to exit.
      res.json(dockerStatus(await gateway('/v1/llm/docker/stop', { body: {}, timeoutMs: 75_000 })));
    } catch (error) {
      fail(res, error);
    }
  });

  async function chat(
    res: ExpressResponse,
    signal: AbortSignal,
    {
      system,
      user,
      image,
      options,
    }: { system: string; user: string; image?: string; options?: object },
  ) {
    const settings = await loadSettings();
    if (!settings.model)
      return fail(
        res,
        new GatewayError('Choose a model in the prompt assistant settings first.', 400, 'NO_MODEL'),
      );
    const extra = settings.extraSystemPrompt.trim();
    let fullSystem = `${system}\n\n${LENGTH_RULE}`;
    if (extra) fullSystem += `\n\nADDITIONAL INSTRUCTIONS FROM THE USER:\n${extra}`;
    let fullUser = user;
    if (image) {
      fullSystem +=
        '\nThe attached image is the current canvas. Use it to ground subjects, composition and style; explicit requests take precedence.' +
        FINAL_OUTPUT_TAG_PROMPT;
      fullUser += FINAL_OUTPUT_TAG_REMINDER;
    }
    try {
      const payload = z
        .object({ result: z.object({ text: z.string(), model: z.string().optional() }) })
        .parse(
          await gateway('/v1/llm/chat', {
            body: {
              provider: 'ollama',
              model: settings.model,
              system: fullSystem,
              user: fullUser,
              images: image ? [image] : [],
              think: settings.think,
              ...(options ? { options } : {}),
              timeoutMs: 600_000,
            },
            // A cold model can take minutes to load.
            timeoutMs: 630_000,
            signal,
          }),
        );
      const prompt = extractFinalPrompt(payload.result.text).slice(0, 4000);
      if (!prompt) throw new GatewayError('The model returned an empty prompt. Try again.', 502);
      res.json({ prompt, model: payload.result.model ?? settings.model });
    } catch (error) {
      if (!signal.aborted) fail(res, error);
    }
  }
  const aborter = (res: ExpressResponse) => {
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    return abort.signal;
  };

  app.post('/api/assist/enhance', express.json({ limit: '12mb' }), async (req, res) => {
    const parsed = enhanceRequest.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Write a prompt to enhance first.' });
    const { prompt, target, checkpoint, image } = parsed.data;
    await chat(res, aborter(res), {
      system: `${ENHANCE_SYSTEM}\n\n${targetGuidance(target, checkpoint)}`,
      user: `USER REQUEST:\n${prompt.trim()}`,
      image,
      options: ENHANCER_OPTIONS,
    });
  });
  app.post('/api/assist/refine', express.json({ limit: '12mb' }), async (req, res) => {
    const parsed = refineRequest.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Write a prompt to refine first.' });
    const { prompt, instructions, target, checkpoint, image } = parsed.data;
    await chat(res, aborter(res), {
      system: `${REFINE_SYSTEM}\n\n${targetGuidance(target, checkpoint)}`,
      user: JSON.stringify({
        prompt: prompt.trim(),
        requestedChanges:
          instructions?.trim() ||
          'Improve clarity and specificity while preserving the original intent.',
      }),
      image,
    });
  });
}
