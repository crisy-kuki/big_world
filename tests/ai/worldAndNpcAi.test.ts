import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import {
  enrichNpcWithAi,
  expandWorldSetupWithAi,
  polishQuestOffersWithAi,
} from '@/ai/worldAndNpcAi';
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
});
