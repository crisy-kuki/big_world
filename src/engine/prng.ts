import type { RngState } from '@/types/world';

/**
 * Hash a string seed into a non-zero 32-bit unsigned integer (FNV-1a).
 */
export function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h === 0 ? 0x9e3779b9 : h;
}

export function createRng(seed: string): RngState {
  return { state: hashSeed(seed) };
}

/**
 * Pure Mulberry32 step. Returns [float in [0, 1), nextRngState].
 */
export function nextFloat(rng: RngState): [number, RngState] {
  const nextState = (rng.state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return [value, { state: nextState }];
}

/**
 * Returns an integer in [min, max] inclusive.
 */
export function nextInt(rng: RngState, min: number, max: number): [number, RngState] {
  if (max < min) {
    throw new Error(`Invalid nextInt bounds: [${min}, ${max}]`);
  }
  if (min === max) return [min, rng];
  const [f, next] = nextFloat(rng);
  const val = min + Math.floor(f * (max - min + 1));
  return [Math.min(max, val), next];
}

export function pickOne<T>(rng: RngState, items: readonly T[]): [T, RngState] {
  if (items.length === 0) {
    throw new Error('Cannot pickOne from empty array');
  }
  const [idx, next] = nextInt(rng, 0, items.length - 1);
  return [items[idx], next];
}

export function pickWeighted<T>(
  rng: RngState,
  entries: ReadonlyArray<{ item: T; weight: number }>,
): [T, RngState] {
  const positive = entries.filter((e) => e.weight > 0);
  if (positive.length === 0) {
    throw new Error('Cannot pickWeighted with no positive weights');
  }
  const totalWeight = positive.reduce((acc, e) => acc + e.weight, 0);
  const [f, next] = nextFloat(rng);
  let cursor = f * totalWeight;
  for (const entry of positive) {
    cursor -= entry.weight;
    if (cursor <= 0) {
      return [entry.item, next];
    }
  }
  return [positive[positive.length - 1].item, next];
}
