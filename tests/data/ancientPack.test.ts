import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptQuest } from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import type { RollTier, WorldDomain } from '@/types/world';

describe('Ancient Era Pack MVP Content Validation (Task 14)', () => {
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

  it('has 5 valid 3-stage MVP quest archetypes with zero broken stage links and playable simulation', () => {
    expect(pack.questArchetypes).toHaveLength(5);

    for (const arch of pack.questArchetypes) {
      const stageIds = new Set(arch.stages.map((s) => s.id));
      expect(arch.stages.length).toBeGreaterThanOrEqual(3);
      for (const stage of arch.stages) {
        for (const opt of stage.options) {
          for (const tier of ['crit_failure', 'failure', 'success', 'crit_success'] as const) {
            const next = opt.outcomes[tier].nextStageId;
            expect(
              next === 'COMPLETE' || next === 'FAIL' || stageIds.has(next),
              `Broken stage link in ${arch.id}/${stage.id}/${opt.id}/${tier} -> ${next}`,
            ).toBe(true);
          }
        }
      }
    }

    // Play through each of the 5 archetypes in the real engine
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
      while (save.activeQuests[0].status === 'active' && save.phase !== 'death_settlement' && guard < 12) {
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
        const curStage = arch.stages.find((s) => s.id === save.activeQuests[0].currentStageId)!;
        save = dispatchGameCommand(
          save,
          { type: 'QUEST_OPTION', questId: save.activeQuests[0].id, optionId: curStage.options[0].id },
          pack,
        ).save;
      }

      expect(['completed', 'failed', 'abandoned_by_death']).toContain(save.activeQuests[0].status);
    }
  });
});
