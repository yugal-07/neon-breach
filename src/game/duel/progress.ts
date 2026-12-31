import { ELEMENTAL_PROGRESS_KEY } from '../constants';

/** Storage subset the progress helpers need (localStorage satisfies it). */
export interface ProgressStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ElementalProgress {
  /** District indices (0-4) already captured. */
  captured: number[];
  /** Highest district the player can pick up from (0-4). */
  nextDistrict: number;
}

export const DISTRICT_COUNT = 5;

/** Clean a loaded list: unique whole numbers in 0..4, sorted. */
export function sanitizeCaptured(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const v of raw) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < DISTRICT_COUNT) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** Load captured districts from the new `neon-breach-elemental-progress` key. */
export function loadProgress(storage: ProgressStorage | null | undefined): ElementalProgress {
  const empty: ElementalProgress = { captured: [], nextDistrict: 0 };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(ELEMENTAL_PROGRESS_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { captured?: unknown })?.captured;
    const captured = sanitizeCaptured(list);
    // Districts unlock in order: the next district is the first one not yet captured.
    let next = 0;
    while (next < DISTRICT_COUNT && captured.includes(next)) next++;
    return { captured, nextDistrict: Math.min(DISTRICT_COUNT - 1, next) };
  } catch {
    return empty;
  }
}

/** Save captured districts. Writes only the new key; never touches old save keys. */
export function saveProgress(storage: ProgressStorage | null | undefined, captured: number[]): ElementalProgress {
  const list = sanitizeCaptured(captured);
  if (storage) {
    try {
      if (list.length > 0) storage.setItem(ELEMENTAL_PROGRESS_KEY, JSON.stringify({ captured: list }));
      else storage.removeItem(ELEMENTAL_PROGRESS_KEY);
    } catch {
      /* storage unavailable */
    }
  }
  let next = 0;
  while (next < DISTRICT_COUNT && list.includes(next)) next++;
  return { captured: list, nextDistrict: Math.min(DISTRICT_COUNT - 1, next) };
}
