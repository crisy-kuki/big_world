import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import {
  acceptQuest,
  commitQuestRoll,
  convertQuestsOnDeath,
  generateQuestOffers,
  getRequiredLocationForQuestStage,
  startQuestOption,
} from '@/engine/questEngine';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

function makeAdultSave(seed: string) {
  const pack = createFixtureEraPack();
  let save = createWorld({ seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' }, pack);
  save = spawnNewborn(save, pack);
  const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
  for (let i = 0; i < 4; i++) {
    save = chooseInfancyDomain(save, domains[i], pack);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return { save, pack };
}

describe('Quest engine & mid-quest death legacy conversion (Task 8, Review Focus #6)', () => {
  it('generates hooked quest offer, runs all 3 stages through pendingRoll, and settles rewards/facts', () => {
    let { save, pack } = makeAdultSave('quest-complete-seed');
    const offers = generateQuestOffers(save, pack);
    expect(offers.length).toBeGreaterThanOrEqual(1);
    expect(offers[0].hookText.length).toBeGreaterThan(0);

    save = acceptQuest(save, offers[0], pack);
    const quest = save.activeQuests[0];
    expect(quest.status).toBe('active');

    // Step through stages until completed/failed (clearing combat if triggered)
    let safety = 0;
    while (save.activeQuests[0].status === 'active' && safety < 6) {
      safety++;
      if (save.phase === 'combat') {
        save = { ...save, phase: 'adult', combatState: undefined };
      }
      const curQuest = save.activeQuests[0];
      const stage = pack.questArchetypes[0].stages.find((s) => s.id === curQuest.currentStageId)!;
      const reqLoc = getRequiredLocationForQuestStage(curQuest, pack);
      if (reqLoc && save.characters[save.activeCharacterId].locationId !== reqLoc) {
        const pc = save.characters[save.activeCharacterId];
        save = {
          ...save,
          characters: { ...save.characters, [pc.id]: { ...pc, locationId: reqLoc } },
        };
      }
      save = startQuestOption(save, curQuest.id, stage.options[0].id, pack);
      expect(save.pendingRoll?.purpose).toBe('quest');
      const res = commitQuestRoll(save, save.pendingRoll!.rollId, 'accept', pack);
      save = res.save;
    }

    expect(['completed', 'failed']).toContain(save.activeQuests[0].status);
    expect(save.eventLog.some((e) => e.type === 'quest_completed' || e.type === 'quest_failed')).toBe(true);
  });

  it('converts unfinished mid-quest into WorldFact and LegacyQuestHook on death (Review Focus #6)', () => {
    let { save, pack } = makeAdultSave('quest-death-seed');
    const offers = generateQuestOffers(save, pack);
    save = acceptQuest(save, offers[0], pack);

    // Advance 1 stage so quest is mid-way
    const q = save.activeQuests[0];
    save = startQuestOption(save, q.id, 's1_route', pack);
    save = commitQuestRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
    expect(save.activeQuests[0].currentStageId).toBe('s2');

    const { save: converted, createdHooks } = convertQuestsOnDeath(save, save.activeCharacterId, pack);
    expect(converted.activeQuests[0].status).toBe('abandoned_by_death');
    expect(createdHooks).toHaveLength(1);
    expect(converted.legacyHooks).toHaveLength(1);
    expect(converted.facts.some((f) => f.tags.includes('unfinished_quest'))).toBe(true);
  });
});
