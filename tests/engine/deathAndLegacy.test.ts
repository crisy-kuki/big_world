import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { BASELINE } from '@/engine/constants';
import {
  chooseReincarnate,
  chooseTakeover,
  getDriftedLegendText,
  settleDeath,
} from '@/engine/deathAndLegacy';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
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

describe('Death settlement, anti-exploit takeover, isolated death fallback, and legend drift (Task 10)', () => {
  it('excludes unbonded elite NPCs and spawns discoverers when dying isolated in wilderness (Review Focus #3)', () => {
    let { save, pack } = makeAdultSave('isolated-death-seed');
    const pcId = save.activeCharacterId;

    // Put PC as destitute alone in a wilderness node, and place only an unbonded gentry elite there
    const wildLocId = 'loc_wild_4';
    const updatedChars = { ...save.characters };
    // Move all NPCs far away or mark them shallow, except one unbonded gentry at wildLocId
    let eliteId = '';
    for (const id of Object.keys(updatedChars)) {
      if (id === pcId) continue;
      if (!eliteId) {
        eliteId = id;
        updatedChars[id] = {
          ...updatedChars[id],
          socialClass: 'gentry',
          locationId: wildLocId,
          relationships: [],
          depth: 'full',
        };
      } else {
        updatedChars[id] = {
          ...updatedChars[id],
          depth: 'shallow', // shallow NPCs must not enter candidates
        };
      }
    }
    updatedChars[pcId] = {
      ...updatedChars[pcId],
      socialClass: 'destitute',
      locationId: wildLocId,
      fatePoints: 3,
    };
    save = { ...save, characters: updatedChars };

    const deadSave = settleDeath(save, '荒野失足坠谷', pack);
    expect(deadSave.phase).toBe('death_settlement');
    const ds = deadSave.deathSettlementState!;
    expect(ds.candidates.length).toBeGreaterThanOrEqual(2);
    // Unbonded gentry elite must be filtered out!
    expect(ds.candidates.some((c) => c.characterId === eliteId)).toBe(false);
    // Discoverers spawned!
    expect(ds.candidates.some((c) => c.isDiscoverer)).toBe(true);

    // Takeover caps fate points at 1 and enters aftermath phase
    const taken = chooseTakeover(deadSave, ds.candidates[0].characterId);
    expect(taken.phase).toBe('aftermath');
    expect(taken.characters[taken.activeCharacterId].fatePoints).toBeLessThanOrEqual(BASELINE.takeoverFateCap);
    expect(taken.aftermathState?.deceasedId).toBe(pcId);
  });

  it('drifts legend text after 15+ years and reincarnates with fate cap 2 while preserving traces & legends', () => {
    const { save, pack } = makeAdultSave('reincarnate-seed');
    const pcId = save.activeCharacterId;
    const deadSave = settleDeath(save, '疫病不治', pack);
    const deathYear = deadSave.year;
    const deathLegend = deadSave.legends[deadSave.legends.length - 1];

    // Before 15 years -> original text
    expect(getDriftedLegendText(deathLegend, deathYear + 5, pack)).toBe(deathLegend.originalText);
    // After 20 years -> drifted template
    expect(getDriftedLegendText(deathLegend, deathYear + 20, pack)).not.toBe(deathLegend.originalText);

    const reincarnated = chooseReincarnate(deadSave, pack);
    expect(reincarnated.phase).toBe('infancy');
    expect(reincarnated.year).toBeGreaterThanOrEqual(deathYear + BASELINE.reincarnateJumpMin);
    expect(reincarnated.traces.length).toBeGreaterThanOrEqual(1);
    expect(reincarnated.biographies).toHaveLength(1);
    expect(reincarnated.characters[reincarnated.activeCharacterId].fatePoints).toBeLessThanOrEqual(
      BASELINE.reincarnateFateCap,
    );
    expect(reincarnated.infancyState?.predecessorId).toBe(pcId);
  });
});
