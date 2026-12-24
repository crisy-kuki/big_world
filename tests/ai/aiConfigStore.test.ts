import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAiSettingsStorage,
  createDefaultAiSettings,
  isAiReady,
  loadAiSettings,
  saveAiSettings,
  toActiveAiConfig,
} from '@/ai/aiConfigStore';
import { loadAncientEraPack } from '@/data/ancient';
import { spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import { saveRepository } from '@/storage/saveRepository';

describe('AI config store & zero key leakage (Task P2-1, Review Focus #1)', () => {
  beforeEach(() => {
    clearAiSettingsStorage();
  });

  it('preserves independent preset credentials across DeepSeek / local Qwen switches', () => {
    const settings = createDefaultAiSettings();
    settings.enabled = true;
    settings.activePreset = 'deepseek';
    settings.profiles.deepseek.apiKey = 'sk-secret-deepseek-key-123';
    settings.profiles.local_qwen.model = 'qwen3:4b';
    saveAiSettings(settings);

    const loaded = loadAiSettings();
    expect(loaded.enabled).toBe(true);
    expect(loaded.profiles.deepseek.apiKey).toBe('sk-secret-deepseek-key-123');
    expect(loaded.profiles.local_qwen.model).toBe('qwen3:4b');
    expect(loaded.profiles.local_qwen.disableThinking).toBe(true);

    // Switch to local_qwen and verify DeepSeek key stays intact
    loaded.activePreset = 'local_qwen';
    saveAiSettings(loaded);
    const activeLocal = toActiveAiConfig(loadAiSettings());
    expect(activeLocal.preset).toBe('local_qwen');
    expect(activeLocal.model).toBe('qwen3:4b');
    expect(activeLocal.disableThinking).toBe(true);
    expect(isAiReady(activeLocal)).toBe(true); // Local model does not require apiKey

    // Switch back to deepseek
    const reloaded = loadAiSettings();
    reloaded.activePreset = 'deepseek';
    const activeDeepSeek = toActiveAiConfig(reloaded);
    expect(activeDeepSeek.apiKey).toBe('sk-secret-deepseek-key-123');
    expect(isAiReady(activeDeepSeek)).toBe(true);
  });

  it('never leaks API key or AI endpoint into exported WorldSave JSON (Review Focus #1)', () => {
    const secretKey = 'sk-ultra-secret-test-9999';
    const settings = createDefaultAiSettings();
    settings.enabled = true;
    settings.profiles.deepseek.apiKey = secretKey;
    saveAiSettings(settings);

    const pack = loadAncientEraPack();
    let save = createWorld(
      { seed: 'key-leak-check', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);

    const exported = saveRepository.exportSaveJson(save);
    expect(exported).not.toContain(secretKey);
    expect(exported).not.toContain('api.deepseek.com');
    expect(exported).not.toContain('11434');
  });
});
