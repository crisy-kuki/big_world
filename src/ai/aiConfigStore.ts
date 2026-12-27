import type { AiConfig, AiInvolvementMode, AiPresetId, AiPresetProfile, AiStoredSettings } from '@/types/ai';
import { fetchAvailableModels } from './openaiClient';

export const AI_STORAGE_KEY = 'big_world_text_ai_config_v1';

/** Timeout the local preset shipped with before local models were given time to load. */
const LEGACY_LOCAL_TIMEOUT_MS = 30000;

export const DEFAULT_PROFILES: Record<AiPresetId, AiPresetProfile> = {
  deepseek: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    useProxy: true,
    disableThinking: false,
    idleTimeoutMs: 15000,
  },
  local_qwen: {
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    model: 'qwen2.5:7b',
    useProxy: true,
    disableThinking: true,
    // A cold local model needs tens of seconds to load before it answers, and calls that return
    // one JSON document are cut off at this value as a whole, not per chunk.
    idleTimeoutMs: 180000,
  },
  custom: {
    baseUrl: '',
    apiKey: '',
    model: '',
    useProxy: true,
    disableThinking: false,
    idleTimeoutMs: 25000,
  },
};

export function createDefaultAiSettings(): AiStoredSettings {
  return {
    enabled: false,
    activePreset: 'deepseek',
    launcherLocalAi: true,
    streamEnabled: true,
    autoSceneNarration: true,
    involvementMode: 'offline',
    temperature: 0.7,
    profiles: {
      deepseek: { ...DEFAULT_PROFILES.deepseek },
      local_qwen: { ...DEFAULT_PROFILES.local_qwen },
      custom: { ...DEFAULT_PROFILES.custom },
    },
  };
}

let memoryFallback: string | null = null;

function readRawStorage(): string | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage.getItem(AI_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return memoryFallback;
}

function writeRawStorage(raw: string): void {
  memoryFallback = raw;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      globalThis.localStorage.setItem(AI_STORAGE_KEY, raw);
    }
  } catch {
    // ignore storage errors
  }
}

function sanitizeTemperature(value: unknown, fallback = 0.7): number {
  const num = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(num) ? Math.max(0, Math.min(1.5, num)) : fallback;
}

function sanitizeIdleTimeoutMs(value: unknown, fallback: number): number {
  const num = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(num) && num > 0 ? Math.max(3000, Math.min(300000, Math.round(num))) : fallback;
}

export function loadAiSettings(): AiStoredSettings {
  const defaults = createDefaultAiSettings();
  const raw = readRawStorage();
  if (!raw) return defaults;

  try {
    const parsed = JSON.parse(raw) as Partial<AiStoredSettings>;
    const activePreset: AiPresetId =
      parsed.activePreset === 'deepseek' ||
      parsed.activePreset === 'local_qwen' ||
      parsed.activePreset === 'custom'
        ? parsed.activePreset
        : defaults.activePreset;

    const mergeProfile = (id: AiPresetId): AiPresetProfile => {
      const def = DEFAULT_PROFILES[id];
      const stored: Partial<AiPresetProfile> =
        parsed.profiles && typeof parsed.profiles[id] === 'object' && parsed.profiles[id] !== null
          ? parsed.profiles[id]
          : {};
      const rawTimeout =
        id === 'local_qwen' && stored.idleTimeoutMs === LEGACY_LOCAL_TIMEOUT_MS
          ? def.idleTimeoutMs
          : stored.idleTimeoutMs;
      return {
        baseUrl: typeof stored.baseUrl === 'string' ? stored.baseUrl : def.baseUrl,
        apiKey: typeof stored.apiKey === 'string' ? stored.apiKey : def.apiKey,
        model: typeof stored.model === 'string' ? stored.model : def.model,
        useProxy: typeof stored.useProxy === 'boolean' ? stored.useProxy : def.useProxy,
        disableThinking:
          typeof stored.disableThinking === 'boolean' ? stored.disableThinking : def.disableThinking,
        idleTimeoutMs: sanitizeIdleTimeoutMs(rawTimeout, def.idleTimeoutMs),
      };
    };

    const resolvedEnabled = Boolean(parsed.enabled);
    const resolvedAutoNarration =
      typeof parsed.autoSceneNarration === 'boolean' ? parsed.autoSceneNarration : defaults.autoSceneNarration;
    const resolvedMode: AiInvolvementMode =
      parsed.involvementMode === 'full' ||
      parsed.involvementMode === 'fast' ||
      parsed.involvementMode === 'offline'
        ? parsed.involvementMode
        : !resolvedEnabled
          ? 'offline'
          : resolvedAutoNarration
            ? 'full'
            : 'fast';

    return {
      enabled: resolvedEnabled,
      activePreset,
      // Settings saved before the launcher did this have no such field; they still get the behaviour.
      launcherLocalAi: typeof parsed.launcherLocalAi === 'boolean' ? parsed.launcherLocalAi : defaults.launcherLocalAi,
      streamEnabled: typeof parsed.streamEnabled === 'boolean' ? parsed.streamEnabled : defaults.streamEnabled,
      autoSceneNarration: resolvedAutoNarration,
      involvementMode: resolvedMode,
      temperature: sanitizeTemperature(parsed.temperature, defaults.temperature),
      profiles: {
        deepseek: mergeProfile('deepseek'),
        local_qwen: mergeProfile('local_qwen'),
        custom: mergeProfile('custom'),
      },
    };
  } catch {
    return defaults;
  }
}

