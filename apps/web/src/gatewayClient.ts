import { reactive, ref, watch, type Ref } from 'vue';

/** The server's API passcode header, when one is set. */
export const passcodeHeader = (passcode: string): Record<string, string> =>
  passcode ? { 'x-sketch-passcode': passcode } : {};

/** A fresh 32-bit seed for the gateway's local models. */
export const randomSeed = () => Math.floor(Math.random() * 2 ** 32);

/** Events of the server's NDJSON relay of a gateway image stream. */
export type ImageStreamEvent =
  | { type: 'partial'; image: string }
  | { type: 'done'; image: string }
  | { type: 'error'; error: string };

export async function* imageStreamEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ImageStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line) yield JSON.parse(line) as ImageStreamEvent;
    }
  }
}

/**
 * POSTs `body` as JSON to one of the server's streaming image routes and resolves with the
 * final image. Each step preview goes to `onPreview`, awaited so previews arrive in order.
 * A refused request (`"<label> failed (status)"` unless the server names the error), an
 * `error` event or a stream without a result throws; `signal` aborts the request.
 */
export async function streamImage(
  url: string,
  body: unknown,
  options: {
    passcode: string;
    label: string;
    signal?: AbortSignal;
    onPreview?: (image: string) => unknown;
  },
): Promise<string> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...passcodeHeader(options.passcode) },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  if (!response.ok || !response.body) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error ?? `${options.label} failed (${response.status})`);
  }
  for await (const event of imageStreamEvents(response.body)) {
    if (event.type === 'partial') await options.onPreview?.(event.image);
    else if (event.type === 'error') throw new Error(event.error);
    else return event.image;
  }
  throw new Error('The image stream ended without a result.');
}

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** One gateway checkpoint list from the server (a read-only catalog proxy). */
export async function fetchCheckpoints(url: string, passcode: string): Promise<string[]> {
  const response = await fetch(url, { cache: 'no-store', headers: passcodeHeader(passcode) });
  const payload = (await response.json().catch(() => ({}))) as {
    checkpoints?: string[];
    error?: string;
  };
  if (!response.ok || !Array.isArray(payload.checkpoints))
    throw new Error(payload.error ?? `Checkpoint list failed (${response.status})`);
  return payload.checkpoints;
}

/**
 * Installed checkpoints per model, loaded on demand from `url(model)`. A failure is shown only
 * while its model is still selected; switching models clears it.
 */
export function useCheckpointCatalog<M extends string>(
  models: readonly M[],
  url: (model: M) => string,
  current: Ref<string>,
  passcode: Ref<string>,
) {
  const checkpoints = reactive(
    Object.fromEntries(models.map((id) => [id, [] as string[]])),
  ) as Record<M, string[]>;
  const checkpointsLoaded = reactive(Object.fromEntries(models.map((id) => [id, false]))) as Record<
    M,
    boolean
  >;
  const checkpointsLoading = ref(false);
  const checkpointsError = ref('');
  watch(current, () => (checkpointsError.value = ''));
  async function loadCheckpoints(target = current.value) {
    if (checkpointsLoading.value || !models.includes(target as M)) return;
    const model = target as M;
    checkpointsLoading.value = true;
    checkpointsError.value = '';
    try {
      checkpoints[model] = await fetchCheckpoints(url(model), passcode.value);
      checkpointsLoaded[model] = true;
    } catch (failure) {
      if (current.value === model) checkpointsError.value = message(failure);
    } finally {
      checkpointsLoading.value = false;
    }
  }
  return { checkpoints, checkpointsLoaded, checkpointsLoading, checkpointsError, loadCheckpoints };
}

/**
 * One cancellable image job at a time: `run` marks it running, turns a failure into `error`
 * and an abort into `cancelled`, and resolves with null for both.
 */
export function useImageJob() {
  const generating = ref(false);
  const error = ref('');
  const cancelled = ref(false);
  let controller: AbortController | null = null;
  async function run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    generating.value = true;
    error.value = '';
    cancelled.value = false;
    const abort = (controller = new AbortController());
    try {
      return await work(abort.signal);
    } catch (failure) {
      if (abort.signal.aborted) cancelled.value = true;
      else error.value = message(failure);
      return null;
    } finally {
      if (controller === abort) controller = null;
      generating.value = false;
    }
  }
  /** Drops the running request; the gateway cancels its ComfyUI job. */
  const cancel = () => controller?.abort();
  return { generating, error, cancelled, run, cancel };
}
