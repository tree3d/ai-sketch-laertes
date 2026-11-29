import { DEFAULT_BRUSH_PRESETS } from '@ai-sketch/brushes';

export const MAX_BRUSH_SIZE = 2048;
export const BRUSH_PREFERENCES_KEY = 'ai-sketch:brush-preferences:v1';
export interface BrushPreferences {
  presetId: string;
  size: number;
  opacity: number;
}

const defaults: BrushPreferences = {
  presetId: DEFAULT_BRUSH_PRESETS.find((preset) => preset.name === 'Studio Pen')!.id,
  size: 12,
  opacity: 80,
};

function bounded(value: unknown, fallback: number, maximum: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(1, Math.min(maximum, Math.round(value)))
    : fallback;
}

export function loadBrushPreferences(): BrushPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(BRUSH_PREFERENCES_KEY) ?? 'null');
    return {
      presetId: DEFAULT_BRUSH_PRESETS.some((preset) => preset.id === saved?.presetId)
        ? saved.presetId
        : defaults.presetId,
      size: bounded(saved?.size, defaults.size, MAX_BRUSH_SIZE),
      opacity: bounded(saved?.opacity, defaults.opacity, 100),
    };
  } catch {
    return { ...defaults };
  }
}

export function saveBrushPreferences(preferences: BrushPreferences): void {
  try {
    localStorage.setItem(BRUSH_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Drawing still works when browser storage is unavailable or full.
  }
}
