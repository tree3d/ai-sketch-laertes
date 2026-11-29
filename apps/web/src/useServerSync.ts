import { ref, type Ref } from 'vue';
import { newId, snapshot, type SketchDocument } from './document';
import { getDocument, saveDocument, type SavedDocument } from './storage';
import {
  ServerConflict,
  serverDocumentsApi,
  type ServerDocument,
  type ServerImage,
} from './serverDocuments';

/** How a server canvas relates to this device's copy. */
export type ServerState = 'server-only' | 'same' | 'device-newer' | 'server-newer' | 'both';
export const SERVER_STATE_LABELS: Record<ServerState, string> = {
  'server-only': 'Not on this device',
  same: 'Same as this device',
  'device-newer': 'Newer on this device',
  'server-newer': 'Newer on the server',
  both: 'Changed here and on another device',
};

/**
 * Manual, layered canvas sync through the sketch server. Saving uploads the whole
 * document and replaces the same server copy; a copy saved from another device in
 * the meantime is a conflict the user resolves. Opening a newer server copy replaces
 * this device's copy only when it has no unsaved-to-server changes; otherwise those
 * changes are kept as a separate canvas first.
 */
export function useServerSync(options: {
  passcode: Ref<string>;
  localDocuments: Ref<SavedDocument[]>;
  doc: Ref<SketchDocument | null>;
  /** Persists the current document locally (serialized autosave). */
  saveLocal: () => Promise<void>;
  /** Increments on every edit of the current document. */
  edits: () => number;
  openLocal: (id: string) => Promise<void>;
  importImage: (blob: Blob, title: string) => Promise<void>;
}) {
  const api = serverDocumentsApi(() => options.passcode.value);
  const documents = ref<ServerDocument[]>([]);
  const images = ref<ServerImage[]>([]);
  const thumbs = ref<Record<string, string>>({});
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref('');
  const busy = ref<string | null>(null);
  /** Server canvas waiting for the user's choice between both changed copies. */
  const pendingChoice = ref<ServerDocument | null>(null);
  const saving = ref(false);
  const saveError = ref('');
  const conflict = ref<ServerConflict | null>(null);

  async function refresh() {
    if (loading.value) return;
    loading.value = true;
    try {
      const next = await api.list();
      const urls: Record<string, string> = {};
      await Promise.all([
        ...next.documents.map(async (item) => {
          const url = await api.thumbnail(`/api/documents/${encodeURIComponent(item.id)}/thumb`);
          if (url) urls[`doc:${item.id}:${item.revision}`] = url;
        }),
        ...next.images.map(async (item) => {
          const url = await api.thumbnail(`/api/gallery/${encodeURIComponent(item.id)}/thumb`);
          if (url) urls[`img:${item.id}`] = url;
        }),
      ]);
      for (const url of Object.values(thumbs.value)) URL.revokeObjectURL(url);
      thumbs.value = urls;
      documents.value = next.documents;
      images.value = next.images;
      error.value = '';
      loaded.value = true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      loading.value = false;
    }
  }

  function state(item: ServerDocument): ServerState {
    const local = options.localDocuments.value.find(({ id }) => id === item.id);
    if (!local) return 'server-only';
    const revision = local.server?.revision ?? 0;
    const modified = local.server ? local.server.modified : true;
    if (revision === item.revision) return modified ? 'device-newer' : 'same';
    return modified || revision > item.revision ? 'both' : 'server-newer';
  }

  async function replaceWithServer(item: ServerDocument) {
    await saveDocument(await api.download(item.id));
    await options.openLocal(item.id);
  }

  /** Opens a server canvas; asks first when both copies changed. */
  async function open(item: ServerDocument, choice?: 'server' | 'device') {
    if (busy.value) return;
    const current = state(item);
    if (current === 'both' && !choice) {
      pendingChoice.value = item;
      return;
    }
    pendingChoice.value = null;
    busy.value = item.id;
    try {
      if (current === 'same' || current === 'device-newer' || choice === 'device')
        await options.openLocal(item.id);
      else {
        if (current === 'both') {
          // Keep this device's changes as their own canvas before replacing it.
          const local = await getDocument(item.id);
          if (local) {
            const copy: SavedDocument = {
              ...local,
              id: newId(),
              title: `${local.title} (this device)`.slice(0, 120),
            };
            delete copy.server;
            await saveDocument(copy);
          }
        }
        await replaceWithServer(item);
      }
      error.value = '';
    } catch (cause) {
      error.value = `Could not open “${item.title}”: ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally {
      busy.value = null;
    }
  }

  async function openImage(item: ServerImage) {
    if (busy.value) return;
    busy.value = item.id;
    try {
      await options.importImage(await api.image(item.id), item.title);
      error.value = '';
    } catch (cause) {
      error.value = `Could not open “${item.title}”: ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally {
      busy.value = null;
    }
  }

  async function remove(kind: 'documents' | 'gallery', id: string) {
    if (busy.value) return;
    busy.value = id;
    try {
      await api.remove(kind, id);
      if (pendingChoice.value?.id === id) pendingChoice.value = null;
      await refresh();
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy.value = null;
    }
  }

  /** Uploads the current canvas, with layers, over its server copy. */
  async function save(force = false): Promise<boolean> {
    const canvas = options.doc.value;
    if (!canvas || saving.value) return false;
    saving.value = true;
    saveError.value = '';
    conflict.value = null;
    const editsBefore = options.edits();
    try {
      const result = await api.upload(await snapshot(canvas), canvas.server?.revision ?? 0, force);
      // Edits made during the upload are not on the server yet.
      canvas.server = {
        ...result,
        modified: options.doc.value === canvas && options.edits() !== editsBefore,
      };
      if (options.doc.value === canvas) await options.saveLocal();
      else await saveDocument(await snapshot(canvas));
      return true;
    } catch (cause) {
      if (cause instanceof ServerConflict) conflict.value = cause;
      else saveError.value = cause instanceof Error ? cause.message : String(cause);
      return false;
    } finally {
      saving.value = false;
    }
  }

  return {
    documents,
    images,
    thumbs,
    loaded,
    loading,
    error,
    busy,
    pendingChoice,
    saving,
    saveError,
    conflict,
    refresh,
    state,
    open,
    openImage,
    remove,
    save,
  };
}
