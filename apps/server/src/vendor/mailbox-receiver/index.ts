import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export interface Attachment {
  sha256: string;
  size: number;
  mime: string;
  name?: string;
  meta?: Record<string, unknown>;
  url: string;
  localPath?: string;
}
export interface Message {
  id: string;
  recipient: string;
  body: string;
  kind?: string;
  payload?: Record<string, unknown>;
  attachments?: Attachment[];
  attempt?: number;
  leaseExpiresAt?: string;
  [key: string]: unknown;
}
export interface VerifiedFile extends Attachment {
  path: string;
  verified: true;
}
export interface ReceiverOptions {
  baseUrl?: string;
  name: string;
  dataDir?: string;
  concurrency?: number;
  description?: string;
  handlers: Record<string, (message: Message, files: VerifiedFile[]) => Promise<void> | void>;
  onUnknownKind?: 'ack' | 'nack';
  log?: (message: string) => void;
}
export interface RecipientState {
  name: string;
  status: 'live' | 'offline';
  lastSeenAt: string;
}
export interface AppEntry extends RecipientState {
  connected: boolean;
  handles: string[];
  description?: string;
}
export interface SendInput {
  to?: string;
  topic?: string;
  body: string;
  kind?: string;
  payload?: Record<string, unknown>;
  attachments?: unknown[];
  dedupe_key?: string;
  reply_to?: string;
  priority?: string;
  requireLive?: boolean;
  require_live?: boolean;
}
export interface SendResult {
  message_id: string;
  delivered_to: number;
  warnings: string[];
  messageIds?: string[];
  recipient?: RecipientState;
}
export class RecipientNotLiveError extends Error {
  readonly code = 'RECIPIENT_NOT_LIVE';
  constructor(
    message: string,
    readonly recipient: RecipientState,
  ) {
    super(message);
    this.name = 'RecipientNotLiveError';
  }
}
export class KindNotHandledError extends Error {
  readonly code = 'KIND_NOT_HANDLED';
  constructor(
    message: string,
    readonly handles: string[],
  ) {
    super(message);
    this.name = 'KindNotHandledError';
  }
}
export class InvalidAppRecipientError extends Error {
  readonly code = 'INVALID_APP_RECIPIENT';
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAppRecipientError';
  }
}
class DeliveryError extends Error {
  constructor(
    readonly reason: 'fetch_failed' | 'checksum_mismatch',
    message: string,
  ) {
    super(message);
  }
}
const hashPattern = /^[a-f0-9]{64}$/;
const retention = 48 * 3600_000;
const extensions: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glb': 'model/gltf-binary',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
};

