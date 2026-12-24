import type { AiContextSlice } from '@/types/ai';
import type { EraPack } from '@/types/era';
import type { WorldSave } from '@/types/world';
import { SEASON_LABELS, SOCIAL_CLASS_LABELS } from './constants';
import { getLegalQuestExits } from './questEngine';

/**
 * Deterministically builds a compact, truth-only context slice for AI calls.
 * IMPORTANT: Only reads structured world records (facts, eventLog, characters, map, quests).
 * Never feeds AI-generated display prose (aiPolishedSummary / aiDriftedText / narrativeLog)
 * back as memory truth to prevent hallucination drift.
 */
export function buildAiContextSlice(save: WorldSave, pack: EraPack): AiContextSlice {
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc?.locationId) ?? save.map.locations[0];

  const presentNpcs = Object.values(save.characters)
    .filter((c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === loc.id)
    .slice(0, 8)
    .map((npc) => {
      const rel = pc?.relationships.find((r) => r.targetId === npc.id);
      return {
        id: npc.id,
        name: npc.name,
        occupation: npc.occupation,
        traits: npc.traits.slice(0, 3),
        goal: npc.goal,
        affinityWithPlayer: rel?.affinity,
      };
    });

  const activeQuestRecord = save.activeQuests.find((q) => q.status === 'active');
  let activeQuest: AiContextSlice['activeQuest'];
  if (activeQuestRecord) {
    const arch = pack.questArchetypes.find((a) => a.id === activeQuestRecord.archetypeId);
    const stage = arch?.stages.find((s) => s.id === activeQuestRecord.currentStageId);
    if (stage) {
      activeQuest = {
        id: activeQuestRecord.id,
        title: activeQuestRecord.title,
        summary: activeQuestRecord.summary,
        giverName: activeQuestRecord.giverName,
        stageId: stage.id,
        stageTitle: stage.title,
        stageDescription: stage.description.replace(
          /\{target\}/g,
          save.map.locations.find((l) => l.id === activeQuestRecord.targetLocationId)?.name ?? '目的地',
        ),
        legalNextStageIds: getLegalQuestExits(activeQuestRecord, pack),
      };
    }
  }

  // Score and select up to 10 most relevant structured facts
  const relevantFacts = [...save.facts]
    .sort((a, b) => {
      const score = (f: typeof a) => {
        let s = f.weight * 3;
        if (f.locationId === loc.id) s += 5;
        if (pc && f.involvedNpcIds.includes(pc.id)) s += 4;
        if (save.year - f.year <= 5) s += 2;
        return s;
      };
      return score(b) - score(a);
    })
    .slice(0, 10)
    .map((f) => `${f.year}年：${f.summary}`);

  // Recent 6 raw structured event log entries
  const recentLogs = save.eventLog.slice(-6);
  const recentEvents = recentLogs.map((e) => `${e.year}年${SEASON_LABELS[e.season]}：${e.summary}`);

  // Deterministic program-generated summary of earlier history (excluding recent 6)
  const earlierLogs = save.eventLog.slice(0, Math.max(0, save.eventLog.length - 6));
  const majorTypes = new Set([
    'world_created',
    'character_born',
    'came_of_age',
    'quest_completed',
    'quest_failed',
    'wish_completed',
    'character_died',
    'takeover_chosen',
  ]);
  const majorEarlier = earlierLogs.filter((e) => majorTypes.has(e.type)).slice(-6);
  const earlierSummary =
    majorEarlier.length > 0
      ? majorEarlier.map((e) => `${e.year}年${e.summary}`).join('；')
      : save.biographies.length > 0
        ? `此世已历 ${save.biographies.length} 代先人。`
        : '此世初启，尚无陈年旧史。';

  return {
    eraName: pack.name,
    styleTone: pack.styleGuide.tone,
    supernatural: save.supernatural,
    worldTitle: save.worldTitle,
    worldSummary: save.worldSummary,
    factions: save.factions.slice(0, 6),
    customs: save.customs,
    year: save.year,
    seasonLabel: SEASON_LABELS[save.season],
    generation: save.generation,
    phase: save.phase,
    location: {
      id: loc.id,
      name: loc.name,
      kind: loc.kind,
      description: loc.description,
    },
    presentNpcs,
    player: pc
      ? {
          id: pc.id,
          name: pc.name,
          age: Math.max(0, save.year - pc.birthYear),
          occupation: pc.occupation,
          socialClass: SOCIAL_CLASS_LABELS[pc.socialClass],
          hp: pc.hp,
          maxHp: pc.maxHp,
          money: pc.money,
          reputation: pc.reputation,
          fatePoints: pc.fatePoints,
          traits: pc.traits,
          conditions: pc.conditions.map((c) => c.name),
          inventoryNames: pc.inventory.map((i) => i.name),
          backgroundSummary: pc.backgroundCard?.originSummary,
          wish: pc.wish ? `${pc.wish.title}（${pc.wish.completed ? '已成' : '未了'}）` : undefined,
        }
      : {
          id: '',
          name: '未定',
          age: 0,
          occupation: '',
          socialClass: '',
          hp: 0,
          maxHp: 0,
          money: 0,
          reputation: 0,
          fatePoints: 0,
          traits: [],
          conditions: [],
          inventoryNames: [],
        },
    activeQuest,
    relevantFacts,
    recentEvents,
    earlierSummary,
  };
}
