import { watch } from 'vue';
import { validLoraStack, type LoraSelection } from './loras';

/**
 * Panel prompts and options kept in this browser's localStorage, so they survive
 * reloads and restarts. Like the gallery, they belong to the browser origin.
 * Each field is validated on restore; a missing or invalid one keeps its default.
 */
export function loadSaved(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Saves `snapshot()` under `key` on every change, including nested ones. */
export function persist(key: string, snapshot: () => unknown): void {
  watch(
    snapshot,
    (value) => {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // Storage can be unavailable or full; the values still apply this session.
      }
    },
    { deep: true },
  );
}

export function pick<T>(value: unknown, check: (value: unknown) => value is T, fallback: T): T {
  return check(value) ? value : fallback;
}

export const isText =
  (max = 4000) =>
  (value: unknown): value is string =>
    typeof value === 'string' && value.length <= max;
export const isInteger =
  (min: number, max: number) =>
  (value: unknown): value is number =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
export const isNumber =
  (min: number, max: number) =>
  (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
export const isOneOf =
  <T extends string>(options: readonly T[]) =>
  (value: unknown): value is T =>
    options.includes(value as T);
export const isSeed = isInteger(0, 4_294_967_295);
/**
 * '' (gateway default) or a relative model file name, as the server accepts; the
 * catalog still flags one that is no longer installed.
 */
export const isModelName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 256 &&
  (value === '' ||
    (!value.includes(':') &&
      ![...value].some((character) => character.charCodeAt(0) < 32) &&
      value
        .replace(/\\/g, '/')
        .split('/')
        .every((part) => part !== '' && part !== '.' && part !== '..')));
/**
 * A saved LoRA stack in order. Entries without a usable name are dropped, as are
 * repeats; a weight left half-typed when the page closed comes back as 1.
 */
export function loraStack(value: unknown): LoraSelection[] {
  if (!Array.isArray(value)) return [];
  const stack: LoraSelection[] = [];
  for (const entry of value.slice(0, 16) as Partial<LoraSelection>[]) {
    if (!entry || typeof entry !== 'object' || !isModelName(entry.name) || !entry.name) continue;
    const next = [
      ...stack,
      { name: entry.name, strength: isNumber(-100, 100)(entry.strength) ? entry.strength : 1 },
    ];
    if (validLoraStack(next)) stack.push(next.at(-1)!);
  }
  return stack;
}
