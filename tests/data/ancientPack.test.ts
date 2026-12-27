import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, generateQuestOffers, getRequiredLocationForQuestStage } from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import type { RollTier, WorldDomain } from '@/types/world';

describe('Ancient Era Pack Full Phase-1 Content Validation (Task 14 + Task 15)', () => {
  const pack = loadAncientEraPack();

  it('has 3 distinct preset backgrounds and >= 3 world events per domain per tier + reincarnation events', () => {
    expect(pack.presets).toHaveLength(3);
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    const tiers: RollTier[] = ['crit_failure', 'failure', 'success', 'crit_success'];

    for (const d of domains) {
      for (const t of tiers) {
        const matches = pack.worldEvents.filter(
          (e) => e.domain === d && e.tier === t && e.phases.includes('infancy'),
        );
        expect(matches.length, `Expected >= 3 events for ${d}/${t}`).toBeGreaterThanOrEqual(3);
      }
    }

    const reincEvents = pack.worldEvents.filter((e) => e.phases.includes('reincarnation'));
    expect(reincEvents.length).toBeGreaterThanOrEqual(3);
  });

  it('has 10 valid quest archetypes with reachable COMPLETE/FAIL paths, valid placeholders, and full engine playability', () => {
    expect(pack.questArchetypes).toHaveLength(10);

    const expectedArchetypes = [
      '送货',
      '寻人',
      '纠纷调解',
      '狩猎驱兽',
      '调查旧案',
      '营救',
      '护送',
      '寻物',
      '医治',
      '讨债/复仇',
    ];
    expect(pack.questArchetypes.map((a) => a.archetype)).toEqual(expectedArchetypes);

    const allowedVars = new Set(['target', 'giver', 'region']);
    const checkPlaceholders = (text: string, ctx: string) => {
      const matches = text.matchAll(/\{(\w+)\}/g);
      for (const m of matches) {
        expect(allowedVars.has(m[1]), `Unexpected placeholder {${m[1]}} in ${ctx}`).toBe(true);
      }
    };

    for (const arch of pack.questArchetypes) {
      checkPlaceholders(arch.titleTemplate, `${arch.id}.titleTemplate`);
      checkPlaceholders(arch.summaryTemplate, `${arch.id}.summaryTemplate`);

      const stageIds = new Set(arch.stages.map((s) => s.id));
      expect(arch.stages.length).toBeGreaterThanOrEqual(3);

      // BFS reachability from stage[0] to verify both COMPLETE and FAIL are reachable
      const reachable = new Set<string>([arch.stages[0].id]);
      const queue = [arch.stages[0].id];
      let canComplete = false;
      let canFail = false;

      while (queue.length > 0) {
        const sid = queue.shift()!;
        const stage = arch.stages.find((s) => s.id === sid)!;
        checkPlaceholders(stage.description, `${arch.id}.${sid}.description`);

        for (const opt of stage.options) {
          for (const tier of ['crit_failure', 'failure', 'success', 'crit_success'] as const) {
            const next = opt.outcomes[tier].nextStageId;
            expect(
              next === 'COMPLETE' || next === 'FAIL' || stageIds.has(next),
              `Broken stage link in ${arch.id}/${stage.id}/${opt.id}/${tier} -> ${next}`,
            ).toBe(true);

            if (next === 'COMPLETE') canComplete = true;
            else if (next === 'FAIL') canFail = true;
            else if (!reachable.has(next)) {
              reachable.add(next);
              queue.push(next);
            }
          }
        }
      }

      expect(canComplete, `${arch.id} cannot reach COMPLETE`).toBe(true);
      expect(canFail, `${arch.id} cannot reach FAIL`).toBe(true);
    }

    // Play through each of the 10 archetypes end-to-end in the real engine
    for (const arch of pack.questArchetypes) {
      let save = createWorld(
        { seed: `play-${arch.id}`, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
        pack,
      );
      save = spawnNewborn(save, pack);
      const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
      for (let i = 0; i < 4; i++) {
        save = chooseInfancyDomain(save, domains[i], pack);
        save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
      }

      const giver = Object.values(save.characters).find((c) => !c.isPlayerControlled && c.status === 'alive')!;
      save = acceptQuest(
        save,
        {
          archetypeId: arch.id,
          title: arch.titleTemplate.replace('{target}', '青石镇'),
          summary: arch.summaryTemplate,
          giverNpcId: giver.id,
          giverName: giver.name,
          hookText: '测试钩子',
          targetLocationId: 'loc_town_1',
          difficultyLabel: '普通',
          rewardMoney: arch.rewardMoney,
        },
        pack,
      );

      let guard = 0;
      while (save.activeQuests[0].status === 'active' && save.phase !== 'death_settlement' && guard < 16) {
        guard++;
        if (save.pendingRoll) {
          save = dispatchGameCommand(
            save,
            { type: 'RESOLVE_PENDING_ROLL', rollId: save.pendingRoll.rollId, decision: 'accept' },
            pack,
          ).save;
          continue;
        }
        if (save.phase === 'combat') {
          save = dispatchGameCommand(save, { type: 'COMBAT_ACTION', stance: 'flee' }, pack).save;
          continue;
        }
        const curQuest = save.activeQuests[0];
        const requiredLocId = getRequiredLocationForQuestStage(curQuest, pack);
        if (requiredLocId && save.characters[save.activeCharacterId].locationId !== requiredLocId) {
          save = dispatchGameCommand(
            save,
            { type: 'TRAVEL', destLocationId: requiredLocId, multiHop: true },
            pack,
          ).save;
          continue;
        }
        const curStage = arch.stages.find((s) => s.id === curQuest.currentStageId)!;
        save = dispatchGameCommand(
          save,
          { type: 'QUEST_OPTION', questId: curQuest.id, optionId: curStage.options[0].id },
          pack,
        ).save;
      }

      expect(['completed', 'failed', 'abandoned_by_death']).toContain(save.activeQuests[0].status);
    }
  });

  it('offers varied quests across different settlements from the 10-archetype catalog', () => {
    let save = createWorld(
      { seed: 'variety-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'unrest' },
      pack,
    );
    save = spawnNewborn(save, pack);
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, domains[i], pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    }

    const pcId = save.activeCharacterId;
    const seenArchetypes = new Set<string>();
    for (const loc of save.map.locations.filter((l) => l.kind !== 'wilderness')) {
      const moved = {
        ...save,
        characters: {
          ...save.characters,
          [pcId]: { ...save.characters[pcId], locationId: loc.id },
        },
      };
      const offers = generateQuestOffers(moved, pack, undefined, 2);
      for (const o of offers) seenArchetypes.add(o.archetypeId);
    }
    expect(seenArchetypes.size).toBeGreaterThanOrEqual(4);
  });
});
