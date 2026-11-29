import { passcodeHeader } from './gatewayClient';
import {
  PACKAGE_FORMAT,
  PACKAGE_MAGIC,
  PACKAGE_VERSION,
  type ServerDocument,
} from '@ai-sketch/shared/document-package';
import type { SavedDocument, ServerSync } from './storage';

/**
 * Layered canvases on the sketch server, shared by every device. The package framing is in
 * `@ai-sketch/shared/document-package`; manifest offsets are relative to the end of the
 * manifest. The server validates and stores it verbatim (apps/server/src/documents.ts).
 */

export type { ServerDocument };
/** Flat images on the server from the older "Save image to server". */
export interface ServerImage {
  id: string;
  title: string;
  width: number | null;
  height: number | null;
  updated_at: string;
}
export class ServerConflict extends Error {
  constructor(
    readonly revision: number,
    readonly savedAt: string | null,
  ) {
    super(
      revision ? 'The server copy was changed on another device' : 'The server copy was deleted',
    );
  }
}

interface Range {
  offset: number;
  length: number;
}
interface Manifest {
  format: typeof PACKAGE_FORMAT;
  version: typeof PACKAGE_VERSION;
  id: string;
  title: string;
  width: number;
  height: number;
  updatedAt: number;
  boundingBoxes?: SavedDocument['boundingBoxes'];
  boundingBoxesVisible?: boolean;
  thumbnail: Range;
  layers: (Omit<SavedDocument['layers'][number], 'image'> & { image: Range })[];
}

export function encodePackage(saved: SavedDocument): Blob {
  if (!saved.thumbnail) throw new Error('Missing thumbnail');
  const parts: Blob[] = [];
  let offset = 0;
  const add = (blob: Blob): Range => {
    parts.push(blob);
    const range = { offset, length: blob.size };
    offset += blob.size;
    return range;
  };
  const manifest: Manifest = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    id: saved.id,
    title: saved.title.trim().slice(0, 120) || 'Untitled canvas',
    width: saved.width,
    height: saved.height,
    updatedAt: saved.updatedAt,
    boundingBoxes: saved.boundingBoxes ?? [],
    boundingBoxesVisible: saved.boundingBoxesVisible !== false,
    thumbnail: add(saved.thumbnail),
    layers: saved.layers.map(({ image, ...layer }) => ({ ...layer, image: add(image) })),
  };
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  const header = new Uint8Array(12);
  header.set(new TextEncoder().encode(PACKAGE_MAGIC));
  new DataView(header.buffer).setUint32(8, json.length, true);
  return new Blob([header, json, ...parts], { type: 'application/octet-stream' });
}

export async function decodePackage(blob: Blob, server: ServerSync): Promise<SavedDocument> {
  const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (header.length < 12 || new TextDecoder().decode(header.subarray(0, 8)) !== PACKAGE_MAGIC)
    throw new Error('Not an AI Sketch document');
  const length = new DataView(header.buffer).getUint32(8, true);
  const start = 12 + length;
  const manifest = JSON.parse(await blob.slice(12, start).text()) as Manifest;
  if (manifest.format !== PACKAGE_FORMAT || manifest.version !== PACKAGE_VERSION)
    throw new Error('Unsupported document version');
  const part = ({ offset, length: size }: Range) =>
    blob.slice(start + offset, start + offset + size, 'image/png');
  return {
    id: manifest.id,
    title: manifest.title,
    width: manifest.width,
    height: manifest.height,
    updatedAt: Date.now(),
    server,
    boundingBoxes: manifest.boundingBoxes,
    boundingBoxesVisible: manifest.boundingBoxesVisible,
    thumbnail: part(manifest.thumbnail),
    layers: manifest.layers.map(({ image, ...layer }) => ({ ...layer, image: part(image) })),
  };
}

export function serverDocumentsApi(passcode: () => string) {
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    ...extra,
    ...passcodeHeader(passcode()),
  });
  async function check(response: Response): Promise<Response> {
    if (response.ok) return response;
    const body = (await response.json().catch(() => ({}))) as {
      error?: string;
      revision?: number;
      savedAt?: string | null;
    };
    if (response.status === 409) throw new ServerConflict(body.revision ?? 0, body.savedAt ?? null);
    throw new Error(body.error ?? `Server request failed (${response.status})`);
  }
  const get = async (path: string) =>
    check(await fetch(path, { cache: 'no-store', headers: headers() }));
  return {
    async list(): Promise<{ documents: ServerDocument[]; images: ServerImage[] }> {
      const [documents, images] = await Promise.all([
        get('/api/documents').then((r) => r.json() as Promise<ServerDocument[]>),
        get('/api/gallery').then(
          (r) => r.json() as Promise<(ServerImage & { mime: string; source?: string })[]>,
        ),
      ]);
      // Received images belong to the Mailbox panel; only uploads are listed here.
      return {
        documents,
        images: images.filter(
          ({ mime, source }) => mime.startsWith('image/') && source !== 'mailbox',
        ),
      };
    },
    /** Thumbnail as an object URL (an <img> cannot send the passcode header). */
    async thumbnail(path: string): Promise<string | null> {
      try {
        return URL.createObjectURL(await (await get(path)).blob());
      } catch {
        return null;
      }
    },
    async download(id: string): Promise<SavedDocument> {
      const response = await get(`/api/documents/${encodeURIComponent(id)}`);
      return decodePackage(await response.blob(), {
        revision: Number(response.headers.get('x-sketch-revision')),
        savedAt: response.headers.get('x-sketch-saved-at') ?? new Date().toISOString(),
        modified: false,
      });
    },
    async upload(
      saved: SavedDocument,
      baseRevision: number,
      force = false,
    ): Promise<{ revision: number; savedAt: string }> {
      const response = await check(
        await fetch(`/api/documents/${encodeURIComponent(saved.id)}`, {
          method: 'PUT',
          headers: headers({
            'content-type': 'application/octet-stream',
            'x-sketch-base-revision': String(baseRevision),
            ...(force ? { 'x-sketch-force': '1' } : {}),
          }),
          body: encodePackage(saved),
        }),
      );
      return response.json();
    },
    async remove(kind: 'documents' | 'gallery', id: string) {
      await check(
        await fetch(`/api/${kind}/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: headers(),
        }),
      );
    },
    async image(id: string): Promise<Blob> {
      return (await get(`/api/gallery/${encodeURIComponent(id)}`)).blob();
    },
  };
}
