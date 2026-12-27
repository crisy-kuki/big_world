import { ref } from 'vue';
import type { WorldSave } from '@/types/world';

export type WeatherParticleMode = 'none' | 'rain' | 'snow' | 'leaves' | 'embers';

export interface WeatherParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
}

const PARTICLES_STORAGE_KEY = 'big_world_text_particles_v1';

function readParticlesPref(): boolean {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(PARTICLES_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== '0' && raw !== 'false';
  } catch {
    return true;
  }
}

export const weatherParticlesEnabled = ref<boolean>(readParticlesPref());

export function setWeatherParticlesEnabled(enabled: boolean): void {
  weatherParticlesEnabled.value = Boolean(enabled);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(PARTICLES_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }
}

export const WEATHER_MODE_LABELS: Record<WeatherParticleMode, string> = {
  none: '晴朗',
  rain: '细雨',
  snow: '飘雪',
  leaves: '落叶',
  embers: '烽烟',
};

/**
 * Selects a lightweight seasonal / event-driven particle overlay mode from WorldSave.
 */
export function resolveWeatherParticleMode(save: WorldSave): WeatherParticleMode {
  const recentFacts = save.facts.slice(-4).filter((f) => save.year - f.year <= 1);
  const combinedText = recentFacts.map((f) => `${f.summary} ${f.tags.join(' ')}`).join(' ');

  if (/战火|焚毁|兵祸|烽烟|流寇纵火|war/.test(combinedText) || save.chaos === 'chaotic') {
    return 'embers';
  }
  if (/暴雨|洪涝|淫雨|连阴雨|大雨/.test(combinedText)) {
    return 'rain';
  }
  if (/暴雪|大雪|冰封|寒潮/.test(combinedText)) {
    return 'snow';
  }

  switch (save.season) {
    case 'winter':
      return 'snow';
    case 'autumn':
      return 'leaves';
    case 'spring':
      return 'rain';
    case 'summer':
    default:
      return 'none';
  }
}

/** Deterministic-looking lightweight particle pool without external RNG dependency. */
export function createWeatherParticles(
  mode: WeatherParticleMode,
  width: number,
  height: number,
  count = 22,
): WeatherParticle[] {
  if (mode === 'none' || count <= 0) return [];
  const particles: WeatherParticle[] = [];
  for (let i = 0; i < count; i++) {
    const t = ((i * 73 + 17) % 100) / 100;
    const u = ((i * 41 + 29) % 100) / 100;
    const x = t * width;
    const y = u * height;

    if (mode === 'rain') {
      particles.push({
        x,
        y,
        vx: -0.025,
        vy: 0.14 + (i % 4) * 0.02,
        size: 6 + (i % 3),
        alpha: 0.22 + (i % 3) * 0.06,
        phase: i,
      });
    } else if (mode === 'snow') {
      particles.push({
        x,
        y,
        vx: (i % 2 === 0 ? 1 : -1) * 0.012,
        vy: 0.028 + (i % 3) * 0.008,
        size: i % 3 === 0 ? 3 : 2,
        alpha: 0.55 + (i % 3) * 0.12,
        phase: i * 0.7,
      });
    } else if (mode === 'leaves') {
      particles.push({
        x,
        y,
        vx: 0.018 + (i % 3) * 0.006,
        vy: 0.024 + (i % 3) * 0.007,
        size: i % 2 === 0 ? 3 : 2,
        alpha: 0.52 + (i % 3) * 0.1,
        phase: i * 1.1,
      });
    } else {
      // embers drift upward gently
      particles.push({
        x,
        y,
        vx: (i % 2 === 0 ? 1 : -1) * 0.015,
        vy: -(0.025 + (i % 4) * 0.008),
        size: i % 3 === 0 ? 3 : 2,
        alpha: 0.5 + (i % 3) * 0.14,
        phase: i * 0.9,
      });
    }
  }
  return particles;
}

export function stepWeatherParticles(
  particles: WeatherParticle[],
  mode: WeatherParticleMode,
  width: number,
  height: number,
  dtMs: number,
): void {
  if (mode === 'none' || particles.length === 0) return;
  const clampedDt = Math.max(0, Math.min(120, dtMs));
  for (const p of particles) {
    p.phase += clampedDt * 0.003;
    const sway =
      mode === 'snow' || mode === 'leaves' || mode === 'embers'
        ? Math.sin(p.phase) * 0.014 * clampedDt
        : 0;
    p.x += p.vx * clampedDt + sway;
    p.y += p.vy * clampedDt;

    if (p.x < -8) p.x = width + 6;
    if (p.x > width + 8) p.x = -6;

    if (mode === 'embers') {
      if (p.y < -8) {
        p.y = height + 6;
      }
    } else if (p.y > height + 8) {
      p.y = -6;
    }
  }
}

export function drawWeatherParticles(
  ctx: CanvasRenderingContext2D,
  particles: WeatherParticle[],
  mode: WeatherParticleMode,
): void {
  if (mode === 'none' || particles.length === 0) return;
  ctx.save();
  for (const p of particles) {
    const rx = Math.round(p.x);
    const ry = Math.round(p.y);
    ctx.globalAlpha = p.alpha;
    if (mode === 'rain') {
      ctx.strokeStyle = '#5a7896';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 2, ry + p.size);
      ctx.stroke();
    } else if (mode === 'snow') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx, ry, p.size, p.size);
    } else if (mode === 'leaves') {
      ctx.fillStyle = Math.floor(p.phase) % 2 === 0 ? '#b8682b' : '#c98e32';
      ctx.fillRect(rx, ry, p.size + 1, p.size);
    } else {
      ctx.fillStyle = Math.floor(p.phase * 2) % 2 === 0 ? '#d9532f' : '#e8a33a';
      ctx.fillRect(rx, ry, p.size, p.size);
    }
  }
  ctx.restore();
}
