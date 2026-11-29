/**
 * The layered canvas package the browser uploads to the sketch server and downloads again:
 * `PACKAGE_MAGIC`, a little-endian uint32 manifest length, the JSON manifest (`format`,
 * `version`), then the thumbnail and layer PNGs. Express runs this file directly (Node strips
 * the types), so it must stay free of relative imports and non-erasable TypeScript.
 */
export const PACKAGE_MAGIC = 'AISKDOC1';
export const PACKAGE_FORMAT = 'ai-sketch-document';
export const PACKAGE_VERSION = 1;

/** Layers per document: add-layer, generation, live bake, sync and any import share it. */
export const MAX_LAYERS = 24;

/** A canvas in the server's list (`GET /api/documents`). */
export interface ServerDocument {
  id: string;
  title: string;
  width: number;
  height: number;
  layers: number;
  bytes: number;
  revision: number;
  savedAt: string;
}
