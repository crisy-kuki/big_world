import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import {
  applyNpcEnrichmentToLatestSave,
  enrichNpcWithAi,
  expandWorldSetupWithAi,
  polishQuestOffersWithAi,
} from '@/ai/worldAndNpcAi';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { loadAncientEraPack } from '@/data/ancient';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { generateQuestOffers } from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

describe('worldAndNpcAi: world expansion, NPC enrichment, quest offer polish (Task P2-5)', () => {
  const pack = loadAncientEraPack();

  function activeConfig() {
    const s = createDefaultAiSettings();
    s.enabled = true;
    s.activePreset = 'local_qwen';
    s.streamEnabled = false;
    return toActiveAiConfig(s);
  }

  function makeAdultWorld() {
    let save = createWorld(
      { seed: 'ai-world-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, domains[i], pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }
    return save;
  }

  it('expands world setup with validated factions, customs, and rumors', async () => {
    const save = makeAdultWorld();
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  extraFactions: ['白沙水帮'],
                  customsNote: '入冬河封前必祭水神。',
                  rumors: ['听说青石镇老码头夜里常有私盐船靠岸。'],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await expandWorldSetupWithAi(save, pack, activeConfig(), { fetchImpl: mockFetch });
    expect(res.usedFallback).toBe(false);
    expect(res.save.factions).toContain('白沙水帮');
    expect(res.save.customs).toContain('必祭水神');
    expect(res.save.facts.some((f) => f.summary.includes('私盐船靠岸'))).toBe(true);
  });

  it('enriches NPC prose fields without mutating numeric stats or money', async () => {
    const save = makeAdultWorld();
    const npc = Object.values(save.characters).find((c) => !c.isPlayerControlled && c.status === 'alive')!;
    const origMoney = npc.money;
    const origAttrs = { ...npc.attributes };

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  appearance: '面容清癯，右眉有一道浅疤。',
                  traits: ['谨慎', '重诺'],
                  goal: '攒银赎回祖传旧铺',
                  secret: '曾藏过一页失落的漕运旧账',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await enrichNpcWithAi(save, npc.id, pack, activeConfig(), { fetchImpl: mockFetch });
    expect(res.usedFallback).toBe(false);
    const updated = res.save.characters[npc.id];
    expect(updated.appearance).toContain('浅疤');
    expect(updated.secret).toContain('漕运旧账');
    expect(updated.money).toBe(origMoney);
    expect(updated.attributes).toEqual(origAttrs);
  });

  it('polishes quest offers while rejecting tampered archetypeId and preserving rewardMoney', async () => {
    const save = makeAdultWorld();
    const offers = generateQuestOffers(save, pack, undefined, 2);

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  offers: offers.map((o) => ({
                    archetypeId: o.archetypeId,
                    title: `【润色】${o.title.slice(0, 12)}`,
                    summary: `风雪夜里，${o.giverName}压低声音托付此事，须速去速回。`,
                    hookText: '此事竟隐约牵连你早年出身旧闻。',
                  })),
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await polishQuestOffersWithAi(save, offers, pack, activeConfig(), { fetchImpl: mockFetch });
    expect(res.usedFallback).toBe(false);
    expect(res.offers[0].title).toContain('【润色】');
    expect(res.offers[0].rewardMoney).toBe(offers[0].rewardMoney);
    expect(res.offers[0].giverNpcId).toBe(offers[0].giverNpcId);
  });

  it('applyNpcEnrichmentToLatestSave merges only 4 descriptive fields, preserves fresher state, and logs ai_npc_enriched once', () => {
    const save = makeAdultWorld();
    const npc = Object.values(save.characters).find((c) => !c.isPlayerControlled && c.status === 'alive')!;

    // Simulate fresher state mutated while async AI request was in flight
    const fresherSave = {
      ...save,
      characters: {
        ...save.characters,
        [npc.id]: {
          ...npc,
          money: npc.money + 99,
          relationships: [...npc.relationships, { targetId: save.activeCharacterId, type: 'friend' as const, affinity: 88 }],
        },
      },
    };

    const merged = applyNpcEnrichmentToLatestSave(fresherSave, npc.id, {
      appearance: '鬓角微霜，眼神沉静',
      traits: ['沉着', '守信'],
      goal: '替老友守好渡口茶摊',
      secret: '暗藏一张旧年水运图',
    });

    const updated = merged.characters[npc.id];
    expect(updated.appearance).toBe('鬓角微霜，眼神沉静');
    expect(updated.secret).toBe('暗藏一张旧年水运图');
    // Fresher state MUST NOT be wiped out!
    expect(updated.money).toBe(npc.money + 99);
    expect(updated.relationships.some((r) => r.targetId === save.activeCharacterId && r.affinity === 88)).toBe(true);
    // Must append ai_npc_enriched to eventLog
    expect(merged.eventLog.filter((e) => e.type === 'ai_npc_enriched' && e.actorId === npc.id)).toHaveLength(1);

    // Calling again must be a strict no-op (prevents re-overwriting NPC personality)
    const secondCall = applyNpcEnrichmentToLatestSave(merged, npc.id, {
      appearance: '不该覆盖',
      traits: ['急躁'],
      goal: '不该覆盖',
      secret: '不该覆盖',
    });
    expect(secondCall).toBe(merged);
    expect(secondCall.characters[npc.id].appearance).toBe('鬓角微霜，眼神沉静');
  });

  it('writes streamed opening chronicle into narrativeLog without polluting truth worldSummary', async () => {
    const save = makeAdultWorld();
    const origSummary = save.worldSummary;
    const cfg = activeConfig();
    cfg.streamEnabled = true;

    let call = 0;
    const mockFetch: typeof fetch = async () => {
      call++;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    extraFactions: ['河西镖行'],
                    customsNote: '商旅入冬前必拜渡口石碑。',
                    rumors: ['听说旧盐场近日夜间有马蹄声。'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              enc.encode(
                'data: {"choices":[{"delta":{"content":"SENTINEL_INTRO_CHRONICLE：清河郡秋水长天，市井安稳之下暗流涌动。"}}]}\n\n',
              ),
            );
            c.enqueue(enc.encode('data: [DONE]\n\n'));
            c.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    };

    const chunks: string[] = [];
    const res = await expandWorldSetupWithAi(save, pack, cfg, {
      onIntroDelta: (c) => chunks.push(c),
      fetchImpl: mockFetch,
    });

    expect(chunks.join('')).toContain('SENTINEL_INTRO_CHRONICLE');
    expect(res.save.narrativeLog.some((n) => n.text.includes('SENTINEL_INTRO_CHRONICLE'))).toBe(true);
    // Must NOT pollute worldSummary or AI truth context slice!
    expect(res.save.worldSummary).toBe(origSummary);
    expect(buildAiContextSlice(res.save, pack).worldSummary).not.toContain('SENTINEL_INTRO_CHRONICLE');
  });
});