export function createReceiver(options: ReceiverOptions) {
  const baseUrl = (options.baseUrl ?? process.env.MAILBOX_URL ?? 'http://127.0.0.1:3000').replace(
    /\/$/,
    '',
  );
  const dataDir = path.resolve(options.dataDir ?? './.mailbox-receiver');
  const concurrency = options.concurrency ?? 1;
  if (!options.name || !Number.isInteger(concurrency) || concurrency < 1)
    throw new Error('A stable name and positive integer concurrency are required');
  const log = options.log ?? console.error;
  const processed = new Map<string, number>(),
    downloads = new Map<string, Promise<VerifiedFile>>(),
    handling = new Map<string, Promise<void>>();
  let token = '',
    stopping = true,
    workers: Promise<void>[] = [],
    registering: Promise<void> | undefined;
  let started = false,
    stopTask: Promise<void> | undefined;
  let persistQueue = Promise.resolve();
  const polls = new Set<AbortController>();
  const processedFile = path.join(dataDir, 'processed-ids.json');
  async function register() {
    if (registering) return registering;
    registering = (async () => {
      const response = await fetch(`${baseUrl}/mailbox/agents`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: options.name,
          role: 'app',
          delivery_mode: 'lease',
          handles: Object.keys(options.handlers),
          description: options.description,
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) throw new Error(`Mailbox registration HTTP ${response.status}`);
      token = ((await response.json()) as { token: string }).token;
      if (!token) throw new Error('Mailbox returned no token');
    })().finally(() => {
      registering = undefined;
    });
    return registering;
  }
  async function authenticated(
    url: string,
    init: RequestInit = {},
    source?: () => BodyInit,
  ): Promise<Response> {
    const target = new URL(url, `${baseUrl}/`);
    if (target.origin !== new URL(baseUrl).origin)
      throw new Error('Attachment URL is not on the configured gateway');
    if (!token) await register();
    for (let attempt = 0; attempt < 2; attempt++) {
      const usedToken = token;
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${usedToken}`);
      const response = await fetch(target, {
        ...init,
        ...(source ? { body: source(), duplex: 'half' } : {}),
        headers,
        redirect: 'error',
        signal: init.signal ?? AbortSignal.timeout(35000),
      } as RequestInit);
      if (response.status !== 401) return response;
      await response.body?.cancel();
      if (token === usedToken) await register();
    }
    throw new Error('Mailbox authorization failed after re-registration');
  }
  async function json(route: string, body: unknown) {
    const response = await authenticated(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 2000);
      let error:
        | { code?: string; message: string; recipient: RecipientState; handles: string[] }
        | undefined;
      try {
        error = JSON.parse(text);
      } catch {}
      if (error?.code === 'RECIPIENT_NOT_LIVE')
        throw new RecipientNotLiveError(error.message, error.recipient);
      if (error?.code === 'KIND_NOT_HANDLED')
        throw new KindNotHandledError(error.message, error.handles);
      if (error?.code === 'INVALID_APP_RECIPIENT')
        throw new InvalidAppRecipientError(error.message);
      throw new Error(`Mailbox ${route} HTTP ${response.status}: ${text}`);
    }
    return response.json();
  }
  async function persist() {
    persistQueue = persistQueue
      .catch(() => {})
      .then(async () => {
        const now = Date.now();
        for (const [id, time] of processed) if (now - time > retention) processed.delete(id);
        const tmp = `${processedFile}.${randomUUID()}.tmp`;
        const file = await open(tmp, 'wx', 0o600);
        try {
          await file.writeFile(JSON.stringify(Object.fromEntries(processed)));
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(tmp, processedFile);
      });
    return persistQueue;
  }
  async function verify(filename: string, attachment: Attachment) {
    const info = await stat(filename);
    if (info.size !== attachment.size)
      throw new DeliveryError('checksum_mismatch', 'Attachment size mismatch');
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(filename)) hash.update(bytes);
    if (hash.digest('hex') !== attachment.sha256)
      throw new DeliveryError('checksum_mismatch', 'Attachment SHA-256 mismatch');
  }
  async function fetchFile(a: Attachment): Promise<VerifiedFile> {
    if (!hashPattern.test(a.sha256) || !Number.isSafeInteger(a.size) || a.size < 0)
      throw new DeliveryError('fetch_failed', 'Invalid attachment metadata');
    if (a.localPath) {
      let readable = false;
      try {
        const f = await open(a.localPath, 'r');
        const s = await f.stat();
        await f.close();
        readable = s.isFile() && s.size === a.size;
      } catch {}
      if (readable) {
        await verify(a.localPath, a);
        return { ...a, path: a.localPath, verified: true };
      }
    }
    const folder = path.join(dataDir, 'downloads');
    await mkdir(folder, { recursive: true });
    const destination = path.join(folder, a.sha256),
      partial = `${destination}.part`;
    try {
      await verify(destination, a);
      return { ...a, path: destination, verified: true };
    } catch {
      await rm(destination, { force: true });
    }
    let offset = await stat(partial)
      .then((s) => s.size)
      .catch(() => 0);
    if (offset > a.size) {
      await rm(partial, { force: true });
      offset = 0;
    }
    if (
      offset !== a.size ||
      !(await stat(partial)
        .then(() => true)
        .catch(() => false))
    ) {
      const response = await authenticated(a.url, {
        headers: offset ? { Range: `bytes=${offset}-`, 'If-Range': `"${a.sha256}"` } : {},
      });
      if (!response.ok || !response.body)
        throw new DeliveryError('fetch_failed', `Blob download HTTP ${response.status}`);
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
          response.headers.get('Content-Range') ?? '',
        );
        if (!range || Number(range[1]) !== offset || Number(range[3]) !== a.size) {
          await response.body.cancel();
          throw new DeliveryError('fetch_failed', 'Invalid resumed range');
        }
      } else offset = 0;
      const file = await open(partial, offset ? 'a' : 'w', 0o600);
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          offset += chunk.byteLength;
          if (offset > a.size)
            throw new DeliveryError('checksum_mismatch', 'Download exceeds declared size');
          await file.writeFile(chunk);
        }
      } catch (error) {
        if (error instanceof DeliveryError) {
          await file.close();
          await rm(partial, { force: true });
        }
        throw error;
      } finally {
        await file.close().catch(() => {});
      }
    }
    try {
      await verify(partial, a);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    await rename(partial, destination);
    return { ...a, path: destination, verified: true };
  }
  async function attachment(a: Attachment): Promise<VerifiedFile> {
    const ongoing = downloads.get(a.sha256);
    if (ongoing) return ongoing;
    const task = fetchFile(a).finally(() => downloads.delete(a.sha256));
    downloads.set(a.sha256, task);
    return task;
  }
  async function nack(msg: Message, reason: string, retry: boolean, detail?: string) {
    await json('/mailbox/nack', {
      message_ids: [msg.id],
      reason,
      retry,
      ...(detail ? { detail: detail.slice(0, 2000) } : {}),
    });
  }
  async function handle(msg: Message) {
    if (msg.recipient !== options.name) {
      await nack(msg, 'wrong_recipient', false);
      return;
    }
    if (processed.has(msg.id) && Date.now() - processed.get(msg.id)! < retention) {
      await persist();
      await json('/mailbox/ack', { message_ids: [msg.id] });
      return;
    }
    let files: VerifiedFile[];
    try {
      files = [];
      for (const a of msg.attachments ?? []) files.push(await attachment(a));
    } catch (error) {
      await nack(
        msg,
        error instanceof DeliveryError ? error.reason : 'fetch_failed',
        true,
        String(error),
      );
      return;
    }
    const handler = options.handlers[msg.kind ?? ''];
    if (!handler) {
      log(`Mailbox unknown kind ${msg.kind ?? '(absent)'}: ${msg.id}`);
      if (options.onUnknownKind === 'nack') {
        await nack(msg, 'unsupported_kind', false);
        return;
      }
    } else {
      try {
        await handler(msg, files);
      } catch (error) {
        await nack(msg, 'handler_error', true, String(error));
        return;
      }
    }
    processed.set(msg.id, Date.now());
    await persist(); // Store success durably before acknowledging, including unknown kinds.
    await json('/mailbox/ack', { message_ids: [msg.id] });
  }
  async function handleOnce(msg: Message) {
    const existing = handling.get(msg.id);
    if (existing) {
      await existing;
      return;
    }
    const task = handle(msg).finally(() => handling.delete(msg.id));
    handling.set(msg.id, task);
    await task;
  }
  async function heartbeatLoop() {
    const controller = new AbortController();
    polls.add(controller);
    try {
      while (!stopping) {
        try {
          const response = await authenticated('/mailbox/messages?wait_ms=20000&max=0', {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(24000)]),
          });
          await response.body?.cancel();
          if (!response.ok) throw new Error(`Heartbeat HTTP ${response.status}`);
        } catch (error) {
          if (stopping) break;
          log(`Mailbox heartbeat error: ${String(error)}`);
          await sleep(500, undefined, { signal: controller.signal }).catch(() => {});
        }
      }
    } finally {
      polls.delete(controller);
    }
  }
  // Must exceed the gateway long-poll (wait_ms=25000) so an idle poll's empty reply wins the race against our abort.
  const POLL_ABORT_MS = 35000;
  async function loop() {
    let failures = 0;
    while (!stopping) {
      const controller = new AbortController();
      polls.add(controller);
      try {
        const response = await authenticated('/mailbox/messages?wait_ms=25000&max=1', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(POLL_ABORT_MS)]),
        });
        if (!response.ok) throw new Error(`Mailbox poll HTTP ${response.status}`);
        const result = (await response.json()) as { messages: Message[] };
        polls.delete(controller);
        failures = 0;
        for (const msg of result.messages) {
          if (stopping) break;
          await handleOnce(msg);
        }
      } catch (error) {
        if (stopping) break;
        // A client-side poll timeout is not a failure: the gateway just had nothing to deliver. Re-poll at once.
        if (error instanceof Error && error.name === 'TimeoutError') {
          failures = 0;
          continue;
        }
        log(`Mailbox receiver error: ${String(error)}`);
        const wait = Math.min(
          20000,
          500 * 2 ** Math.min(++failures, 6) * (0.75 + Math.random() * 0.5),
        );
        await sleep(wait, undefined, { signal: controller.signal }).catch(() => {});
      } finally {
        polls.delete(controller);
      }
    }
  }
  function requireStarted() {
    if (!started) throw new Error('Start the receiver before sending or listing apps');
  }
  const signalStop = () => {
    void receiver.stop().catch((error) => log(`Mailbox stop error: ${String(error)}`));
  };
  const receiver = {
    async start() {
      if (!stopping) return;
      await mkdir(dataDir, { recursive: true });
      try {
        const saved: Record<string, number> = JSON.parse(await readFile(processedFile, 'utf8'));
        for (const [id, time] of Object.entries(saved))
          if (Number.isFinite(time) && Date.now() - time < retention) processed.set(id, time);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await register();
      stopping = false;
      started = true;
      stopTask = undefined;
      process.on('SIGINT', signalStop);
      process.on('SIGTERM', signalStop);
      workers = [...Array.from({ length: concurrency }, loop), heartbeatLoop()];
    },
    async stop() {
      if (stopTask) return stopTask;
      if (!started) return;
      stopTask = (async () => {
        stopping = true;
        for (const controller of polls) controller.abort();
        try {
          await Promise.all(workers);
          await persistQueue;
        } finally {
          try {
            await json('/mailbox/agents/offline', {});
          } finally {
            started = false;
            process.removeListener('SIGINT', signalStop);
            process.removeListener('SIGTERM', signalStop);
          }
        }
      })();
      return stopTask;
    },
    async send(input: SendInput): Promise<SendResult> {
      requireStarted();
      const { requireLive, ...envelope } = input;
      return json('/mailbox/messages', {
        ...envelope,
        ...(requireLive !== undefined ? { require_live: requireLive } : {}),
      }) as Promise<SendResult>;
    },
    async sendMessage(input: SendInput): Promise<SendResult> {
      return receiver.send(input);
    },
    async listApps(filters: { kind?: string; liveOnly?: boolean } = {}): Promise<AppEntry[]> {
      requireStarted();
      const query = new URLSearchParams();
      if (filters.kind) query.set('kind', filters.kind);
      if (filters.liveOnly) query.set('status', 'live');
      const response = await authenticated(`/mailbox/apps?${query}`);
      if (!response.ok) throw new Error(`Mailbox apps HTTP ${response.status}`);
      return ((await response.json()) as { apps: AppEntry[] }).apps;
    },
    async uploadBlob(pathOrBuffer: string | Buffer, mime?: string) {
      requireStarted();
      mime ??=
        typeof pathOrBuffer === 'string'
          ? (extensions[path.extname(pathOrBuffer).toLowerCase()] ?? 'application/octet-stream')
          : 'application/octet-stream';
      const response = await authenticated(
        '/mailbox/blobs',
        { method: 'POST', headers: { 'Content-Type': mime } },
        () =>
          (typeof pathOrBuffer === 'string'
            ? createReadStream(pathOrBuffer)
            : pathOrBuffer) as unknown as BodyInit,
      );
      if (!response.ok) throw new Error(`Mailbox upload HTTP ${response.status}`);
      return response.json() as Promise<{
        sha256: string;
        size: number;
        mime: string;
        existed: boolean;
      }>;
    },
  };
  return receiver;
}