export function saveAiSettings(settings: AiStoredSettings): void {
  writeRawStorage(JSON.stringify(settings));
}

export function clearAiSettingsStorage(): void {
  memoryFallback = null;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      globalThis.localStorage.removeItem(AI_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function getAiInvolvementMode(settings: AiStoredSettings): AiInvolvementMode {
  if (!settings.enabled) return 'offline';
  if (settings.involvementMode === 'fast' || !settings.autoSceneNarration) return 'fast';
  return 'full';
}

export function applyAiInvolvementMode(
  settings: AiStoredSettings,
  mode: AiInvolvementMode,
): AiStoredSettings {
  if (mode === 'offline') {
    return { ...settings, enabled: false, involvementMode: 'offline' };
  }
  if (mode === 'fast') {
    return { ...settings, enabled: true, autoSceneNarration: false, involvementMode: 'fast' };
  }
  return { ...settings, enabled: true, autoSceneNarration: true, involvementMode: 'full' };
}

export function toActiveAiConfig(settings: AiStoredSettings): AiConfig {
  const preset = settings.activePreset;
  const def = DEFAULT_PROFILES[preset] ?? DEFAULT_PROFILES.deepseek;
  const profile = settings.profiles[preset] ?? def;
  return {
    enabled: Boolean(settings.enabled),
    preset,
    baseUrl: String(profile.baseUrl ?? '').trim().replace(/\/+$/, ''),
    apiKey: String(profile.apiKey ?? '').trim(),
    model: String(profile.model ?? '').trim(),
    useProxy: Boolean(profile.useProxy),
    streamEnabled: Boolean(settings.streamEnabled),
    autoSceneNarration: Boolean(settings.autoSceneNarration),
    involvementMode: getAiInvolvementMode(settings),
    disableThinking: Boolean(profile.disableThinking),
    idleTimeoutMs: sanitizeIdleTimeoutMs(profile.idleTimeoutMs, def.idleTimeoutMs),
    temperature: sanitizeTemperature(settings.temperature, 0.7),
  };
}

export function isAiReady(config: AiConfig): boolean {
  if (!config.enabled) return false;
  if (!config.baseUrl || !config.model) return false;
  if (config.preset === 'deepseek' && !config.apiKey) return false;
  return true;
}

export type LauncherLocalAiResult =
  | { kind: 'skipped' }
  | { kind: 'unavailable'; error: string }
  | { kind: 'applied'; settings: AiStoredSettings; model: string; changed: boolean };

/**
 * The launcher opens the game with `?ai=local`: make the local preset point at a model that is
 * really installed and use it. Skipped once the player saved a setup of their own (see
 * `withLauncherPreference`); the installed model is repaired even then only if they kept the local one.
 */
export async function enableLocalAiFromLauncher(
  settings: AiStoredSettings,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<LauncherLocalAiResult> {
  if (!settings.launcherLocalAi) return { kind: 'skipped' };

  const profile = settings.profiles.local_qwen;
  let models: string[];
  try {
    models = await fetchAvailableModels(
      toActiveAiConfig({ ...settings, enabled: true, activePreset: 'local_qwen' }),
      opts,
    );
  } catch (err) {
    return { kind: 'unavailable', error: err instanceof Error ? err.message : String(err) };
  }
  if (models.length === 0) {
    return { kind: 'unavailable', error: '本地服务里没有安装任何模型。' };
  }

  // Keep the chosen model when it exists; the preset is Qwen-flavoured, so prefer a Qwen3 build next.
  const model = models.includes(profile.model)
    ? profile.model
    : (models.find((id) => id.includes('qwen3')) ?? models[0]);
  const changed = !settings.enabled || settings.activePreset !== 'local_qwen' || profile.model !== model;
  return {
    kind: 'applied',
    settings: {
      ...settings,
      enabled: true,
      activePreset: 'local_qwen',
      profiles: { ...settings.profiles, local_qwen: { ...profile, model } },
    },
    model,
    changed,
  };
}

/**
 * Saving the AI settings is the player's own decision. Only "local model, AI on" leaves the launcher
 * in charge; turning AI off or picking another endpoint must stick across launches.
 */
export function withLauncherPreference(settings: AiStoredSettings): AiStoredSettings {
  return { ...settings, launcherLocalAi: settings.enabled && settings.activePreset === 'local_qwen' };
}
