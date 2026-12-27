import { describe, expect, it } from 'vitest';
import { loadAncientEraPack } from '@/data/ancient';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { npcSeasonStatus } from '@/engine/npcMemory';
import { acceptQuest, commitQuestRoll, generateQuestOffers, startQuestOption } from '@/engine/questEngine';
import { commitAdultActionRoll, giftItem, startTranslatedFreeAction, talkToNpc } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { migrateSave } from '@/storage/migrations';
import type { WorldSave } from '@/types/world';

const pack = loadAncientEraPack();

function setup() {
  const original = skipInfancy(spawnNewborn(createWorld({
    seed: 'npc-memory', eraId: pack.id, presetId: 'stable_county', chaos: 'peaceful',
  }, pack), pack), pack, { allowGen1: true });
  const pc = original.characters[original.activeCharacterId];
  const npcs = Object.values(original.characters).filter(c =>
    c.status === 'alive' && !c.isPlayerControlled && c.locationId === pc.locationId &&
    c.depth === 'full' && original.year - c.birthYear >= 16);
  const [npc, other] = npcs;
  const save = { ...original, characters: { ...original.characters, [pc.id]: { ...pc, money: 200 } } };
  return { save, pc, npc, other };
}

function affinity(save: WorldSave, a: string, b: string) {
  return save.characters[a].relationships.find(r => r.targetId === b)?.affinity ?? 0;
}

describe('seasonal visits and memories', () => {
  it('reveals news only once per NPC and season, also after save/load', () => {
    const { save, npc, other } = setup();
    const heard = talkToNpc(save, npc.id, 'rumor', pack);
    const repeat = talkToNpc(migrateSave(JSON.parse(JSON.stringify(heard))), npc.id, 'rumor', pack);
    expect(repeat.map.locations.filter(l => l.discovered).length)
      .toEqual(heard.map.locations.filter(l => l.discovered).length);
    expect(repeat.eventLog.filter(e => e.type === 'rumor_npc')).toHaveLength(1);
    expect(repeat.narrativeLog.at(-1)?.text).toContain('下季');
    expect(npcSeasonStatus(repeat, other.id).heard).toBe(false);
    expect(npcSeasonStatus({ ...repeat, year: repeat.year + 1 }, npc.id).heard).toBe(false);
  });

  it('shares the gift limit between cash and possessions, then resets next season', () => {
    const { save, npc, pc } = setup();
    const item = pc.inventory[0];
    const first = talkToNpc(save, npc.id, 'gift', pack);
    expect(first.characters[pc.id].money).toBe(170);
    expect(() => talkToNpc(first, npc.id, 'gift', pack)).toThrow(/下季/);
    expect(() => giftItem(first, item.id, npc.id)).toThrow(/下季/);
    const second = giftItem({ ...first, season: first.season === 'spring' ? 'summer' : 'spring' }, item.id, npc.id);
    expect(() => talkToNpc(second, npc.id, 'gift', pack)).toThrow(/下季/);
    expect(second.characters[pc.id].inventory).not.toContainEqual(item);
  });

  it.each([
    ['ordinary', 'success'], ['ordinary', 'crit_failure'],
    ['free', 'success'], ['free', 'crit_failure'],
  ] as const)('remembers a %s quest ending in %s once, with reciprocal affinity', (method, tier) => {
    const { save, npc, pc } = setup();
    const offer = generateQuestOffers(save, pack, npc.id, 10).find(o => o.archetypeId === 'q_delivery')!;
    const accepted = acceptQuest(save, offer, pack);
    const quest = { ...accepted.activeQuests[0], currentStageId: 's3', stageIndex: 2, targetLocationId: npc.locationId };
    const final = { ...accepted, activeQuests: [quest] };
    const notes = { crit_failure: '失手', failure: '迟了', success: '送达', crit_success: '提前' };
    const started = method === 'ordinary'
      ? startQuestOption(final, quest.id, 's3_trade', pack)
      : startTranslatedFreeAction(final, {
        feasible: true, userText: '找个见证人', label: '见证交割', attribute: 'mind', difficulty: 'normal',
        sideEffects: [], questId: quest.id, outcomeText: notes, outcomePreview: notes,
        questExitMapping: { crit_failure: 'FAIL', failure: 'FAIL', success: 'COMPLETE', crit_success: 'COMPLETE' },
      });
    const roll = { ...started.pendingRoll!, tier };
    const rolled = { ...started, pendingRoll: roll };
    const settled = method === 'ordinary'
      ? commitQuestRoll(rolled, roll.rollId, 'accept', pack).save
      : commitAdultActionRoll(rolled, roll.rollId, 'accept', pack).save;
    for (const [a, b] of [[pc.id, npc.id], [npc.id, pc.id]]) {
      const change = affinity(settled, a, b) - affinity(save, a, b);
      expect(Math.sign(change)).toBe(tier === 'success' ? 1 : -1);
    }
    const first = talkToNpc(migrateSave(JSON.parse(JSON.stringify(settled))), npc.id, 'ask', pack);
    expect(first.narrativeLog.at(-1)?.text).toContain(quest.title);
    const second = talkToNpc(first, npc.id, 'ask', pack);
    expect(second.narrativeLog.at(-1)?.text).not.toContain(quest.title);
  });

  it.each([['home', '家书'], ['hide', '捎信'], ['report', '巡队']] as const)(
    'recalls the family choice %s', (ending, phrase) => {
      const { save, npc, pc } = setup();
      const wish = {
        ...pc.wish!, targetNpcId: npc.id, kind: 'find_kin' as const, completed: true,
        search: {
          name: npc.name, originId: pc.id, startedYear: save.year, homeId: pc.homeLocationId,
          archiveId: npc.locationId, refugeId: npc.locationId, stage: 'resolved' as const, ending,
        },
      };
      const ready = { ...save, characters: { ...save.characters, [pc.id]: { ...pc, wish } } };
      expect(talkToNpc(ready, npc.id, 'ask', pack).narrativeLog.at(-1)?.text).toContain(phrase);
    },
  );

  it.each([
    ['q_delivery', 'ledger', 'ledger_public', 'completed'],
    ['q_investigate', 's3', 's3_bribe', 'betrayed'],
  ] as const)('distinguishes a waived fee from a bribe in %s', (id, stage, option, expected) => {
    const { save, npc, pc } = setup();
    const offer = generateQuestOffers(save, pack, npc.id, 10).find(o => o.archetypeId === id)!;
    const accepted = acceptQuest(save, offer, pack);
    const quest = { ...accepted.activeQuests[0], currentStageId: stage, targetLocationId: npc.locationId };
    const started = startQuestOption({ ...accepted, activeQuests: [quest] }, quest.id, option, pack);
    const roll = { ...started.pendingRoll!, tier: 'success' as const };
    const settled = commitQuestRoll({ ...started, pendingRoll: roll }, roll.rollId, 'accept', pack).save;
    const memory = settled.eventLog.find(e => e.type === 'quest_relationship');
    expect(memory?.payload?.result).toBe(expected);
    const change = affinity(settled, pc.id, npc.id) - affinity(save, pc.id, npc.id);
    expect(Math.sign(change)).toBe(expected === 'completed' ? 1 : -1);
  });
});
