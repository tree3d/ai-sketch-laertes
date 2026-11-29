import type { BoundingBox } from './boundingBoxes';

export const MAX_FLUX_BOXES = 64;
export type FluxBoxCoordinates = [number, number, number, number];
export interface FluxBox {
  id: string;
  from: null;
  src_bbox: null;
  tgt_bbox: FluxBoxCoordinates;
  desc: string;
}

/** Flux reference edits need target rows, never the reference-free layout row shape. */
export function captureFluxBoxes(boxes: BoundingBox[], width: number, height: number): FluxBox[] {
  if (boxes.length > MAX_FLUX_BOXES)
    throw new Error(
      'Flux 3 supports up to 64 bounding boxes. Remove extra guides before generating.',
    );
  if (!(width > 0 && height > 0)) throw new Error('Canvas dimensions are invalid.');
  return boxes.map((box, index) => {
    const desc = box.label.trim();
    if (!desc) throw new Error(`Describe what to create in Box ${index + 1}.`);
    if (
      ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
      box.width <= 0 ||
      box.height <= 0
    )
      throw new Error(`Box ${index + 1} has invalid dimensions.`);
    const left = Math.max(0, Math.min(999, Math.floor((box.x / width) * 1000)));
    const top = Math.max(0, Math.min(999, Math.floor((box.y / height) * 1000)));
    const right = Math.max(
      left + 1,
      Math.min(1000, Math.ceil(((box.x + box.width) / width) * 1000)),
    );
    const bottom = Math.max(
      top + 1,
      Math.min(1000, Math.ceil(((box.y + box.height) / height) * 1000)),
    );
    return {
      id: `box_${index + 1}`,
      from: null,
      src_bbox: null,
      tgt_bbox: [top, left, bottom, right],
      desc,
    };
  });
}

export function fluxGenerationPrompt(prompt: string, boxes: FluxBox[]): string {
  const instruction = boxes.length
    ? ` Create or replace ${boxes.map((box) => `<${box.id}>`).join(', ')} in their target areas using the element descriptions.`
    : '';
  const result = prompt.trim() + instruction;
  if (result.length > 4000)
    throw new Error('Shorten the prompt to leave room for the box instructions.');
  return result;
}
