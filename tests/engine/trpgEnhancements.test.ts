import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { DIFFICULTY_DC } from '@/engine/constants';
import { getCharacterModifier } from '@/engine/dice';
import { dispatchGameCommand } from '@/engine/gameController';
import { chooseInfancyDomain, commitInfancyRoll, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, commitQuestRoll, startQuestOption } from '@/engine/questEngine';
import {
  buildCurrentScene,
  computePawnValue,
  dismissPassingYearsPrompt,
  giftItem,
  maybeTriggerTroubleCrisis,
  pawnItem,
  performTroubleAction,
  talkToNpc,
  useItem,
} from '@/engine/sceneEngine';
import { getStorytellerDcAdjustment } from '@/engine/storyteller';
import { enterPassingYears } from '@/engine/timeAndSim';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

function makeAdultSave(seed = 'trpg-seed') {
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

describe('TRPG Enhancements (Transparency, Dynamic DC, Contested Checks, Items, Troubles, Passing Years)', () => {
  it('applies storyteller dynamic DC to quest checks, surfaces transparency on SceneAction, and logs dcModifierNotes', () => {
    const { save, pack } = makeAdultSave('st-dc-seed');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId,
    )!;
    const arch = pack.questArchetypes[0];

    const withQuest = acceptQuest(
      save,
      {
        archetypeId: arch.id,
        title: '测试委托',
        summary: '测试',
        giverNpcId: npc.id,
        giverName: npc.name,
        hookText: '',
        targetLocationId: pc.locationId,
        difficultyLabel: '普通',
        rewardMoney: arch.rewardMoney,
      },
      pack,
    );

    // High tension -> DC +1 / +2
    const tenseSave: WorldSave = {
      ...withQuest,
      storyteller: { tension: 55, turnsSinceMajorEvent: 2, recentOutcomes: [], worldDiceCooldown: 0 },
    };
    expect(getStorytellerDcAdjustment(tenseSave)).toEqual({ delta: 1, reason: '局势紧张 DC+1' });

    const tenseScene = buildCurrentScene(tenseSave, pack);
    const questAct = tenseScene.actions.find((a) => a.kind === 'quest')!;
    const opt0 = arch.stages[0].options[0];
    expect(questAct.dc).toBe(DIFFICULTY_DC[opt0.difficulty] + 1);
    expect(questAct.modifier).toBe(getCharacterModifier(pc, opt0.attribute, opt0.skill));
    expect(questAct.dcNote).toBe('局势紧张 DC+1');

    const rolledTense = startQuestOption(tenseSave, withQuest.activeQuests[0].id, opt0.id, pack);
    expect(rolledTense.pendingRoll?.dc).toBe(DIFFICULTY_DC[opt0.difficulty] + 1);
    expect(rolledTense.pendingRoll?.dcModifierNotes).toEqual(['局势紧张 DC+1']);
    expect(rolledTense.eventLog[rolledTense.eventLog.length - 1].summary).toContain('局势紧张 DC+1');

    // Relief mode -> DC -1 / -2
    const reliefSave: WorldSave = {
      ...withQuest,
      storyteller: {
        tension: 86,
        turnsSinceMajorEvent: 3,
        recentOutcomes: ['failure', 'failure', 'failure'],
        worldDiceCooldown: 0,
      },
    };
    expect(getStorytellerDcAdjustment(reliefSave)).toEqual({ delta: -2, reason: '喘息期 DC-2' });
    const rolledRelief = startQuestOption(reliefSave, withQuest.activeQuests[0].id, opt0.id, pack);
    expect(rolledRelief.pendingRoll?.dc).toBe(DIFFICULTY_DC[opt0.difficulty] - 2);
  });

  it('wires rollContestedCheck into intimidate and persuade NPC actions with trait modifiers and fate support', () => {
    const { save, pack } = makeAdultSave('contested-npc-seed');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId && c.depth === 'full',
    )!;

    // Give NPC a tough trait ('冷峻') and check contested intimidate
    const toughSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [npc.id]: { ...npc, traits: ['冷峻'], money: 60 },
      },
    };
    const intimPending = talkToNpc(toughSave, npc.id, 'intimidate', pack);
    expect(intimPending.pendingRoll?.contested).toBeDefined();
    expect(intimPending.pendingRoll?.contested?.opponentName).toBe(npc.name);
    expect(intimPending.pendingRoll?.dc).toBe(intimPending.pendingRoll!.contested!.opponentTotal + 1);
    expect(intimPending.pendingRoll?.dcModifierNotes?.some((n) => n.includes('冷峻'))).toBe(true);
    // Survives save migration intact
    expect(() => migrateSave(intimPending)).not.toThrow();

    // Test persuade contested check + resolution + eventLog
    const persPending = talkToNpc(toughSave, npc.id, 'persuade', pack);
    expect(persPending.pendingRoll?.contested?.opponentId).toBe(npc.id);
    const forcedWin: WorldSave = {
      ...persPending,
      pendingRoll: { ...persPending.pendingRoll!, rawD20: 19, tier: 'success' },
    };
    const persRes = dispatchGameCommand(
      forcedWin,
      { type: 'RESOLVE_PENDING_ROLL', rollId: forcedWin.pendingRoll!.rollId, decision: 'accept' },
      pack,
    );
    expect(persRes.save.eventLog.some((e) => e.type === 'persuade_npc')).toBe(true);
    const updatedAff =
      persRes.save.characters[pc.id].relationships.find((r) => r.targetId === npc.id)?.affinity ?? 0;
    expect(updatedAff).toBeGreaterThanOrEqual(8);
  });

  it('stores bought medicine in inventory without auto-healing and supports useItem, pawnItem, and giftItem', () => {
    const { save, pack } = makeAdultSave('items-seed');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId,
    )!;

    const woundedSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: { ...pc, hp: 4, money: 100, skills: { ...pc.skills, medicine: 1, trade: 2 } },
      },
    };

    // Trade buys medicine into inventory without auto-healing
    const afterBuy = talkToNpc(woundedSave, npc.id, 'trade', pack);
    expect(afterBuy.characters[pc.id].hp).toBe(4);
    expect(afterBuy.characters[pc.id].money).toBe(70);
    expect(afterBuy.characters[npc.id].money).toBe(npc.money + 30);
    const med = afterBuy.characters[pc.id].inventory.find((i) => i.category === 'medicine')!;
    expect(med).toBeDefined();

    // Use medicine heals +7 (5 base + 2 medicine bonus) and removes item
    const afterUse = useItem(afterBuy, med.id);
    expect(afterUse.characters[pc.id].hp).toBe(11);
    expect(afterUse.characters[pc.id].inventory.some((i) => i.id === med.id)).toBe(false);
    expect(afterUse.eventLog.some((e) => e.type === 'item_used')).toBe(true);

    // Pawn heirloom adds trade-scaled silver and logs item_pawned
    const heirloom = afterUse.characters[pc.id].inventory[0];
    expect(heirloom).toBeDefined();
    const expectedPayout = computePawnValue(heirloom.value, afterUse.characters[pc.id].skills.trade);
    const afterPawn = pawnItem(afterUse, heirloom.id);
    expect(afterPawn.characters[pc.id].money).toBe(afterUse.characters[pc.id].money + expectedPayout);
    expect(afterPawn.characters[pc.id].inventory.some((i) => i.id === heirloom.id)).toBe(false);
    expect(afterPawn.eventLog.some((e) => e.type === 'item_pawned')).toBe(true);

    // Gift item transfers item to NPC and boosts reciprocal affinity
    const afterBuy2 = talkToNpc(afterPawn, npc.id, 'trade', pack);
    const giftObj = afterBuy2.characters[pc.id].inventory[0];
    const afterGift = giftItem(afterBuy2, giftObj.id, npc.id);
    expect(afterGift.characters[pc.id].inventory.some((i) => i.id === giftObj.id)).toBe(false);
    expect(afterGift.characters[npc.id].inventory.some((i) => i.id === giftObj.id)).toBe(true);
    expect(
      afterGift.characters[npc.id].relationships.find((r) => r.targetId === pc.id)?.affinity ?? 0,
    ).toBeGreaterThanOrEqual(8);
    expect(afterGift.eventLog.some((e) => e.type === 'item_gifted')).toBe(true);
  });

  it('triggers and resolves PC trouble crises (payoff & skill check) and logs WorldFact + eventLog', () => {
    const { save, pack } = makeAdultSave('trouble-seed');
    const pc = save.characters[save.activeCharacterId];

    // 1. Debt trouble triggered & paid off directly
    const debtSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          money: 250,
          trouble: { kind: 'debt', summary: '欠下旧债 180 钱', amount: 180 },
        },
      },
    };
    const triggered = maybeTriggerTroubleCrisis(debtSave, 1.0);
    expect(triggered.activeTroubleCrisis?.kind).toBe('debt');
    expect(triggered.eventLog.some((e) => e.type === 'trouble_triggered')).toBe(true);

    const scene = buildCurrentScene(triggered, pack);
    expect(scene.actions.some((a) => a.id === 'trouble_debt_pay')).toBe(true);

    const paid = performTroubleAction(triggered, 'trouble_debt_pay');
    expect(paid.characters[pc.id].trouble).toBeUndefined();
    expect(paid.activeTroubleCrisis).toBeUndefined();
    expect(paid.characters[pc.id].money).toBe(70);
    expect(paid.eventLog.some((e) => e.type === 'trouble_resolved')).toBe(true);
    expect(paid.passingYearsPrompt).toBeDefined();

    // 2. Rival trouble triggered during enterPassingYears & resolved via skill check
    const rivalSave: WorldSave = {
      ...save,
      characters: {
        ...save.characters,
        [pc.id]: {
          ...pc,
          trouble: { kind: 'rival', summary: '暗敌环伺，伺机发难' },
        },
      },
    };
    const py = enterPassingYears(rivalSave, 1, pack);
    expect(py.save.activeTroubleCrisis?.kind).toBe('rival');
    expect(py.summary.summaryLines.some((s) => s.includes('隐患爆发'))).toBe(true);
    const adultAfterPy: WorldSave = { ...py.save, phase: 'adult', passingYearsState: undefined, pendingRoll: null };
    const started = performTroubleAction(adultAfterPy, 'trouble_rival_scheme');
    expect(started.pendingRoll).not.toBeNull();
    const forcedSuccess: WorldSave = {
      ...started,
      pendingRoll: { ...started.pendingRoll!, rawD20: 19, tier: 'success' },
    };
    const resolved = dispatchGameCommand(
      forcedSuccess,
      { type: 'RESOLVE_PENDING_ROLL', rollId: forcedSuccess.pendingRoll!.rollId, decision: 'accept' },
      pack,
    );
    expect(resolved.save.characters[pc.id].trouble).toBeUndefined();
    expect(resolved.save.activeTroubleCrisis).toBeUndefined();
  });

  it('guides natural passing-years pacing on quest completion and includes age/kin summary', () => {
    const { save, pack } = makeAdultSave('pacing-seed');
    const pc = save.characters[save.activeCharacterId];
    const npc = Object.values(save.characters).find(
      (c) => !c.isPlayerControlled && c.status === 'alive' && c.locationId === pc.locationId,
    )!;
    const arch = pack.questArchetypes[0];
    const lastStage = arch.stages[arch.stages.length - 1];

    let qSave = acceptQuest(
      save,
      {
        archetypeId: arch.id,
        title: '收尾委托',
        summary: '测试流年引导',
        giverNpcId: npc.id,
        giverName: npc.name,
        hookText: '',
        targetLocationId: pc.locationId,
        difficultyLabel: '普通',
        rewardMoney: arch.rewardMoney,
      },
      pack,
    );
    const qId = qSave.activeQuests[0].id;
    qSave = {
      ...qSave,
      activeQuests: qSave.activeQuests.map((q) => (q.id === qId ? { ...q, currentStageId: lastStage.id } : q)),
    };
    qSave = startQuestOption(qSave, qId, lastStage.options[0].id, pack);
    qSave = { ...qSave, pendingRoll: { ...qSave.pendingRoll!, rawD20: 20, tier: 'crit_success' } };

    const done = commitQuestRoll(qSave, qSave.pendingRoll!.rollId, 'accept', pack);
    expect(done.questEnded).toBe('completed');
    expect(done.save.passingYearsPrompt).toBeDefined();
    expect(done.save.passingYearsPrompt?.suggestedYears).toBe(2);

    // Dismissing prompt clears it
    expect(dismissPassingYearsPrompt(done.save).passingYearsPrompt).toBeUndefined();

    // Entering passing years clears prompt and includes PC age + kin update
    const py = enterPassingYears(done.save, 2, pack);
    expect(py.save.passingYearsPrompt).toBeUndefined();
    expect(py.summary.summaryLines[0]).toContain('岁');
  });
});
