import { describe, expect, it } from 'vitest';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { retireCharacter, settleDeath } from '@/engine/deathAndLegacy';
import { dispatchGameCommand } from '@/engine/gameController';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { acceptQuest, generateQuestOffers } from '@/engine/questEngine';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

const pack = createFixtureEraPack();

function newLife() {
  const world = createWorld({
    seed: 'legacy-handover', eraId: pack.id, presetId: pack.presets[0].id, chaos: 'peaceful',
  }, pack);
  return skipInfancy(spawnNewborn(world, pack), pack, { allowGen1: true });
}

function withTwoQuests() {
  const initial = newLife();
  const offer = generateQuestOffers(initial, pack)[0];
  const other = Object.values(initial.characters).find(
    c => c.id !== initial.activeCharacterId && c.id !== offer.giverNpcId && c.status === 'alive',
  )!;
  const first = acceptQuest(initial, { ...offer, title: '首桩托付' }, pack);
  const both = acceptQuest(first, {
    ...offer, giverNpcId: other.id, giverName: other.name, title: '送还故人旧物',
    rewardMoney: 73, legendId: 'legacy-legend', isLegacyLegendQuest: true,
  }, pack);
  const wilderness = both.map.locations.find(l => l.kind === 'wilderness')!;
  return {
    ...both,
    activeQuests: both.activeQuests.map((q, i) => !i ? q : {
      ...q, currentStageId: 's2', stageIndex: 1, rewardReputation: 9,
      rewardSkill: 'perception' as const, wildernessLocationId: wilderness.id,
    }),
  };
}

function takeOver(settled: WorldSave) {
  const candidateId = settled.deathSettlementState!.candidates[0].characterId;
  return dispatchGameCommand(settled, { type: 'CHOOSE_TAKEOVER', candidateId }, pack);
}

