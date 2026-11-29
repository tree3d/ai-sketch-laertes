import type { Response as ExpressResponse } from 'express';
import { z } from 'zod';
import { GATEWAY_URL } from '@ai-sketch/shared/ports';

export const gatewayUrl = process.env.SKETCH_IMAGE_GATEWAY_URL ?? GATEWAY_URL;

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

type ImageStreamEvent =
  | { type: 'partial'; image: string }
  | { type: 'done'; image: string }
  | { type: 'error'; error: string };

/** Splits a gateway SSE body into `{ event, data }` records. */
export async function* sseEvents(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const record = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of record.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      yield { event, data: data.join('\n') };
    }
  }
}

export function imageFromEvent(data: string, final: boolean): string | undefined {
  try {
    const payload: unknown = JSON.parse(data);
    const image = final
      ? z
          .object({
            images: z.array(z.object({ mimeType: z.string(), base64: z.string() })).min(1),
          })
          .parse(payload).images[0]!
      : z.object({ mimeType: z.string(), base64: z.string().min(1) }).parse(payload);
    return IMAGE_TYPES.includes(image.mimeType)
      ? `data:${image.mimeType};base64,${image.base64}`
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Relays a gateway image SSE stream as NDJSON: `partial` previews, then `done` or
 * `error`. Ends the response and aborts the gateway request when finished.
 */
export async function relayImageStream(
  res: ExpressResponse,
  body: ReadableStream<Uint8Array>,
  abort: AbortController,
  label: string,
): Promise<void> {
  res.status(200);
  res.setHeader('content-type', 'application/x-ndjson');
  res.setHeader('cache-control', 'no-store');
  res.flushHeaders();
  const send = (event: ImageStreamEvent) => res.write(`${JSON.stringify(event)}\n`);
  let finished = false;
  try {
    for await (const { event, data } of sseEvents(body)) {
      if (event === 'partial') {
        const image = imageFromEvent(data, false);
        if (image) send({ type: 'partial', image });
      } else if (event === 'done') {
        const image = imageFromEvent(data, true);
        send(
          image
            ? { type: 'done', image }
            : { type: 'error', error: 'Image gateway returned no usable image.' },
        );
        finished = true;
        break;
      } else if (event === 'error' || event === 'cancelled') {
        send({
          type: 'error',
          error: event === 'error' ? data || `${label} failed.` : `${label} was cancelled.`,
        });
        finished = true;
        break;
      }
    }
    if (!finished && !abort.signal.aborted)
      send({ type: 'error', error: 'The gateway stream ended without a result.' });
  } catch (error) {
    if (!abort.signal.aborted)
      send({ type: 'error', error: error instanceof Error ? error.message : `${label} failed.` });
  } finally {
    abort.abort();
    res.end();
  }
}

/** An abort controller that fires when the browser closes its request. */
export function abortOnClose(res: ExpressResponse): AbortController {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  return abort;
}

/**
 * Posts `body` to the gateway's streaming image route and relays the answer with
 * `relayImageStream`. An unreachable gateway, or an answer that is not an event stream,
 * becomes a 502 carrying the gateway's own error message when it sent one. Nothing is
 * answered once the browser has closed the request (`abort`).
 */
export async function streamGatewayImage(
  res: ExpressResponse,
  body: unknown,
  abort: AbortController,
  timeoutMs: number,
  label: string,
): Promise<void> {
  let gateway: Response;
  try {
    gateway = await fetch(new URL('/v1/images/generate/stream', gatewayUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]),
    });
  } catch (error) {
    if (abort.signal.aborted) return;
    res
      .status(502)
      .json({ error: error instanceof Error ? error.message : 'Image gateway is unavailable.' });
    return;
  }
  if (
    !gateway.ok ||
    !gateway.body ||
    !gateway.headers.get('content-type')?.includes('text/event-stream')
  ) {
    const payload: unknown = await gateway.json().catch(() => undefined);
    const message = z.object({ error: z.string() }).safeParse(payload);
    res.status(502).json({
      error: message.success ? message.data.error : 'The gateway image stream is unavailable.',
    });
    return;
  }
  await relayImageStream(res, gateway.body, abort, label);
}
