import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { shiftGroupClout } from '@/engine/codexEngine';
import { chooseTakeover, settleDeath } from '@/engine/deathAndLegacy';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, commitQuestRoll, generateQuestOffers, startQuestOption } from '@/engine/questEngine';
import {
  buyAncestralEstate,
  getEstateAtLocation,
  openEstateCache,
  performRest,
  sealEstateCache,
} from '@/engine/sceneEngine';
import { runYearlyWorldTick } from '@/engine/timeAndSim';
import { applyWorldEventEffects } from '@/engine/worldDice';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

function makeAdultSave(seed = 'm2-seed') {
  const pack = loadAncientEraPack();
  let save = createWorld({ seed, eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' }, pack);
  save = spawnNewborn(save, pack);
  while (save.phase === 'infancy') {
    const choice = save.infancyState?.pendingChoiceOptions?.[0];
    save = chooseInfancyDomain(save, choice?.domain ?? 'weather', pack, choice?.id);
    save = commitInfancyRoll(save, save.pendingRoll!.rollId, 'accept', pack).save;
  }
  return { save, pack };
}

describe('Milestone 2: Ancestral Estates, Drifted Legend Quests, and Group Clout', () => {
  it('supports buying an ancestral estate, free rest, sealing/opening heirloom cache across generations, and war calamity ruin', () => {
    const { save, pack } = makeAdultSave('estate-seed');
    const pc = save.characters[save.activeCharacterId];

    let s: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          money: 400,
          hp: Math.max(1, pc.maxHp - 4),
          inventory: [
            { id: 'it_ring', name: '祖传玉扳指', category: 'heirloom', value: 60, description: '温润古玉' },
          ],
        },
      },
    };

    s = buyAncestralEstate(s, '清河·沈氏别院');
    const est = getEstateAtLocation(s, pc.locationId, true);
    expect(est?.name).toBe('清河·沈氏别院');
    expect(s.eventLog.some((e) => e.type === 'estate_founded')).toBe(true);

    // Resting at intact estate is free (0 silver)
    const moneyBeforeRest = s.characters[pc.id].money;
    const rested = performRest(s, pack);
    expect(rested.characters[pc.id].money).toBe(moneyBeforeRest);

    // Seal 1 heirloom item + <=60 char message into cache
    const sealed = sealEstateCache(rested, est!.id, ['it_ring'], '后人若归此院，切记善待乡邻。');
    expect(sealed.characters[pc.id].inventory.some((i) => i.id === 'it_ring')).toBe(false);
    expect(sealed.estates![0].cache?.items).toHaveLength(1);
    expect(sealed.estates![0].cache?.message).toBe('后人若归此院，切记善待乡邻。');

    // War crit_failure ruins the estate, but preserves the buried cache in the rubble
    const warEvent = pack.worldEvents.find((e) => e.domain === 'war' && e.tier === 'crit_failure')!;
    const ruined = applyWorldEventEffects(sealed, warEvent, pc.id, 'adult');
    expect(ruined.estates![0].status).toBe('ruined');
    expect(ruined.estates![0].cache?.items).toHaveLength(1);
    expect(ruined.eventLog.some((e) => e.type === 'estate_ruined')).toBe(true);

    // Next generation takes over and opens the cache from the ruins -> recovers item + gains +1 fate
    const dead = settleDeath(ruined, '旧伤不治', pack);
    const succId = dead.deathSettlementState!.candidates[0].characterId;
    let gen2 = chooseTakeover(dead, succId);
    gen2 = {
      ...gen2,
      phase: 'adult',
      aftermathState: undefined,
      characters: {
        ...gen2.characters,
        [succId]: { ...gen2.characters[succId], locationId: est!.locationId, fatePoints: 1 },
      },
    };
    const opened = openEstateCache(gen2, est!.id);
    expect(opened.characters[succId].inventory.some((i) => i.id === 'it_ring')).toBe(true);
    expect(opened.characters[succId].fatePoints).toBe(2);
    expect(opened.estates![0].cache).toBeUndefined();
    expect(opened.eventLog.some((e) => e.type === 'estate_cache_opened')).toBe(true);
  });

  it('auto-incubates a legacy legend quest from aged legends (>= 15y) and grants truth reveal + fate + renown on completion', () => {
    const { save, pack } = makeAdultSave('legend-quest-seed');
    const pc = save.characters[save.activeCharacterId];

    const agedSave: WorldSave = {
      ...save,
      year: save.year + 20,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, fatePoints: 1, reputation: 0 },
      },
      legends: [
        ...save.legends,
        {
          id: 'leg_old_hero',
          year: save.year,
          locationId: pc.locationId,
          subjectCharacterId: 'pc_prev',
          title: '寒江孤客之终',
          originalText: '先人曾于清河码头发下义米救活百户，后埋旧账于古槐之下。',
          tags: ['death', 'biography'],
        },
      ],
    };

    const offers = generateQuestOffers(agedSave, pack, undefined, 2);
    const legOffer = offers.find((o) => o.isLegacyLegendQuest && o.legendId === 'leg_old_hero');
    expect(legOffer).toBeDefined();
    expect(legOffer?.title).toContain('前世秘闻');

    let qSave = acceptQuest(agedSave, legOffer!, pack);
    const q = qSave.activeQuests.find((x) => x.status === 'active')!;
    expect(q.isLegacyLegendQuest).toBe(true);

    // Advance directly to a completing stage option and force success
    const arch = pack.questArchetypes.find((a) => a.id === q.archetypeId)!;
    const finalStage = arch.stages.find((st) =>
      st.options.some((op) => op.outcomes.success.nextStageId === 'COMPLETE'),
    )!;
    const winOpt = finalStage.options.find((op) => op.outcomes.success.nextStageId === 'COMPLETE')!;
    qSave = {
      ...qSave,
      activeQuests: qSave.activeQuests.map((x) =>
        x.id === q.id ? { ...x, currentStageId: finalStage.id } : x,
      ),
      characters: {
        ...qSave.characters,
        [pc.id]: { ...qSave.characters[pc.id], locationId: q.targetLocationId },
      },
    };
    qSave = startQuestOption(qSave, q.id, winOpt.id, pack);
    qSave = {
      ...qSave,
      pendingRoll: { ...qSave.pendingRoll!, tier: 'success', rawD20: 18, total: 20 },
    };
    const done = commitQuestRoll(qSave, qSave.pendingRoll!.rollId, 'accept', pack).save;
    expect(done.eventLog.some((e) => e.type === 'legend_quest_completed')).toBe(true);
    expect(done.legends.find((l) => l.id === 'leg_old_hero')?.tags).toContain('legend_quest_resolved');
    expect(done.characters[pc.id].fatePoints).toBe(2);
    expect(done.characters[pc.id].reputation).toBeGreaterThanOrEqual(12);
  });

  it('tracks group clout (declining/steady/rising) across shiftGroupClout, yearly ticks, and migrations', () => {
    const { save, pack } = makeAdultSave('clout-seed');
    const grp = save.groupCards.find((g) => Boolean(g.locationId)) ?? save.groupCards[0];
    expect(grp).toBeDefined();

    const risen = shiftGroupClout(save, grp.id, 1, '连年商路大兴');
    expect(risen.groupCards.find((g) => g.id === grp.id)?.clout).toBe('rising');
    expect(risen.eventLog.some((e) => e.type === 'group_clout_changed')).toBe(true);

    const declined = shiftGroupClout(shiftGroupClout(risen, grp.id, -1, '受挫'), grp.id, -1, '连遭横祸');
    expect(declined.groupCards.find((g) => g.id === grp.id)?.clout).toBe('declining');

    // Yearly ticks evolve group clout deterministically over several years
    let sim = save;
    for (let y = 0; y < 12; y++) {
      sim = runYearlyWorldTick(sim, pack).save;
    }
    expect(sim.eventLog.some((e) => e.type === 'group_clout_changed')).toBe(true);

    // migrateSave defaults missing clout to 'steady' and missing estates to []
    const legacyRaw = JSON.parse(JSON.stringify(save));
    delete legacyRaw.estates;
    for (const g of legacyRaw.groupCards) delete g.clout;
    const migrated = migrateSave(legacyRaw);
    expect(migrated.estates).toEqual([]);
    expect(migrated.groupCards.every((g) => g.clout === 'steady')).toBe(true);

    // Dispatch BUY_ESTATE command works end-to-end
    const rich: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [save.activeCharacterId]: { ...save.characters[save.activeCharacterId], money: 300 },
      },
    };
    const bought = dispatchGameCommand(rich, { type: 'BUY_ESTATE' }, pack).save;
    expect(bought.estates).toHaveLength(1);
  });
});
