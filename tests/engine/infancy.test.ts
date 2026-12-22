import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { BASELINE, computeMaxHp } from '@/engine/constants';
import { chooseInfancyDomain, commitInfancyRoll, skipInfancy, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import type { WorldDomain } from '@/types/world';

describe('Birth, infancy, and world dice (Task 4)', () => {
  const pack = createFixtureEraPack();

  it('runs 4 infancy rounds via pendingRoll and produces full adulthood outputs', () => {
    let save = createWorld(
      { seed: 'infancy-seed-1', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);

    const pcId = save.activeCharacterId;
    expect(save.phase).toBe('infancy');
    expect(save.generation).toBe(1);
    expect(save.characters[pcId].family.parentIds).toHaveLength(2);
    expect(save.characters[pcId].fatePoints).toBe(BASELINE.startingFatePoints);

    const domains: WorldDomain[] = ['weather', 'health', 'war', 'wildlife'];
    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, domains[i], pack);
      expect(save.pendingRoll).not.toBeNull();
      expect(save.pendingRoll!.purpose).toBe('infancy');

      // On round 2, spend a fate point if not already crit_success
      const decision = i === 1 && save.pendingRoll!.canUseFate ? 'shift_tier' : 'accept';
      const res = commitInfancyRoll(save, save.pendingRoll!.rollId, decision, pack);
      save = res.save;
      expect(save.pendingRoll).toBeNull();
      if (i < 3) {
        expect(res.roundSummary.becameAdult).toBe(false);
        expect(save.phase).toBe('infancy');
      } else {
        expect(res.roundSummary.becameAdult).toBe(true);
        expect(save.phase).toBe('adult');
      }
    }

    const adult = save.characters[pcId];
    expect(save.year - adult.birthYear).toBe(BASELINE.adulthoodAge);
    expect(adult.status).toBe('alive');
    expect(adult.backgroundCard).toBeDefined();
    expect(adult.backgroundCard!.closeNpcIds.length).toBeGreaterThanOrEqual(1);
    expect(adult.inventory.length).toBeGreaterThanOrEqual(1);
    expect(adult.wish).toBeDefined();
    expect(adult.money).toBeGreaterThan(0);
    expect(adult.maxHp).toBe(computeMaxHp(adult.attributes.physique, adult.conditions));
    expect(Object.values(adult.skills).some((v) => v >= 1)).toBe(true);
  });

  it('never kills the character during infancy even on repeated health failures', () => {
    let save = createWorld(
      { seed: 'infancy-health-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'chaotic' },
      pack,
    );
    save = spawnNewborn(save, pack);

    for (let i = 0; i < 4; i++) {
      save = chooseInfancyDomain(save, 'health', pack);
      save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
      const pc = save.characters[save.activeCharacterId];
      expect(pc.status).toBe('alive');
      expect(pc.hp).toBeGreaterThanOrEqual(1);
    }
    expect(save.phase).toBe('adult');
  });

  it('forbids skipping infancy in generation 1, and allows deterministic skip in generation 2+', () => {
    let save = createWorld(
      { seed: 'skip-seed', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' },
      pack,
    );
    save = spawnNewborn(save, pack);
    expect(() => skipInfancy(save, pack)).toThrow(/第一世不可跳过/);

    // Spawn generation 2 as reincarnation
    const predId = save.activeCharacterId;
    const gen2 = spawnNewborn(save, pack, {
      isReincarnation: true,
      predecessorId: predId,
      carriedFatePoints: 2,
    });
    expect(gen2.generation).toBe(2);
    expect(gen2.infancyState?.isReincarnation).toBe(true);

    const skipped = skipInfancy(gen2, pack);
    expect(skipped.phase).toBe('adult');
    expect(skipped.characters[skipped.activeCharacterId].backgroundCard).toBeDefined();
    expect(skipped.eventLog.some((e) => e.type === 'infancy_skipped')).toBe(true);
  });
});
