import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAiSettingsStorage,
  createDefaultAiSettings,
  enableLocalAiFromLauncher,
  isAiReady,
  loadAiSettings,
  saveAiSettings,
  toActiveAiConfig,
  withLauncherPreference,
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

  it('gives the local preset enough time for a cold model to load, and lifts the old 30 s default', () => {
    // A local model must be loaded into memory before its first answer, which alone can take a minute.
    expect(createDefaultAiSettings().profiles.local_qwen.idleTimeoutMs).toBeGreaterThanOrEqual(120000);
    // Cloud presets keep their short timeouts.
    expect(createDefaultAiSettings().profiles.deepseek.idleTimeoutMs).toBe(15000);

    // Settings saved under the old default still carry 30 s; that number was never chosen on purpose.
    const legacy = createDefaultAiSettings();
    legacy.profiles.local_qwen.idleTimeoutMs = 30000;
    legacy.profiles.deepseek.idleTimeoutMs = 30000;
    saveAiSettings(legacy);
    const lifted = loadAiSettings();
    expect(lifted.profiles.local_qwen.idleTimeoutMs).toBe(createDefaultAiSettings().profiles.local_qwen.idleTimeoutMs);
    expect(lifted.profiles.deepseek.idleTimeoutMs).toBe(30000);

    // A value the player picked themselves is kept, whether shorter or longer.
    for (const chosen of [20000, 240000]) {
      clearAiSettingsStorage();
      const custom = createDefaultAiSettings();
      custom.profiles.local_qwen.idleTimeoutMs = chosen;
      saveAiSettings(custom);
      expect(loadAiSettings().profiles.local_qwen.idleTimeoutMs).toBe(chosen);
    }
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

describe('launcher: 启动大世书.bat switches to the installed local model', () => {
  const listUrl = '/api/ai-proxy/models';

  function modelsFetch(ids: string[], onCall?: (url: string, target: string) => void): typeof fetch {
    return async (input, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      onCall?.(String(input), String(headers?.['X-Target-Base-Url']));
      return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
  }

  beforeEach(() => {
    clearAiSettingsStorage();
  });

  it('first run: enables the local preset with an installed model, asking through the local proxy', async () => {
    const calls: Array<[string, string]> = [];
    const result = await enableLocalAiFromLauncher(createDefaultAiSettings(), {
      fetchImpl: modelsFetch(['llama3:8b', 'qwen3:4b'], (url, target) => calls.push([url, target])),
    });

    expect(result.kind).toBe('applied');
    if (result.kind !== 'applied') return;
    expect(result.model).toBe('qwen3:4b'); // the preset is Qwen-flavoured, so a Qwen3 build wins over "whatever is first"
    expect(result.changed).toBe(true);
    expect(result.settings).toMatchObject({ enabled: true, activePreset: 'local_qwen' });
    expect(result.settings.profiles.local_qwen.model).toBe('qwen3:4b');
    // The other presets are the player's business and stay untouched.
    expect(result.settings.profiles.deepseek).toEqual(createDefaultAiSettings().profiles.deepseek);
    expect(calls).toEqual([[listUrl, 'http://127.0.0.1:11434/v1']]);
  });

  it('keeps the model the player already chose when it is installed, and says so when nothing changes', async () => {
    const settings = createDefaultAiSettings();
    settings.enabled = true;
    settings.activePreset = 'local_qwen';
    settings.profiles.local_qwen.model = 'llama3:8b';

    const result = await enableLocalAiFromLauncher(settings, { fetchImpl: modelsFetch(['qwen3:4b', 'llama3:8b']) });
    expect(result).toMatchObject({ kind: 'applied', model: 'llama3:8b', changed: false });

    // A model name that is no longer installed is repaired rather than left broken.
    const stale = { ...settings, profiles: { ...settings.profiles, local_qwen: { ...settings.profiles.local_qwen, model: 'qwen2.5:7b' } } };
    const gone = await enableLocalAiFromLauncher(stale, { fetchImpl: modelsFetch(['mistral:7b']) });
    expect(gone).toMatchObject({ kind: 'applied', model: 'mistral:7b', changed: true });
  });

  it('stays out of the way once the player opted out, and says so plainly when no model answers', async () => {
    let asked = 0;
    const counting = modelsFetch(['qwen3:4b'], () => (asked += 1));

    const skipped = await enableLocalAiFromLauncher({ ...createDefaultAiSettings(), launcherLocalAi: false }, { fetchImpl: counting });
    expect(skipped).toEqual({ kind: 'skipped' });
    expect(asked).toBe(0);

    const down = await enableLocalAiFromLauncher(createDefaultAiSettings(), {
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
      },
    });
    expect(down).toMatchObject({ kind: 'unavailable', error: 'connect ECONNREFUSED 127.0.0.1:11434' });

    const empty = await enableLocalAiFromLauncher(createDefaultAiSettings(), { fetchImpl: modelsFetch([]) });
    expect(empty.kind).toBe('unavailable');
  });

  it('lets the launcher keep control only while the player uses the local model with AI on', () => {
    const settings = createDefaultAiSettings();
    const localOn = { ...settings, enabled: true, activePreset: 'local_qwen' as const };
    expect(withLauncherPreference(localOn).launcherLocalAi).toBe(true);
    // "AI off" and "another endpoint" are decisions the player made; the launcher must not undo them.
    expect(withLauncherPreference({ ...localOn, enabled: false }).launcherLocalAi).toBe(false);
    expect(withLauncherPreference({ ...localOn, activePreset: 'deepseek' }).launcherLocalAi).toBe(false);
    expect(withLauncherPreference({ ...localOn, activePreset: 'custom' }).launcherLocalAi).toBe(false);
    expect(localOn.launcherLocalAi).toBe(true); // the input is not mutated
  });

  it('treats settings saved before the launcher existed as "no preference yet"', () => {
    const legacy = createDefaultAiSettings();
    delete (legacy as Partial<typeof legacy>).launcherLocalAi;
    saveAiSettings(legacy);
    expect(loadAiSettings().launcherLocalAi).toBe(true);

    saveAiSettings(withLauncherPreference({ ...legacy, enabled: false }));
    expect(loadAiSettings().launcherLocalAi).toBe(false);
  });
});
