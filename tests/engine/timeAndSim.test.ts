import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { BASELINE } from '@/engine/constants';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { evaluateStoryteller, recordStorytellerOutcome } from '@/engine/storyteller';
import {
  advanceDays,
  commitLongevityRoll,
  confirmPassingYears,
  enterPassingYears,
  recordSkillExperience,
  runYearlyWorldTick,
} from '@/engine/timeAndSim';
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

describe('Time, passing years, aging, skill growth, and storyteller (Task 7)', () => {
  it('maintains living core NPC population within [24, 60] across 100 simulated years (Review Focus #4)', () => {
    const { save: initial, pack } = makeAdultSave('pop-homeostasis-100y');
    let save = initial;

    for (let y = 1; y <= 100; y++) {
      save = runYearlyWorldTick(save, pack).save;
      if (y % 10 === 0) {
        const livingCore = Object.values(save.characters).filter(
          (c) => c.status === 'alive' && c.depth === 'full' && !c.isPlayerControlled,
        ).length;
        expect(livingCore).toBeGreaterThanOrEqual(24);
        expect(livingCore).toBeLessThanOrEqual(60);
      }
    }
  });

  it('triggers elderly longevity pendingRoll at age 50+ and supports passing years confirmation', () => {
    let { save, pack } = makeAdultSave('aging-seed');
    const pcId = save.activeCharacterId;

    // Fast-forward PC birthYear so PC is 49 -> after 2 passing years PC is 51
    save = {
      ...save,
      characters: {
        ...save.characters,
        [pcId]: {
          ...save.characters[pcId],
          birthYear: save.year - 49,
        },
      },
    };

    const entered = enterPassingYears(save, 2, pack);
    save = entered.save;
    expect(save.phase).toBe('passing_years');
    expect(save.passingYearsState?.awaitingLongevityCheck).toBe(true);
    expect(save.pendingRoll?.purpose).toBe('longevity');

    const rollId = save.pendingRoll!.rollId;
    const { save: afterLongevity, survived } = commitLongevityRoll(save, rollId, 'accept');
    expect(afterLongevity.pendingRoll).toBeNull();
    expect(afterLongevity.passingYearsState?.awaitingLongevityCheck).toBe(false);
    if (survived) {
      const backAdult = confirmPassingYears(afterLongevity);
      expect(backAdult.phase).toBe('adult');
    } else {
      expect(afterLongevity.passingYearsState?.pendingDeathCause).toBeDefined();
    }
  });

  it('grows skill rank by +1 per 2 exp and caps at +3', () => {
    let { save } = makeAdultSave('skill-exp-seed');
    const pcId = save.activeCharacterId;
    save = {
      ...save,
      characters: {
        ...save.characters,
        [pcId]: {
          ...save.characters[pcId],
          skills: { ...save.characters[pcId].skills, medicine: 1 },
          skillProgress: {},
        },
      },
    };

    save = recordSkillExperience(save, pcId, 'medicine', 1);
    expect(save.characters[pcId].skills.medicine).toBe(1);
    expect(save.characters[pcId].skillProgress.medicine).toBe(1);

    save = recordSkillExperience(save, pcId, 'medicine', 1);
    expect(save.characters[pcId].skills.medicine).toBe(2);

    // Push past cap +3
    save = recordSkillExperience(save, pcId, 'medicine', 4);
    expect(save.characters[pcId].skills.medicine).toBe(BASELINE.skillMax);
  });

  it('advances days across seasons/years and storyteller enters relief mode under high tension', () => {
    let { save, pack } = makeAdultSave('st-seed');
    const startYear = save.year;
    save = advanceDays(save, 400, pack);
    expect(save.year).toBe(startYear + 1);
    expect(save.season).toBe('spring');

    save = recordStorytellerOutcome(save, 'crit_failure', false);
    save = recordStorytellerOutcome(save, 'crit_failure', false);
    save = recordStorytellerOutcome(save, 'crit_failure', false);
    const dir = evaluateStoryteller(save);
    expect(dir.reliefMode).toBe(true);
    expect(dir.preferredDifficulty).toBe('easy');
  });
});
