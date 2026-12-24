import type { AiConfig, AiPresetId, AiPresetProfile, AiStoredSettings } from '@/types/ai';

export const AI_STORAGE_KEY = 'big_world_text_ai_config_v1';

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
    idleTimeoutMs: 30000,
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
    streamEnabled: true,
    autoSceneNarration: true,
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

    const mergeProfile = (id: AiPresetId): AiPresetProfile => ({
      ...DEFAULT_PROFILES[id],
      ...(parsed.profiles?.[id] ?? {}),
    });

    return {
      enabled: Boolean(parsed.enabled),
      activePreset,
      streamEnabled: parsed.streamEnabled ?? defaults.streamEnabled,
      autoSceneNarration: parsed.autoSceneNarration ?? defaults.autoSceneNarration,
      temperature:
        typeof parsed.temperature === 'number'
          ? Math.max(0, Math.min(1.5, parsed.temperature))
          : defaults.temperature,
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

export function toActiveAiConfig(settings: AiStoredSettings): AiConfig {
  const profile = settings.profiles[settings.activePreset] ?? DEFAULT_PROFILES.deepseek;
  return {
    enabled: settings.enabled,
    preset: settings.activePreset,
    baseUrl: profile.baseUrl.trim().replace(/\/+$/, ''),
    apiKey: profile.apiKey.trim(),
    model: profile.model.trim(),
    useProxy: profile.useProxy,
    streamEnabled: settings.streamEnabled,
    autoSceneNarration: settings.autoSceneNarration,
    disableThinking: profile.disableThinking,
    idleTimeoutMs: Math.max(3000, profile.idleTimeoutMs || 15000),
    temperature: settings.temperature,
  };
}

export function isAiReady(config: AiConfig): boolean {
  if (!config.enabled) return false;
  if (!config.baseUrl || !config.model) return false;
  if (config.preset === 'deepseek' && !config.apiKey) return false;
  return true;
}
