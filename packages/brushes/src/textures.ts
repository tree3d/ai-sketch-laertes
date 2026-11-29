/** Small grayscale texture atlas generated in-house at startup. */
declare const btoa: (data: string) => string;
declare const atob: (data: string) => string;
export const TEXTURE_SIZE = 64;
export const TIP_IDS = [
  'pencil',
  'charcoal',
  'flat',
  'bristle',
  'sponge',
  'noise',
  'hatch',
  'leaf',
] as const;
export const GRAIN_IDS = ['paper', 'noise', 'canvas'] as const;

function hash(x: number, y: number, seed: number): number {
  let n = Math.imul(x + 17, 374761393) ^ Math.imul(y + 31, 668265263) ^ seed;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 0xffffffff;
}
export function textureIndex(id: string, kind: 'tip' | 'grain'): number {
  const index = (kind === 'tip' ? TIP_IDS : GRAIN_IDS).findIndex((value) => value === id);
  return Math.max(0, index);
}

export function generateTextureAtlas(kind: 'tip' | 'grain'): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const ids = kind === 'tip' ? TIP_IDS : GRAIN_IDS;
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * ids.length);
  for (let slot = 0; slot < ids.length; slot++) {
    const id = ids[slot]!;
    for (let y = 0; y < TEXTURE_SIZE; y++)
      for (let x = 0; x < TEXTURE_SIZE; x++) {
        const u = ((x + 0.5) / TEXTURE_SIZE) * 2 - 1;
        const v = ((y + 0.5) / TEXTURE_SIZE) * 2 - 1;
        const r = Math.hypot(u, v);
        const noise = hash(x, y, slot + 29);
        let value = 1;
        if (kind === 'tip') {
          switch (id) {
            case 'pencil':
              value = Math.max(0, 1 - r) * (0.7 + 0.3 * noise);
              break;
            case 'charcoal':
              value = Math.max(0, 1 - r * 0.85) * (noise > 0.2 ? 1 : 0.1);
              break;
            case 'flat':
              value = Math.abs(u) < 0.9 && Math.abs(v) < 0.4 ? 1 : 0;
              break;
            case 'bristle':
              value = Math.max(0, 1 - r) * (Math.sin(x * 0.8 + noise * 2) > -0.15 ? 1 : 0.12);
              break;
            case 'sponge':
              value = r < 0.95 && noise > 0.3 ? 1 : 0;
              break;
            case 'noise':
              value = r < 0.95 ? noise : 0;
              break;
            case 'hatch':
              value = r < 0.95 && (x + y) % 13 < 4 ? 1 : 0;
              break;
            case 'leaf':
              value = Math.abs(v) < (1 - Math.abs(u)) * 0.7 ? 1 : 0;
              break;
          }
        } else {
          switch (id) {
            case 'paper':
              value = 0.65 + 0.35 * noise;
              break;
            case 'noise':
              value = noise;
              break;
            case 'canvas':
              value = 0.6 + 0.2 * Math.sin(x * 1.5) + 0.2 * Math.sin(y * 1.5);
              break;
          }
        }
        data[(y * ids.length + slot) * TEXTURE_SIZE + x] = Math.round(
          Math.max(0, Math.min(1, value)) * 255,
        );
      }
  }
  return { width: TEXTURE_SIZE * ids.length, height: TEXTURE_SIZE, data };
}

const cache: Partial<Record<'tip' | 'grain', ReturnType<typeof generateTextureAtlas>>> = {};
export function sampleGeneratedTexture(
  kind: 'tip' | 'grain',
  id: string,
  u: number,
  v: number,
): number {
  const atlas = cache[kind] ?? (cache[kind] = generateTextureAtlas(kind));
  const width = kind === 'tip' ? TIP_IDS.length : GRAIN_IDS.length;
  const x = Math.max(0, Math.min(TEXTURE_SIZE - 1, Math.floor(u * TEXTURE_SIZE)));
  const y = Math.max(0, Math.min(TEXTURE_SIZE - 1, Math.floor(v * TEXTURE_SIZE)));
  return atlas.data[y * width * TEXTURE_SIZE + textureIndex(id, kind) * TEXTURE_SIZE + x]! / 255;
}

const EMBEDDED_PREFIX = 'data:application/x-psk-gray64;base64,';
const decoded = new Map<string, Uint8Array>();

/** Portable 64×64 grayscale texture payload for .pskbrush JSON. */
export function embedTexture(kind: 'tip' | 'grain', id: string): string {
  const atlas = cache[kind] ?? (cache[kind] = generateTextureAtlas(kind));
  const bytes = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE);
  const width = kind === 'tip' ? TIP_IDS.length : GRAIN_IDS.length;
  const slot = textureIndex(id, kind);
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    bytes.set(
      atlas.data.subarray((y * width + slot) * TEXTURE_SIZE, (y * width + slot + 1) * TEXTURE_SIZE),
      y * TEXTURE_SIZE,
    );
  }
  return EMBEDDED_PREFIX + btoa(String.fromCharCode(...bytes));
}

export function decodeEmbeddedTexture(payload: string): Uint8Array {
  let bytes = decoded.get(payload);
  if (!bytes) {
    if (!payload.startsWith(EMBEDDED_PREFIX)) throw new Error('Unsupported embedded brush texture');
    const binary = atob(payload.slice(EMBEDDED_PREFIX.length));
    if (binary.length !== TEXTURE_SIZE * TEXTURE_SIZE)
      throw new Error('Brush texture must be 64×64 grayscale');
    bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    decoded.set(payload, bytes);
  }
  return bytes;
}

export function sampleEmbeddedTexture(payload: string, u: number, v: number): number {
  const bytes = decodeEmbeddedTexture(payload);
  const x = Math.max(0, Math.min(TEXTURE_SIZE - 1, Math.floor(u * TEXTURE_SIZE)));
  const y = Math.max(0, Math.min(TEXTURE_SIZE - 1, Math.floor(v * TEXTURE_SIZE)));
  return bytes[y * TEXTURE_SIZE + x]! / 255;
}
