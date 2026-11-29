import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue';
import { passcodeHeader } from './gatewayClient';
import { isText, loadSaved, pick } from './persisted';

const DESTINATION_KEY = 'ai-sketch:mailbox-destination:v1';

export interface MailboxImage {
  seq: number;
  id: string;
  sender: string;
  receivedAt: string;
  title: string;
  width: number;
  height: number;
}
interface MailboxApp {
  name: string;
  status: 'live' | 'offline';
  handles: string[];
  description?: string;
}
export function useMailbox(options: {
  passcode: Ref<string>;
  canOpen: () => boolean;
  open: (image: MailboxImage, blob: Blob) => Promise<void>;
  canvas: () => Promise<{ blob: Blob; title: string }>;
}) {
  const apps = ref<MailboxApp[]>([]),
    images = ref<MailboxImage[]>([]);
  const name = ref('ai-sketch'),
    running = ref(false),
    error = ref(''),
    sending = ref(false);
  const loading = ref(false),
    opening = ref(false),
    pending = ref(0),
    receipt = ref('');
  /** The chosen recipient is remembered in this browser and chosen again whenever it is live. */
  let preferred = pick(loadSaved(DESTINATION_KEY).destination, isText(256), '');
  const destination = ref('');
  let autoPicking = false;
  watch(
    destination,
    (value) => {
      if (autoPicking || !value) return;
      preferred = value;
      try {
        localStorage.setItem(DESTINATION_KEY, JSON.stringify({ destination: value }));
      } catch {
        // Storage can be unavailable; the choice still applies this session.
      }
    },
    { flush: 'sync' },
  );
  const compatibleApps = computed(() =>
    apps.value.filter((app) => app.handles.includes('media.ready')),
  );
  let cursor = 0,
    cursorKey = '',
    timer = 0,
    disposed = false;
  const controllers = new Set<AbortController>();
  async function request(path: string, init: RequestInit = {}) {
    const controller = new AbortController();
    controllers.add(controller);
    try {
      const response = await fetch(path, {
        ...init,
        headers: {
          ...passcodeHeader(options.passcode.value),
          ...init.headers,
        },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? `Mailbox request failed (${response.status}).`);
      }
      return response;
    } finally {
      controllers.delete(controller);
    }
  }
  function remember(seq: number) {
    cursor = Math.max(cursor, seq);
    try {
      localStorage.setItem(cursorKey, String(cursor));
    } catch {
      /* Storage may be unavailable. */
    }
  }
  async function openImage(image: MailboxImage) {
    if (opening.value || !options.canOpen()) return;
    opening.value = true;
    error.value = '';
    try {
      const blob = await (await request(`/api/gallery/${encodeURIComponent(image.id)}`)).blob();
      if (disposed || !options.canOpen()) return;
      await options.open(image, blob);
      remember(image.seq);
      pending.value = 0;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Could not open the image.';
    } finally {
      opening.value = false;
    }
  }
  async function poll() {
    if (disposed) return;
    try {
      if (document.visibilityState !== 'hidden') {
        let feed = await (await request(`/api/mailbox/images?after=${cursor}`)).json();
        const key = `ai-sketch:mailbox:${feed.name}:${feed.inboxId}:cursor`;
        if (key !== cursorKey) {
          cursorKey = key;
          try {
            const saved = Number(localStorage.getItem(key));
            cursor = Number.isSafeInteger(saved) && saved >= 0 ? saved : 0;
          } catch {
            cursor = 0;
          }
          if (cursor) feed = await (await request(`/api/mailbox/images?after=${cursor}`)).json();
        }
        name.value = feed.name;
        running.value = feed.running;
        if (feed.error) error.value = feed.error;
        const fresh = (feed.images as MailboxImage[]).filter((image) => image.seq > cursor);
        pending.value = fresh.length;
        if (fresh.length && !opening.value && options.canOpen()) await openImage(fresh.at(-1)!);
      }
    } catch (cause) {
      if (!disposed) {
        running.value = false;
        error.value = cause instanceof Error ? cause.message : 'Mailbox unavailable.';
      }
    } finally {
      if (!disposed) timer = window.setTimeout(() => void poll(), 2500);
    }
  }
  async function refresh() {
    if (loading.value) return;
    loading.value = true;
    error.value = '';
    receipt.value = '';
    try {
      const [directory, inbox] = await Promise.all([
        request('/api/mailbox/apps').then((response) => response.json()),
        request('/api/mailbox/images').then((response) => response.json()),
      ]);
      apps.value = directory.apps;
      name.value = directory.name;
      running.value = inbox.running;
      images.value = [...inbox.images].reverse();
      const live = (target: string) =>
        compatibleApps.value.some((app) => app.name === target && app.status === 'live');
      autoPicking = true;
      if (preferred && live(preferred)) destination.value = preferred;
      else if (!live(destination.value))
        destination.value = compatibleApps.value.find((app) => app.status === 'live')?.name ?? '';
      autoPicking = false;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Mailbox unavailable.';
    } finally {
      loading.value = false;
    }
  }
  async function send() {
    if (sending.value || !destination.value) return;
    const to = destination.value;
    sending.value = true;
    error.value = '';
    receipt.value = '';
    try {
      const { blob, title } = await options.canvas();
      const response = await request('/api/mailbox/send', {
        method: 'POST',
        headers: {
          'content-type': 'image/png',
          'x-mailbox-to': to,
          'x-sketch-title': encodeURIComponent(title),
        },
        body: blob,
      });
      const result = await response.json();
      receipt.value = `Sent to ${result.recipient?.name ?? to}`;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Image delivery failed.';
    } finally {
      sending.value = false;
    }
  }
  onMounted(() => void poll());
  onUnmounted(() => {
    disposed = true;
    clearTimeout(timer);
    controllers.forEach((controller) => controller.abort());
  });
  return {
    apps,
    compatibleApps,
    images,
    name,
    running,
    error,
    sending,
    loading,
    opening,
    pending,
    receipt,
    destination,
    refresh,
    send,
    openImage,
  };
}
