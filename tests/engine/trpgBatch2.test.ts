import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { BASELINE } from '@/engine/constants';
import { buildAiContextSlice } from '@/engine/contextBuilder';
import { chooseReincarnate, settleDeath } from '@/engine/deathAndLegacy';
import { evaluateRollCircumstances, resolvePendingRoll, startSkillCheck } from '@/engine/dice';
import { dispatchGameCommand } from '@/engine/gameController';
import {
  chooseInfancyDomain,
  commitInfancyRoll,
  spawnNewborn,
  startQuickPredecessorEcho,
} from '@/engine/infancy';
import { acceptQuest, commitQuestRoll, getRequiredLocationForQuestStage, startQuestOption } from '@/engine/questEngine';
import {
  buildCurrentScene,
  findShortestPath,
  performTraitRoleplay,
  talkToNpc,
  travelRouteToLocation,
} from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

function makeAdultSave(seed = 'batch2-seed') {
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

describe('TRPG Batch 2 (Unified Adv/Disadv, Trait Roleplay, Quest Location Binding + Direct Travel, Quick Predecessor Echo)', () => {
  it('maps traits, items, scars/low HP, local group standing, and uncovered NPC secrets onto unified advantage/disadvantage and cancels cleanly', () => {
    const { save, pack } = makeAdultSave('adv-disadv-seed');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId,
    )!;

    // 1. Advantage from trait + heirloom + local group + known NPC secret
    const advSave: WorldSave = {
      ...save,
      knownSecretNpcIds: [npc.id],
      groupCards: [
        ...(save.groupCards ?? []),
        {
          id: 'grp_local_test',
          name: '青石乡商会',
          locationId: pc.locationId,
          sharedTraits: ['精明'],
          description: '测试本地群体',
          source: 'world_setup',
          userEdited: false,
          discoveredYear: save.year,
        },
      ],
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          traits: ['豪爽'],
          groupIds: ['grp_local_test'],
          conditions: [],
          inventory: [
            { id: 'itm_heir', name: '祖传玉佩', category: 'heirloom', value: 40, description: '温润玉佩' },
          ],
        },
      },
    };
    const advCirc = evaluateRollCircumstances(advSave, advSave.characters[pc.id], {
      attribute: 'charm',
      skill: 'persuasion',
      targetNpcId: npc.id,
      locationId: pc.locationId,
    });
    expect(advCirc.mode).toBe('advantage');
    expect(advCirc.advantageReasons.some((r) => r.includes('豪爽'))).toBe(true);
    expect(advCirc.advantageReasons.some((r) => r.includes('祖传玉佩'))).toBe(true);
    expect(advCirc.advantageReasons.some((r) => r.includes('青石乡商会'))).toBe(true);
    expect(advCirc.advantageReasons.some((r) => r.includes(npc.name))).toBe(true);

    // 2. Disadvantage from scar + trait on physical check
    const disSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          traits: ['急躁'],
          inventory: [],
          conditions: [{ id: 'c_scar', name: '旧刀伤', kind: 'scar', maxHpPenalty: 2 }],
        },
      },
    };
    const disCirc = evaluateRollCircumstances(disSave, disSave.characters[pc.id], {
      attribute: 'agility',
      skill: 'stealth',
      locationId: pc.locationId,
    });
    expect(disCirc.mode).toBe('disadvantage');
    expect(disCirc.traitDisadvantage).toBe('急躁');
    expect(disCirc.disadvantageReasons.some((r) => r.includes('旧刀伤'))).toBe(true);

    // 3. Cancellation when both advantage & disadvantage apply
    const cancelSave: WorldSave = {
      ...disSave,
      characters: {
        ...disSave.characters,
        [pc.id]: {
          ...disSave.characters[pc.id],
          inventory: [
            { id: 'itm_tool', name: '夜行钩爪', category: 'tool', value: 25, description: '轻巧钩索' },
          ],
        },
      },
    };
    const cancelCirc = evaluateRollCircumstances(cancelSave, cancelSave.characters[pc.id], {
      attribute: 'agility',
      skill: 'stealth',
      locationId: pc.locationId,
    });
    expect(cancelCirc.advantageReasons.length).toBeGreaterThan(0);
    expect(cancelCirc.disadvantageReasons.length).toBeGreaterThan(0);
    expect(cancelCirc.mode).toBe('normal');

    // 4. Rolling with advantage takes max(d1, d2); disadvantage takes min(d1, d2); reroll preserves mode; survives migrateSave
    const startedAdv = startSkillCheck(advSave, {
      purpose: 'adult_action',
      label: '测试优势骰',
      actorId: pc.id,
      attribute: 'charm',
      skill: 'persuasion',
      difficulty: 'normal',
      rollMode: 'advantage',
      advantageReasons: advCirc.advantageReasons,
    });
    expect(startedAdv.pendingRoll?.rollMode).toBe('advantage');
    expect(startedAdv.pendingRoll?.d20Rolls).toHaveLength(2);
    expect(startedAdv.pendingRoll?.rawD20).toBe(
      Math.max(startedAdv.pendingRoll!.d20Rolls![0], startedAdv.pendingRoll!.d20Rolls![1]),
    );
    expect(() => migrateSave(startedAdv)).not.toThrow();

    const startedDis = startSkillCheck(
      {
        ...disSave,
        characters: { ...disSave.characters, [pc.id]: { ...disSave.characters[pc.id], fatePoints: 2 } },
      },
      {
        purpose: 'adult_action',
        label: '测试劣势骰',
        actorId: pc.id,
        attribute: 'agility',
        skill: 'stealth',
        difficulty: 'normal',
        rollMode: 'disadvantage',
        disadvantageReasons: disCirc.disadvantageReasons,
      },
    );
    expect(startedDis.pendingRoll?.d20Rolls).toHaveLength(2);
    expect(startedDis.pendingRoll?.rawD20).toBe(
      Math.min(startedDis.pendingRoll!.d20Rolls![0], startedDis.pendingRoll!.d20Rolls![1]),
    );
    // Reroll with fate preserves disadvantage 2d20 pick-low
    const forcedNotCrit: WorldSave = {
      ...startedDis,
      pendingRoll: { ...startedDis.pendingRoll!, tier: 'failure', canUseFate: true },
    };
    const rerolled = resolvePendingRoll(forcedNotCrit, forcedNotCrit.pendingRoll!.rollId, 'reroll');
    expect(rerolled.resolved.rollMode).toBe('disadvantage');
    expect(rerolled.resolved.d20Rolls).toHaveLength(2);
    expect(rerolled.resolved.rawD20).toBe(
      Math.min(rerolled.resolved.d20Rolls![0], rerolled.resolved.d20Rolls![1]),
    );

    // 5. Intimidate success stores NPC in knownSecretNpcIds and grants advantage on next persuade against same NPC
    const intim = talkToNpc(
      {
        ...save,
        characters: {
          ...save.characters,
          [pc.id]: { ...pc, traits: [], inventory: [], reputation: 0 },
        },
      },
      npc.id,
      'intimidate',
      pack,
    );
    const forcedIntimWin: WorldSave = {
      ...intim,
      pendingRoll: { ...intim.pendingRoll!, rawD20: 19, tier: 'success' },
    };
    const afterIntim = dispatchGameCommand(
      forcedIntimWin,
      { type: 'RESOLVE_PENDING_ROLL', rollId: forcedIntimWin.pendingRoll!.rollId, decision: 'accept' },
      pack,
    ).save;
    expect(afterIntim.knownSecretNpcIds).toContain(npc.id);

    const followUpPersuade = talkToNpc(afterIntim, npc.id, 'persuade', pack);
    expect(followUpPersuade.pendingRoll?.rollMode).toBe('advantage');
    expect(followUpPersuade.pendingRoll?.advantageReasons?.some((r) => r.includes(npc.name))).toBe(true);
  });

  it('rewards fate points via active trait roleplay (with seasonal cooldown & cap) and passive trait-disadvantage acceptance', () => {
    const { save, pack } = makeAdultSave('trait-fate-seed');
    const pc = save.characters[save.activeCharacterId];

    const lowFateSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          traits: ['急躁'],
          fatePoints: 0,
          money: 80,
          inventory: [],
          conditions: [],
        },
      },
    };

    // Scene exposes active roleplay button when fate < maxFatePoints
    const scene1 = buildCurrentScene(lowFateSave, pack);
    const rpAction = scene1.actions.find((a) => a.kind === 'roleplay_trait');
    expect(rpAction).toBeDefined();
    expect(rpAction?.payload.traitName).toBe('急躁');

    const afterRp = performTraitRoleplay(lowFateSave, '急躁', pack);
    expect(afterRp.characters[pc.id].fatePoints).toBe(1);
    expect(afterRp.eventLog.some((e) => e.type === 'trait_roleplay')).toBe(true);

    // Same-season cooldown prevents farming active roleplay twice
    expect(() => performTraitRoleplay(afterRp, '急躁', pack)).toThrow(/本季/);

    // Passive reward: accepting a quest check with trait-imposed disadvantage grants +1 fate point (up to cap)
    const npc = Object.values(afterRp.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId,
    )!;
    const arch = pack.questArchetypes[0];
    // Find a stage option with skill 'persuasion' or 'stealth' or 'craft' so '急躁' triggers disadvantage
    const disadvStage = arch.stages.find((s) =>
      s.options.some((o) => o.skill === 'persuasion' || o.skill === 'stealth' || o.skill === 'craft'),
    )!;
    const disadvOpt = disadvStage.options.find(
      (o) => o.skill === 'persuasion' || o.skill === 'stealth' || o.skill === 'craft',
    )!;

    let qSave = acceptQuest(
      afterRp,
      {
        archetypeId: arch.id,
        title: '性格试炼委托',
        summary: '测试性格劣势得命运点',
        giverNpcId: npc.id,
        giverName: npc.name,
        hookText: '',
        targetLocationId: pc.locationId,
        difficultyLabel: '普通',
        rewardMoney: arch.rewardMoney,
      },
      pack,
    );
    qSave = {
      ...qSave,
      activeQuests: qSave.activeQuests.map((q) => ({ ...q, currentStageId: disadvStage.id })),
    };
    qSave = startQuestOption(qSave, qSave.activeQuests[0].id, disadvOpt.id, pack);
    expect(qSave.pendingRoll?.rollMode).toBe('disadvantage');
    expect(qSave.pendingRoll?.context.traitDisadvantage).toBe('急躁');

    const committed = commitQuestRoll(qSave, qSave.pendingRoll!.rollId, 'accept', pack);
    expect(committed.save.characters[pc.id].fatePoints).toBe(2);
    expect(committed.save.characters[pc.id].fatePoints).toBeLessThanOrEqual(BASELINE.maxFatePoints);
  });

  it('binds remote quest stages to targetLocationId and provides one-click multi-hop direct travel', () => {
    const { save, pack } = makeAdultSave('quest-travel-seed');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId,
    )!;
    // Pick a distant location (preferably 2+ hops if available, otherwise any other location)
    const otherLocs = save.map.locations.filter((l) => l.id !== pc.locationId);
    const farLoc =
      otherLocs.find((l) => (findShortestPath(save.map, pc.locationId, l.id)?.path.length ?? 0) >= 3) ??
      otherLocs[0];
    expect(farLoc).toBeDefined();

    const arch = pack.questArchetypes[0];
    const remoteStage = arch.stages.find((s) => s.locationHint !== 'current')!;
    expect(remoteStage).toBeDefined();

    let qSave = acceptQuest(
      save,
      {
        archetypeId: arch.id,
        title: '远赴委托',
        summary: '测试地点绑定与直赴',
        giverNpcId: npc.id,
        giverName: npc.name,
        hookText: '',
        targetLocationId: farLoc.id,
        difficultyLabel: '普通',
        rewardMoney: arch.rewardMoney,
      },
      pack,
    );
    qSave = {
      ...qSave,
      characters: {
        ...qSave.characters,
        [pc.id]: { ...qSave.characters[pc.id], money: 300, hp: qSave.characters[pc.id].maxHp },
      },
      activeQuests: qSave.activeQuests.map((q) => ({ ...q, currentStageId: remoteStage.id })),
    };

    expect(getRequiredLocationForQuestStage(qSave.activeQuests[0], pack)).toBe(farLoc.id);

    // Attempting quest option while not at targetLocationId throws
    expect(() =>
      startQuestOption(qSave, qSave.activeQuests[0].id, remoteStage.options[0].id, pack),
    ).toThrow(/须先赶赴/);

    // Scene shows one-click direct travel button with shortest-path cost/days and disables stage options
    const route = findShortestPath(qSave.map, pc.locationId, farLoc.id)!;
    const scene = buildCurrentScene(qSave, pack);
    const travelBtn = scene.actions.find((a) => a.id === 'act_travel_quest_target');
    expect(travelBtn).toBeDefined();
    expect(travelBtn?.costDays).toBe(route.totalDays);
    expect(travelBtn?.costMoney).toBe(route.totalCost);
    expect(travelBtn?.payload.multiHop).toBe(true);
    const questBtns = scene.actions.filter((a) => a.kind === 'quest');
    expect(questBtns.every((b) => b.disabled)).toBe(true);

    // One-click travel settles road hops and moves PC (or stops cleanly on combat/near-death)
    const afterTravel = travelRouteToLocation(qSave, farLoc.id, pack);
    if (afterTravel.phase === 'adult' && afterTravel.pendingRoll === null && !afterTravel.activeTroubleCrisis) {
      expect(afterTravel.characters[pc.id].locationId).toBe(farLoc.id);
      // Now stage options unlock
      const arrivedScene = buildCurrentScene(afterTravel, pack);
      expect(arrivedScene.actions.find((a) => a.id === 'act_travel_quest_target')).toBeUndefined();
      expect(arrivedScene.actions.filter((a) => a.kind === 'quest').every((b) => !b.disabled)).toBe(true);
    } else {
      // Interrupted cleanly by road event (combat/near_death/trouble)
      expect(afterTravel.eventLog.some((e) => e.type === 'travel')).toBe(true);
    }
  });

  it('supports 1-round predecessor echo quick infancy on Gen 2+ and keeps AI context fact cap bounded', () => {
    const { save: gen1Adult, pack } = makeAdultSave('quick-echo-seed');

    // Gen 1 newborn rejects quick echo
    const freshGen1 = spawnNewborn(
      createWorld({ seed: 'gen1-reject', eraId: 'ancient', presetId: 'stable_county', chaos: 'peaceful' }, pack),
      pack,
    );
    expect(() => startQuickPredecessorEcho(freshGen1, pack)).toThrow(/第二世/);

    // Kill Gen 1 and reincarnate into Gen 2
    const deadGen1 = settleDeath(gen1Adult, '历险重伤不治', pack);
    const gen2Newborn = chooseReincarnate(deadGen1, pack);
    expect(gen2Newborn.generation).toBe(2);
    expect(gen2Newborn.phase).toBe('infancy');
    expect(gen2Newborn.infancyState?.round).toBe(1);

    // Activate 1-round predecessor echo
    const echoSave = dispatchGameCommand(gen2Newborn, { type: 'INFANCY_QUICK_ECHO' }, pack).save;
    expect(echoSave.infancyState?.quickEchoUsed).toBe(true);
    expect(echoSave.infancyState?.round).toBe(echoSave.infancyState?.totalRounds);
    expect(echoSave.infancyState?.pendingChoiceOptions?.length).toBeGreaterThanOrEqual(2);
    expect(echoSave.eventLog.some((e) => e.type === 'infancy_quick_echo')).toBe(true);

    // 1 roll graduates immediately to adult at age 16
    const opt = echoSave.infancyState!.pendingChoiceOptions![0];
    const rolled = dispatchGameCommand(
      echoSave,
      { type: 'INFANCY_CHOOSE_DOMAIN', domain: opt.domain, choiceId: opt.id },
      pack,
    ).save;
    expect(rolled.pendingRoll).not.toBeNull();
    const adultGen2 = dispatchGameCommand(
      rolled,
      { type: 'RESOLVE_PENDING_ROLL', rollId: rolled.pendingRoll!.rollId, decision: 'accept' },
      pack,
    ).save;
    expect(adultGen2.phase).toBe('adult');
    expect(adultGen2.year - adultGen2.characters[adultGen2.activeCharacterId].birthYear).toBe(
      BASELINE.adulthoodAge,
    );

    // AI context slice keeps relevantFacts capped at <= 10 (no prompt bloat) while elevating trouble/secret facts
    const manyFactsSave: WorldSave = {
      ...adultGen2,
      activeTroubleCrisis: { kind: 'debt', title: '旧债催逼上门', summary: '测试债主' },
      facts: Array.from({ length: 25 }, (_, i) => ({
        id: `fact_bulk_${i}`,
        year: adultGen2.year - (25 - i),
        season: 'spring' as const,
        locationId: 'other_loc',
        involvedNpcIds: [],
        tags: i === 2 ? ['trouble'] : ['ambient'],
        summary: i === 2 ? '关键隐患旧账记录' : `普通旧事 ${i}`,
        weight: 1 as const,
      })),
    };
    const slice = buildAiContextSlice(manyFactsSave, pack);
    expect(slice.relevantFacts.length).toBeLessThanOrEqual(10);
    expect(slice.relevantFacts.some((f) => f.includes('关键隐患旧账记录'))).toBe(true);
  });
});
