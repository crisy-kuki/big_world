import type { Character } from '@/types/character';
import type { ActiveQuest } from '@/types/scene';
import type { WorldSave } from '@/types/world';
import { appendEventLog, appendNarrative } from './eventLog';

/** History is scoped to both people, so a successor makes their own acquaintances. */
export function npcSeasonStatus(save: WorldSave, npcId: string) {
  let heard = false;
  let gifted = false;
  for (let i = save.eventLog.length - 1; i >= 0; i--) {
    const event = save.eventLog[i];
    if (event.year !== save.year || event.season !== save.season) break;
    if (event.actorId !== save.activeCharacterId || event.payload?.npcId !== npcId) continue;
    if (event.type === 'rumor_npc') heard = true;
    if (event.type === 'gift_npc' || event.type === 'item_gifted') gifted = true;
    if (heard && gifted) break;
  }
  return { heard, gifted };
}

export function checkGiftAvailable(save: WorldSave, npcId: string) {
  if (npcSeasonStatus(save, npcId).gifted) {
    throw new Error('本季已经送过礼了，等下季再来吧。');
  }
}

export function upsertAffinity(ch: Character, targetId: string, delta: number): Character {
  const existing = ch.relationships.find(r => r.targetId === targetId);
  if (!existing) {
    return { ...ch, relationships: [...ch.relationships, { targetId, type: 'acquaintance', affinity: delta }] };
  }
  return {
    ...ch,
    relationships: ch.relationships.map(r => r.targetId === targetId
      ? { ...r, affinity: Math.max(-100, Math.min(100, r.affinity + delta)) }
      : r),
  };
}

export function recordQuestTrust(
  save: WorldSave,
  quest: ActiveQuest,
  result: 'completed' | 'failed' | 'betrayed',
): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  const giver = save.characters[quest.giverNpcId];
  if (!pc || !giver || giver.id === pc.id || giver.status !== 'alive') return save;
  const delta = result === 'completed' ? 12 : result === 'failed' ? -10 : -16;
  const changed = upsertAffinity(pc, giver.id, delta);
  const before = pc.relationships.find(r => r.targetId === giver.id)?.affinity ?? 0;
  const after = changed.relationships.find(r => r.targetId === giver.id)!.affinity;
  const summary = `与${giver.name}的交情${result === 'completed' ? '因守信而加深' : result === 'failed' ? '因失手而转淡' : '因背约而受损'}（好感 ${before} → ${after}）。`;
  const next = appendEventLog({
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: changed,
      [giver.id]: upsertAffinity(giver, pc.id, delta),
    },
  }, {
    type: 'quest_relationship', actorId: pc.id, locationId: pc.locationId, summary,
    payload: { npcId: giver.id, questId: quest.id, title: quest.title, result },
  });
  return appendNarrative(next, 'event', summary);
}

export function recallSharedHistory(save: WorldSave, npc: Character): WorldSave | undefined {
  const pc = save.characters[save.activeCharacterId];
  const seen = new Set<string>();
  const ending = pc.wish?.targetNpcId === npc.id ? pc.wish.search?.ending : undefined;
  const kinLines = {
    home: '那封家书我还留着。你把我带回家那晚，灯芯结了好大一朵花。',
    hide: '今年春天捎信的行商还认得我。旧名字就别提了，伤兵们在这里过得好。',
    report: '巡队来拿我那天，你就在他们身后。我看得清清楚楚。',
  };
  const remember = (text: string, memoryId: string) => appendEventLog(
    appendNarrative(save, 'dialogue', `${npc.name}说：“${text}”`),
    { type: 'talk_npc', actorId: pc.id, summary: `与${npc.name}重提旧事`, payload: { npcId: npc.id, memoryId } },
  );
  for (let i = save.eventLog.length - 1; i >= 0; i--) {
    const event = save.eventLog[i];
    const data = event.payload;
    if (event.actorId !== pc.id || data?.npcId !== npc.id) continue;
    if (event.type === 'talk_npc' && typeof data.memoryId === 'string') seen.add(data.memoryId);
    if (event.type !== 'quest_relationship' || seen.has(event.id)) continue;
    const title = `「${data.title}」`;
    const line = data.result === 'completed'
      ? `上回${title}，亏得你守信。往后有难处，记得来找我。`
      : data.result === 'failed'
        ? `上回${title}没办成，我这边还在收拾残局。再应下什么事，可要想清楚。`
        : `当初${title}，你私下做的那笔买卖，我已经听说了。`;
    return remember(line, event.id);
  }
  if (ending && ending !== 'memorial' && !seen.has(`kin_${ending}`)) {
    return remember(kinLines[ending], `kin_${ending}`);
  }
}
