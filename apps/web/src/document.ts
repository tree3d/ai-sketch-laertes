import { markRaw } from 'vue';
import type { SavedDocument, ServerSync } from './storage';
import { BLEND_MODE_IDS, type BlendMode } from '@ai-sketch/shared/blend-modes';
import { compositeLayer } from './blendComposite';
import { cloneBoxes, restoreBoxes, type BoundingBox } from './boundingBoxes';

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blendMode: BlendMode;
  canvas: HTMLCanvasElement;
}
export interface SketchDocument {
  id: string;
  title: string;
  width: number;
  height: number;
  layers: Layer[];
  activeLayerId: string;
  boundingBoxes: BoundingBox[];
  boundingBoxesVisible: boolean;
  server?: ServerSync;
}
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/**
 * Name for an added layer: one above the highest "Layer N" in the document, so numbers never
 * repeat after a layer is deleted (counting layers did: deleting Layer 2 of 3 gave a second
 * "Layer 3"). Renamed and generated layers don't count.
 */
export function nextLayerName(layers: readonly { name: string }[]): string {
  let highest = 0;
  for (const { name } of layers) {
    const match = /^Layer (\d+)$/.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return `Layer ${highest + 1}`;
}
export { MAX_LAYERS } from '@ai-sketch/shared/document-package';

export function newLayer(width: number, height: number, name = 'Layer 1'): Layer {
  const canvas = markRaw(document.createElement('canvas'));
  canvas.width = width;
  canvas.height = height;
  return { id: newId(), name, visible: true, opacity: 1, blendMode: 'normal', canvas };
}
export function newDocument(
  width = 1600,
  height = 2560,
  title = 'Untitled canvas',
): SketchDocument {
  const layer = newLayer(width, height);
  return {
    id: newId(),
    title,
    width,
    height,
    layers: [layer],
    activeLayerId: layer.id,
    boundingBoxes: [],
    boundingBoxesVisible: true,
  };
}
export function canvasBlob(canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Image encoding failed'))),
      type,
    ),
  );
}
export async function snapshot(doc: SketchDocument): Promise<SavedDocument> {
  return {
    id: doc.id,
    title: doc.title,
    width: doc.width,
    height: doc.height,
    updatedAt: Date.now(),
    ...(doc.server ? { server: { ...doc.server } } : {}),
    boundingBoxes: cloneBoxes(doc.boundingBoxes),
    boundingBoxesVisible: doc.boundingBoxesVisible,
    thumbnail: await canvasBlob(flatten(doc)),
    layers: await Promise.all(
      doc.layers.map(async (layer) => ({
        id: layer.id,
        name: layer.name,
        visible: layer.visible,
        opacity: layer.opacity,
        blendMode: layer.blendMode,
        image: await canvasBlob(layer.canvas),
      })),
    ),
  };
}
export async function restore(saved: SavedDocument): Promise<SketchDocument> {
  const layers: Layer[] = [];
  for (const row of saved.layers) {
    const layer = newLayer(saved.width, saved.height, row.name);
    layer.id = row.id;
    layer.visible = row.visible;
    layer.opacity = row.opacity;
    layer.blendMode =
      row.blendMode && row.blendMode !== 'passThrough' && row.blendMode in BLEND_MODE_IDS
        ? row.blendMode
        : 'normal';
    const bitmap = await createImageBitmap(row.image);
    layer.canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    layers.push(layer);
  }
  if (!layers.length) layers.push(newLayer(saved.width, saved.height));
  return {
    id: saved.id,
    title: saved.title,
    width: saved.width,
    height: saved.height,
    layers,
    activeLayerId: layers.at(-1)!.id,
    boundingBoxes: restoreBoxes(saved.boundingBoxes, saved.width, saved.height),
    boundingBoxesVisible: saved.boundingBoxesVisible !== false,
    ...(saved.server ? { server: { ...saved.server } } : {}),
  };
}
/**
 * Composites the visible layers, with their blend modes and opacity, over
 * transparency into one Normal layer at the topmost visible layer's position.
 * It takes the active layer's name when that is visible. Hidden layers keep
 * their order. Returns the new layer list, or null with fewer than two visible.
 */
export function mergeVisibleLayers(doc: SketchDocument): { layers: Layer[]; merged: Layer } | null {
  const visible = doc.layers.filter((layer) => layer.visible);
  if (visible.length < 2) return null;
  const top = visible.at(-1)!;
  const name = (visible.find((layer) => layer.id === doc.activeLayerId) ?? top).name;
  const merged = newLayer(doc.width, doc.height, name);
  const ctx = merged.canvas.getContext('2d')!;
  for (const layer of visible)
    compositeLayer(ctx, layer.canvas, layer.blendMode, layer.opacity, {
      x: 0,
      y: 0,
      width: doc.width,
      height: doc.height,
    });
  return {
    layers: doc.layers.flatMap((layer) =>
      layer === top ? [merged] : layer.visible ? [] : [layer],
    ),
    merged,
  };
}
export function flatten(doc: SketchDocument): HTMLCanvasElement {
  const result = document.createElement('canvas');
  result.width = doc.width;
  result.height = doc.height;
  const ctx = result.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, doc.width, doc.height);
  for (const layer of doc.layers)
    if (layer.visible)
      compositeLayer(ctx, layer.canvas, layer.blendMode, layer.opacity, {
        x: 0,
        y: 0,
        width: doc.width,
        height: doc.height,
      });
  return result;
}
