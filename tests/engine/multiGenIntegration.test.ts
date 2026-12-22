import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { settleDeath } from '@/engine/deathAndLegacy';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { generateQuestOffers } from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

describe('Multi-generation end-to-end pure engine integration (Task 10)', () => {
  it('completes 3 generations: birth -> mid-quest death -> takeover aftermath + legacy hook -> death -> reincarnate + skip + inspect trace', () => {
    const pack = createFixtureEraPack();
    let save = createWorld(
      {
        seed: 'three-gen-e2e',
        eraId: 'ancient',
        presetId: 'stable_county',
        chaos: 'unrest',
        customBackground: { premise: '江南久旱，粮价飞涨。', dynastyName: '大周' },
      },
      pack,
    );
    save = spawnNewborn(save, pack);

    // Gen 1: Infancy (4 rounds)
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    for (let i = 0; i < 4; i++) {
      save = dispatchGameCommand(save, { type: 'INFANCY_CHOOSE_DOMAIN', domain: domains[i] }, pack).save;
      save = dispatchGameCommand(
        save,
        { type: 'RESOLVE_PENDING_ROLL', rollId: save.pendingRoll!.rollId, decision: 'accept' },
        pack,
      ).save;
    }
    expect(save.phase).toBe('adult');
    expect(save.generation).toBe(1);
    const gen1Id = save.activeCharacterId;
    const gen1LocId = save.characters[gen1Id].locationId;

    // Accept quest & advance 1 stage, then die mid-quest
    const offers = generateQuestOffers(save, pack);
    save = dispatchGameCommand(save, { type: 'ACCEPT_QUEST', offer: offers[0] }, pack).save;
    save = dispatchGameCommand(
      save,
      { type: 'QUEST_OPTION', questId: save.activeQuests[0].id, optionId: 's1_route' },
      pack,
    ).save;
    save = dispatchGameCommand(
      save,
      { type: 'RESOLVE_PENDING_ROLL', rollId: save.pendingRoll!.rollId, decision: 'accept' },
      pack,
    ).save;

    // Settle Gen 1 death mid-quest
    save = settleDeath(save, '遭山匪伏击重伤身亡', pack);
    expect(save.phase).toBe('death_settlement');
    expect(save.legacyHooks).toHaveLength(1);
    expect(save.biographies).toHaveLength(1);

    // Gen 2: Takeover nearest candidate -> aftermath -> bury + loot + accept legacy -> leave to adult
    const candId = save.deathSettlementState!.candidates[0].characterId;
    save = dispatchGameCommand(save, { type: 'CHOOSE_TAKEOVER', candidateId: candId }, pack).save;
    expect(save.phase).toBe('aftermath');
    expect(save.generation).toBe(2);
    expect(save.aftermathState?.legacyHook).toBeDefined();

    save = dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'loot' }, pack).save;
    save = dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'bury' }, pack).save;
    save = dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'accept_legacy' }, pack).save;
    save = dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'leave' }, pack).save;
    expect(save.phase).toBe('adult');
    expect(save.traces.some((t) => t.ownerCharacterId === gen1Id && t.kind === 'grave')).toBe(true);
    expect(save.activeQuests.some((q) => q.status === 'active' && q.title.includes('遗愿'))).toBe(true);

    // Gen 2 passes years then dies
    save = dispatchGameCommand(save, { type: 'START_PASSING_YEARS', years: 2 }, pack).save;
    if (save.pendingRoll) {
      save = dispatchGameCommand(
        save,
        { type: 'RESOLVE_PENDING_ROLL', rollId: save.pendingRoll.rollId, decision: 'accept' },
        pack,
      ).save;
    }
    if (save.phase === 'passing_years') {
      save = dispatchGameCommand(save, { type: 'CONFIRM_PASSING_YEARS' }, pack).save;
    }
    if (save.phase !== 'death_settlement') {
      save = settleDeath(save, '积劳成疾而终', pack);
    }
    expect(save.biographies).toHaveLength(2);

    // Gen 3: Reincarnate -> skip infancy -> inspect Gen 1's grave
    save = dispatchGameCommand(save, { type: 'CHOOSE_REINCARNATE' }, pack).save;
    expect(save.phase).toBe('infancy');
    expect(save.generation).toBe(3);

    save = dispatchGameCommand(save, { type: 'INFANCY_SKIP' }, pack).save;
    expect(save.phase).toBe('adult');

    // Move Gen 3 to Gen 1's death location to inspect the grave trace
    const gen3Id = save.activeCharacterId;
    save = {
      ...save,
      characters: {
        ...save.characters,
        [gen3Id]: { ...save.characters[gen3Id], locationId: gen1LocId },
      },
    };
    const gen1Trace = save.traces.find((t) => t.ownerCharacterId === gen1Id)!;
    save = dispatchGameCommand(
      save,
      { type: 'INTERACT_TRACE', traceId: gen1Trace.id, verb: 'inspect' },
      pack,
    ).save;
    expect(save.traces.find((t) => t.id === gen1Trace.id)!.inspected).toBe(true);
    expect(save.legends.length).toBeGreaterThanOrEqual(3);
  });
});
