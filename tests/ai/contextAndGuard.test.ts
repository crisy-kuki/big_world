import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import { runValidatedJsonTask } from '@/ai/aiGuard';
import { loadAncientEraPack } from '@/data/ancient';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { settleDeath } from '@/engine/deathAndLegacy';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

describe('contextBuilder memory isolation & aiGuard validation/retry/fallback (Task P2-3)', () => {
  const pack = loadAncientEraPack();

  it('never feeds AI-polished biography or legend display prose back into truth context (Review Focus #7)', () => {
    let save = createWorld(
      { seed: 'ctx-isolation', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, domains[i], pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }
    save = settleDeath(save, '病故', pack);

    // Inject unique AI display cache text that MUST NEVER appear in buildAiContextSlice
    const sentinelBio = 'SENTINEL_AI_POLISHED_BIO_TEXT_NEVER_FEEDBACK';
    const sentinelLegend = 'SENTINEL_AI_DRIFTED_LEGEND_TEXT_NEVER_FEEDBACK';
    save = {
      ...save,
      biographies: save.biographies.map((b) => ({ ...b, aiPolishedSummary: sentinelBio })),
      legends: save.legends.map((l) => ({ ...l, aiDriftedText: sentinelLegend })),
    };

    const slice = buildAiContextSlice(save, pack);
    const serialized = JSON.stringify(slice);
    expect(serialized).not.toContain(sentinelBio);
    expect(serialized).not.toContain(sentinelLegend);
    expect(slice.relevantFacts.length).toBeGreaterThan(0);
    expect(slice.recentEvents.length).toBeGreaterThan(0);
  });

  it('retries once on rule violation and falls back cleanly when retries exhaust (Review Focus #6)', async () => {
    const s = createDefaultAiSettings();
    s.enabled = true;
    s.activePreset = 'local_qwen';
    const config = toActiveAiConfig(s);

    const schema = z.object({ npcId: z.string(), note: z.string() });
    let callCount = 0;

    // Attempt 1 returns hallucinated npcId; attempt 2 fixes it
    const retryPassFetch: typeof fetch = async () => {
      callCount++;
      const body =
        callCount === 1
          ? { npcId: 'npc_hallucinated', note: '虚构人物' }
          : { npcId: 'npc_real', note: '真实人物' };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(body) } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res1 = await runValidatedJsonTask({
      config,
      messages: [{ role: 'user', content: 'test' }],
      schema,
      ruleCheck: (d) => (d.npcId === 'npc_real' ? null : `未知人物 ${d.npcId}`),
      fallback: () => ({ npcId: 'npc_real', note: '模板兜底' }),
      retries: 1,
      requestOpts: { fetchImpl: retryPassFetch },
    });

    expect(res1.usedFallback).toBe(false);
    expect(res1.attempts).toBe(2);
    expect(res1.data.note).toBe('真实人物');

    // Both attempts violate rule -> fallback returned without throwing
    const alwaysBadFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"npcId":"npc_fake","note":"bad"}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res2 = await runValidatedJsonTask({
      config,
      messages: [{ role: 'user', content: 'test' }],
      schema,
      ruleCheck: (d) => (d.npcId === 'npc_real' ? null : '人物不存在'),
      fallback: () => ({ npcId: 'npc_real', note: '模板兜底' }),
      retries: 1,
      requestOpts: { fetchImpl: alwaysBadFetch },
    });

    expect(res2.usedFallback).toBe(true);
    expect(res2.data.note).toBe('模板兜底');
    expect(res2.fallbackReason).toContain('人物不存在');
  });
});