describe('跨代委托与个人心愿', () => {
  it('接班人能沿用前人的寻亲线索，保留查访地点和证据', () => {
    const life = newLife();
    const pc = life.characters[life.activeCharacterId];
    const search = {
      name: '薛清', startedYear: life.year, originId: pc.id, homeId: pc.locationId,
      archiveId: life.map.locations[1].id, refugeId: life.map.locations[2].id,
      stage: 'refuge' as const, evidence: 'witness' as const,
    };
    const wish = { ...pc.wish!, kind: 'find_kin' as const, completed: false, search };
    const ended = settleDeath({
      ...life, characters: { ...life.characters, [pc.id]: { ...pc, wish } },
    }, '意外', pack);
    const { save } = takeOver(ended);
    const [first] = save.pendingWishChoices!;
    expect(first.search).toEqual(search);
    expect(first.id).not.toBe(wish.id);
    expect(first.title).toContain(search.name);
    const left = dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'leave' }, pack).save;
    const chosen = dispatchGameCommand(left, { type: 'CHOOSE_WISH', wishId: first.id }, pack).save;
    expect(chosen.characters[chosen.activeCharacterId].wish?.search).toEqual(search);
  });

  it('旧存档从原委托补回进度，不能串接无关前人的遗愿', () => {
    const { save } = takeOver(settleDeath(withTwoQuests(), '意外', pack));
    const oldHooks = save.legacyHooks.map(h => ({
      id: h.id, originalQuestId: h.originalQuestId, archetypeId: h.archetypeId,
      deceasedId: h.deceasedId, deceasedName: h.deceasedName, title: '往日未竟之托',
      summary: '了却前人遗愿', targetLocationId: h.targetLocationId, giverNpcId: h.giverNpcId,
      accepted: false, dismissed: false,
    }));
    const unrelated = { ...oldHooks[0], id: 'other', deceasedId: 'another' };
    const loaded = migrateSave(JSON.parse(JSON.stringify({ ...save, legacyHooks: [...oldHooks, unrelated] })));
    const refused = dispatchGameCommand(loaded, {
      type: 'AFTERMATH_ACTION', verb: 'accept_legacy', hookId: unrelated.id,
    }, pack).save;
    expect(refused.activeQuests.some(q => q.status === 'active')).toBe(false);
    const accepted = dispatchGameCommand(refused, {
      type: 'AFTERMATH_ACTION', verb: 'accept_legacy', hookId: oldHooks[1].id,
    }, pack).save;
    expect(accepted.activeQuests.find(q => q.status === 'active')).toMatchObject({
      currentStageId: 's2', rewardMoney: 73, title: '【遗愿】送还故人旧物',
    });
  });

  it('可任选一桩遗愿，继承办理阶段、地点、酬劳和传说来源，另一桩仍可接', () => {
    const life = withTwoQuests();
    const { save, scene } = takeOver(settleDeath(life, '伤重不治', pack));
    const options = scene.actions.filter(a => a.payload.verb === 'accept_legacy');
    expect(options.map(a => a.payload.hookId)).toEqual(save.legacyHooks.map(h => h.id));
    const hookId = save.legacyHooks[1].id;
    const take = { type: 'AFTERMATH_ACTION', verb: 'accept_legacy', hookId } as const;
    const result = dispatchGameCommand(save, take, pack);
    expect(result.save.activeQuests.find(q => q.status === 'active')).toMatchObject({
      title: '【遗愿】送还故人旧物', currentStageId: 's2', stageIndex: 1,
      targetLocationId: life.activeQuests[1].targetLocationId,
      wildernessLocationId: life.activeQuests[1].wildernessLocationId,
      rewardMoney: 73, rewardReputation: 9, rewardSkill: 'perception',
      legendId: 'legacy-legend', isLegacyLegendQuest: true,
    });
    expect(result.scene.actions.filter(a => a.payload.verb === 'accept_legacy')).toHaveLength(1);
    expect(result.scene.actions.find(a => a.id === 'af_leave')?.label).not.toContain('置之不理');
    const repeat = dispatchGameCommand(result.save, take, pack).save;
    expect(repeat.activeQuests.filter(q => q.status === 'active')).toHaveLength(1);
    const all = dispatchGameCommand(repeat, {
      type: 'AFTERMATH_ACTION', verb: 'accept_legacy', hookId: save.legacyHooks[0].id,
    }, pack).save;
    expect(all.activeQuests.filter(q => q.status === 'active')).toHaveLength(2);
    expect(all.legacyHooks.every(h => h.accepted)).toBe(true);
    expect(buildCurrentScene(all, pack).actions.some(a => a.payload.verb === 'accept_legacy')).toBe(false);
  });

  it('归隐时按在世交托处理，可接下旧事，也能明确辞别并留下自己的心愿', () => {
    const life = withTwoQuests();
    const pc = life.characters[life.activeCharacterId];
    const settled = retireCharacter({
      ...life, characters: { ...life.characters, [pc.id]: { ...pc, birthYear: life.year - 55 } },
    }, pack);
    expect(settled.activeQuests.every(q => q.status === 'handed_over')).toBe(true);
    const facts = settled.facts.filter(f => f.tags.includes('unfinished_quest'));
    expect(facts).toHaveLength(2);
    expect(facts.every(f => !f.tags.includes('death') && !f.summary.includes('死于'))).toBe(true);
    const { save, scene } = takeOver(settled);
    expect(save.aftermathState?.isRetirement).toBe(true);
    expect(scene.heading).toContain('交托');
    expect(scene.narration).not.toMatch(/逝去|尸骨|身故/);
    expect(scene.actions.map(a => a.payload.verb)).toEqual(['accept_legacy', 'accept_legacy', 'leave']);
    expect(() => dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'report' }, pack)).toThrow();
    const accepted = dispatchGameCommand(save, {
      type: 'AFTERMATH_ACTION', verb: 'accept_legacy', hookId: save.legacyHooks[1].id,
    }, pack).save;
    expect(accepted.activeQuests.some(q => q.status === 'active' && q.title.includes('交托'))).toBe(true);
    const left = dispatchGameCommand(accepted, { type: 'AFTERMATH_ACTION', verb: 'leave' }, pack).save;
    expect(left.phase).toBe('adult');
    expect(left.legacyHooks[0].dismissed).toBe(true);
    expect(left.legacyHooks[1].dismissed).toBe(false);
    expect(left.pendingWishChoices!.length).toBeGreaterThanOrEqual(2);
    const chosen = left.pendingWishChoices![1];
    const after = dispatchGameCommand(left, { type: 'CHOOSE_WISH', wishId: chosen.id }, pack).save;
    expect(after.characters[after.activeCharacterId].wish?.id).toBe(chosen.id);
  });
});
