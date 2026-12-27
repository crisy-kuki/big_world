import type { TranslatedFreeAction } from '@/types/ai';
import type { Character, Condition } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { SceneAction, SceneView } from '@/types/scene';
import type { AncestralEstate, ClueEntry, LocationNode, WorldFact, WorldMap, WorldSave } from '@/types/world';
import { clearClockByKind, resetClockByKind, syncSystemClocks, tickClocksOnSetback } from './clocks';
import {
  BASELINE,
  computeMaxHp,
  computeNearDeathDc,
  DIFFICULTY_DC,
  RELATIONSHIP_TYPE_LABELS,
  SKILL_DEFAULT_ATTRIBUTE,
  SKILL_LABELS,
  SOCIAL_CLASS_POWER,
} from './constants';
import {
  evaluateRollCircumstances,
  getCharacterModifier,
  resolvePendingRoll,
  startContestedSkillCheck,
  startSkillCheck,
  type RollDecision,
} from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { getLocationModifiers } from './locationStatus';
import { defaultNarrator, type NarratorPort } from './narrator';
import { checkGiftAvailable, npcSeasonStatus, recallSharedHistory, recordQuestTrust, upsertAffinity } from './npcMemory';
import { rollOraclePrompt } from './oracleEngine';
import { nextFloat, nextInt } from './prng';
import {
  applyQuestOutcomeLocationStatus,
  checkWishCompletion,
  finalizeLegacyLegendQuest,
  generateQuestOffers,
  getFocusedQuest,
  getLegalQuestExits,
  getRequiredLocationForQuestStage,
  pickRandomAdultDomain,
} from './questEngine';
import { extractCanonicalEdges } from './relationGraph';
import { evaluateStoryteller, getStorytellerDcAdjustment, recordStorytellerOutcome } from './storyteller';
import { advanceDays, recordSkillExperience } from './timeAndSim';
import { rollAdultWorldDice } from './worldDice';
import { createGeneratedNpc, promoteShallowNpc } from './worldGen';

export function triggerNearDeathCheck(save: WorldSave, cause: string): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc) return save;
  const scarCount = pc.conditions.filter((c) => c.kind === 'scar' || c.kind === 'chronic').length;
  const dc = computeNearDeathDc(pc.hp, scarCount);
  const diff = dc >= 19 ? 'extreme' : dc >= 16 ? 'hard' : 'normal';
  const hasHeavyScars = scarCount >= 2;

  let nextSave = appendNarrative(
    save,
    'event',
    `【命悬一线】你伤势过重（健康 ${pc.hp}），眼前发黑，必须硬撑过这口生死之气！`,
  );

  nextSave = startSkillCheck(nextSave, {
    purpose: 'near_death',
    label: `濒死检定（${cause}）`,
    actorId: pc.id,
    attribute: 'physique',
    difficulty: diff,
    customDc: dc,
    rollMode: hasHeavyScars ? 'disadvantage' : 'normal',
    disadvantageReasons: hasHeavyScars ? ['旧伤累累，元气难续'] : undefined,
    context: { cause },
    preview: {
      crit_success: '大成功：硬凭一口真气挺了过来（恢复至 3 HP，不留旧伤）。',
      success: '成功：捡回一条命（恢复至 1 HP，但留下 1 道旧伤，上限 -2）。',
      failure: '失败：气息断绝，就此身死。',
      crit_failure: '大失败：当场毙命，客死此地。',
    },
  });

  return nextSave;
}

export function commitNearDeathRoll(
  save: WorldSave,
  rollId: string,
  decision: RollDecision,
  pack: EraPack,
): { save: WorldSave; died: boolean; cause: string } {
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const cause = String(resolved.context.cause ?? '伤重不治');
  const pc = afterResolve.characters[afterResolve.activeCharacterId];

  if (resolved.tier === 'crit_success') {
    let nextSave: WorldSave = {
      ...afterResolve,
      phase: 'adult',
      combatState: undefined,
      passingYearsState: undefined,
      characters: {
        ...afterResolve.characters,
        [pc.id]: { ...pc, hp: Math.min(pc.maxHp, 3) },
      },
    };
    nextSave = appendNarrative(nextSave, 'event', '你咬紧牙关撑过死关，奇迹般稳住了伤势（HP 置 3，未留旧伤）。');
    return { save: nextSave, died: false, cause };
  }

  if (resolved.tier === 'success') {
    const scarAlloc = allocateId(afterResolve, 'cond');
    let nextSave = scarAlloc.save;
    const newScar: Condition = {
      id: scarAlloc.id,
      name: `${cause}所留旧伤`,
      kind: 'scar',
      maxHpPenalty: BASELINE.scarMaxHpPenalty,
    };
    const nextConds = [...pc.conditions, newScar];
    const nextMaxHp = computeMaxHp(pc.attributes.physique, nextConds);
    nextSave = {
      ...nextSave,
      phase: 'adult',
      combatState: undefined,
      passingYearsState: undefined,
      characters: {
        ...nextSave.characters,
        [pc.id]: {
          ...pc,
          conditions: nextConds,
          maxHp: nextMaxHp,
          hp: 1,
        },
      },
    };
    nextSave = advanceDays(nextSave, 3, pack);
    nextSave = appendNarrative(
      nextSave,
      'event',
      `你昏迷三日后侥幸醒转，捡回一命（HP 置 1），却留下了「${newScar.name}」（健康上限 -${BASELINE.scarMaxHpPenalty}）。`,
    );
    return { save: nextSave, died: false, cause };
  }

  return { save: afterResolve, died: true, cause };
}

export interface ShortestPathResult {
  path: string[];
  totalDays: number;
  totalCost: number;
  maxDanger: number;
}

export function findShortestPath(
  map: WorldMap,
  fromId: string,
  toId: string,
): ShortestPathResult | null {
  if (fromId === toId) {
    return { path: [fromId], totalDays: 0, totalCost: 0, maxDanger: 0 };
  }
  const locIds = new Set(map.locations.map((l) => l.id));
  if (!locIds.has(fromId) || !locIds.has(toId)) return null;

  const dist = new Map<string, number>();
  const danger = new Map<string, number>();
  const prev = new Map<string, string>();
  const unvisited = new Set<string>(locIds);
  for (const id of locIds) {
    dist.set(id, Infinity);
    danger.set(id, 0);
  }
  dist.set(fromId, 0);

  const locById = new Map(map.locations.map((l) => [l.id, l]));
  while (unvisited.size > 0) {
    let curr: string | null = null;
    let bestD = Infinity;
    for (const id of unvisited) {
      const d = dist.get(id) ?? Infinity;
      if (d < bestD) {
        bestD = d;
        curr = id;
      }
    }
    if (!curr || bestD === Infinity) break;
    if (curr === toId) break;
    unvisited.delete(curr);

    for (const road of map.roads) {
      let neighbor: string | null = null;
      if (road.fromId === curr) neighbor = road.toId;
      else if (road.toId === curr) neighbor = road.fromId;
      if (!neighbor || !unvisited.has(neighbor)) continue;

      const alt = bestD + road.days;
      const destMods = getLocationModifiers(locById.get(neighbor));
      const effRoadDanger = Math.max(1, Math.min(3, road.danger + destMods.dangerDelta));
      const altDanger = Math.max(danger.get(curr) ?? 0, effRoadDanger);
      const curDist = dist.get(neighbor) ?? Infinity;
      if (alt < curDist || (alt === curDist && altDanger < (danger.get(neighbor) ?? 99))) {
        dist.set(neighbor, alt);
        danger.set(neighbor, altDanger);
        prev.set(neighbor, curr);
      }
    }
  }

  const totalDays = dist.get(toId) ?? Infinity;
  if (!Number.isFinite(totalDays)) return null;

  const path: string[] = [];
  let cursor: string | undefined = toId;
  while (cursor) {
    path.unshift(cursor);
    if (cursor === fromId) break;
    cursor = prev.get(cursor);
  }
  if (path[0] !== fromId) return null;

  return {
    path,
    totalDays,
    totalCost: totalDays * BASELINE.travelCostPerDay,
    maxDanger: danger.get(toId) ?? 1,
  };
}

export interface MultiHopTravelPlan {
  destLoc: LocationNode;
  pathIds: string[];
  viaNames: string[];
  hops: number;
  totalDays: number;
  totalCost: number;
  maxDanger: number;
  isDirect: boolean;
}

/**
 * Plans either a direct road trip (allowed to adjacent undiscovered locations too) or a
 * multi-hop shortest path to any discovered faraway location on the world map.
 */
export function planMultiHopTravel(
  save: WorldSave,
  destLocationId: string,
): MultiHopTravelPlan | null {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.locationId === destLocationId) return null;
  const destLoc = save.map.locations.find((l) => l.id === destLocationId);
  if (!destLoc) return null;

  const directRoad = save.map.roads.find(
    (r) =>
      (r.fromId === pc.locationId && r.toId === destLocationId) ||
      (r.toId === pc.locationId && r.fromId === destLocationId),
  );
  if (directRoad) {
    const destMods = getLocationModifiers(destLoc);
    const effDanger = Math.max(1, Math.min(3, directRoad.danger + destMods.dangerDelta));
    return {
      destLoc,
      pathIds: [pc.locationId, destLocationId],
      viaNames: [],
      hops: 1,
      totalDays: directRoad.days,
      totalCost: directRoad.days * BASELINE.travelCostPerDay,
      maxDanger: effDanger,
      isDirect: true,
    };
  }

  // Multi-hop auto-routing is only allowed for discovered destinations
  if (!destLoc.discovered) return null;

  const route = findShortestPath(save.map, pc.locationId, destLocationId);
  if (!route || route.path.length < 2) return null;

  const locById = new Map(save.map.locations.map((l) => [l.id, l]));
  let maxEffDanger = 1;
  for (let i = 0; i < route.path.length - 1; i++) {
    const from = route.path[i];
    const to = route.path[i + 1];
    const road = save.map.roads.find(
      (r) => (r.fromId === from && r.toId === to) || (r.toId === from && r.fromId === to),
    );
    const toLoc = locById.get(to);
    const mods = getLocationModifiers(toLoc);
    const d = Math.max(1, Math.min(3, (road?.danger ?? 1) + mods.dangerDelta));
    if (d > maxEffDanger) maxEffDanger = d;
  }

  const viaNames = route.path.slice(1, -1).map((id) => {
    const loc = locById.get(id);
    return loc?.discovered ? loc.name : '未知之地';
  });

  return {
    destLoc,
    pathIds: route.path,
    viaNames,
    hops: route.path.length - 1,
    totalDays: route.totalDays,
    totalCost: route.totalCost,
    maxDanger: maxEffDanger,
    isDirect: false,
  };
}

/**
 * Dynamically generates 2-3 context-aware free-action prompt chips from local NPCs,
 * active quest, or player inventory (zero AI calls).
 */
export function buildFreeActionSuggestions(save: WorldSave, pack?: EraPack): string[] {
  const pc = save.characters[save.activeCharacterId];
  if (!pc) return [];
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  const suggestions: string[] = [];

  const activeQuest = getFocusedQuest(save, pack);
  if (activeQuest) {
    suggestions.push(`暗中查探「${activeQuest.title}」的幕后线索`);
  }

  const localNpc = Object.values(save.characters).find(
    (c) =>
      c.status === 'alive' &&
      !c.isPlayerControlled &&
      !c.retired &&
      c.locationId === pc.locationId &&
      save.year - c.birthYear >= BASELINE.adulthoodAge,
  );
  if (localNpc) {
    suggestions.push(`借闲谈试探${localNpc.name}（${localNpc.occupation}）口风`);
  }

  const usefulItem = pc.inventory.find((i) => i.category !== 'quest');
  if (usefulItem && suggestions.length < 3) {
    suggestions.push(`亮出随身「${usefulItem.name}」套近乎或验真伪`);
  }

  if (suggestions.length < 3) {
    const place = loc?.name ?? '此地';
    suggestions.push(
      loc?.kind === 'wilderness'
        ? `细察${place}荒野足迹与隐蔽小径`
        : `在${place}茶肆酒馆留心过往客商私语`,
    );
  }

  return suggestions.slice(0, 3);
}

export function travelRouteToLocation(
  save: WorldSave,
  destLocationId: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult') {
    throw new Error('当前阶段不能赶路出行。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('请先确认当前掷骰。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc) throw new Error('找不到当前角色。');
  if (pc.locationId === destLocationId) {
    throw new Error('你已身在此地。');
  }

  const destLoc = save.map.locations.find((l) => l.id === destLocationId);
  if (!destLoc || !destLoc.discovered) {
    throw new Error('目标地点尚未探明，请先打听消息或逐段探索前往。');
  }
  const route = findShortestPath(save.map, pc.locationId, destLocationId);
  if (!route || route.path.length < 2) {
    throw new Error('暂无通往目标地点的可行道路。');
  }

  let nextSave = save;
  for (const hopId of route.path.slice(1)) {
    nextSave = travelToLocation(nextSave, hopId, pack);
    if (
      nextSave.phase !== 'adult' ||
      nextSave.pendingRoll !== null ||
      nextSave.activeTroubleCrisis
    ) {
      break;
    }
  }
  return nextSave;
}

export function travelToLocation(
  save: WorldSave,
  destLocationId: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult') {
    throw new Error('当前阶段不能赶路出行。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('请先确认当前掷骰。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (pc.locationId === destLocationId) {
    throw new Error('你已身在此地。');
  }
  const road = save.map.roads.find(
    (r) =>
      (r.fromId === pc.locationId && r.toId === destLocationId) ||
      (r.toId === pc.locationId && r.fromId === destLocationId),
  );
  if (!road) {
    throw new Error('两地之间无直通道路，请先沿路前往邻近地点。');
  }

  const dest = save.map.locations.find((l) => l.id === destLocationId)!;
  const cost = road.days * BASELINE.travelCostPerDay;
  let nextMoney = pc.money;
  let nextHp = pc.hp;
  let costNote = `盘缠花费 ${cost} 钱`;

  if (pc.money >= cost) {
    nextMoney -= cost;
  } else {
    nextHp = Math.max(1, pc.hp - 1);
    costNote = '盘缠不足只得露宿赶路，未动用余银却耗去些许精力（HP -1）';
  }

  const companion =
    save.companionNpcId &&
    save.characters[save.companionNpcId]?.status === 'alive' &&
    save.characters[save.companionNpcId]?.locationId === pc.locationId
      ? save.characters[save.companionNpcId]
      : null;

  let nextSave: WorldSave = {
    ...save,
    pinnedQuestOffer: undefined,
    map: {
      ...save.map,
      locations: save.map.locations.map((l) =>
        l.id === destLocationId ? { ...l, discovered: true } : l,
      ),
    },
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        locationId: destLocationId,
        money: nextMoney,
        hp: nextHp,
      },
      ...(companion
        ? {
            [companion.id]: {
              ...companion,
              locationId: destLocationId,
            },
          }
        : {}),
    },
  };

  nextSave = advanceDays(nextSave, road.days, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'travel',
    actorId: pc.id,
    locationId: destLocationId,
    summary: `耗时 ${road.days} 日赶赴【${dest.name}】（${costNote}${companion ? `，伙伴${companion.name}同行` : ''}）`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `你${companion ? `与同行伙伴${companion.name}一道` : ''}跋涉 ${road.days} 日抵达【${dest.name}】（${costNote}）。${dest.description}`,
  );

  // Storyteller travel world-dice trigger (destination status tags affect effective danger)
  const directive = evaluateStoryteller(nextSave);
  const destMods = getLocationModifiers(dest);
  const effectiveDanger = Math.max(1, Math.min(3, road.danger + destMods.dangerDelta));
  const triggerProb = Math.min(0.75, directive.worldDiceChance + (effectiveDanger - 1) * 0.12);
  const [roll, r1] = nextFloat(nextSave.rngState);
  nextSave = { ...nextSave, rngState: r1 };
  if (roll < triggerProb) {
    const picked = pickRandomAdultDomain(nextSave);
    const wd = rollAdultWorldDice(picked.save, picked.domain, pack);
    nextSave = recordStorytellerOutcome(wd.save, wd.outcome.tier, true);
    if (nextSave.characters[pc.id].hp <= 0) {
      nextSave = triggerNearDeathCheck(nextSave, wd.outcome.event.title);
    }
  }

  nextSave = maybeTriggerTroubleCrisis(nextSave, 0.35);

  // Notorious PC entering a city or town risks an official checkpoint / wanted inspection
  if (
    nextSave.phase === 'adult' &&
    nextSave.pendingRoll === null &&
    !nextSave.activeTroubleCrisis &&
    isNotorious(nextSave.characters[pc.id]) &&
    (dest.kind === 'city' || dest.kind === 'town')
  ) {
    const [chkRoll, rChk] = nextFloat(nextSave.rngState);
    nextSave = { ...nextSave, rngState: rChk };
    const chkChance = dest.kind === 'city' ? 0.35 : 0.2;
    if (chkRoll < chkChance) {
      nextSave = startWantedCheckpoint(nextSave, dest.name);
    }
  }

  return nextSave;
}

export function maybeTriggerTroubleCrisis(save: WorldSave, chance = 0.35): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll !== null || save.activeTroubleCrisis) return save;
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive' || !pc.trouble) return save;
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  if (!loc || loc.kind === 'wilderness') return save;

  const [roll, nextRng] = nextFloat(save.rngState);
  let nextSave: WorldSave = { ...save, rngState: nextRng };
  if (roll >= chance) return nextSave;

  const tr = pc.trouble;
  const titleMap: Record<typeof tr.kind, string> = {
    debt: '旧债催逼上门',
    rival: '暗敌寻衅发难',
    secret: '旧秘风声走漏',
    feud: '宿怨寻仇上门',
  };
  const crisis = {
    kind: tr.kind,
    title: titleMap[tr.kind],
    summary: tr.summary,
    amount: tr.amount,
  };
  nextSave = {
    ...nextSave,
    activeTroubleCrisis: crisis,
  };
  nextSave = resetClockByKind(nextSave, 'trouble');
  nextSave = appendEventLog(nextSave, {
    type: 'trouble_triggered',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `随身隐患爆发：【${crisis.title}】${tr.summary}`,
    payload: { kind: tr.kind, amount: tr.amount },
  });
  nextSave = appendNarrative(
    nextSave,
    'event',
    `【隐患爆发 · ${crisis.title}】在${loc.name}立足未稳，你背负的麻烦终究找上门来：${tr.summary}`,
  );
  return nextSave;
}

export function performRest(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法休整。');
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  const isWild = loc?.kind === 'wilderness';
  const intactEstate = getEstateAtLocation(save, pc.locationId, true);
  const locMods = getLocationModifiers(loc);
  const cost = isWild || intactEstate ? 0 : Math.max(5, BASELINE.restCost + locMods.restCostDelta);
  const heal = isWild
    ? 2
    : Math.max(1, BASELINE.restHeal + locMods.restHealDelta + (intactEstate ? 1 : 0));

  if (!isWild && !intactEstate && pc.money < cost) {
    throw new Error(`客栈休整需 ${cost} 钱，手头银两不足。`);
  }

  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        money: pc.money - cost,
        hp: Math.min(pc.maxHp, pc.hp + heal),
      },
    },
  };
  nextSave = advanceDays(nextSave, BASELINE.restDays, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'rest',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: isWild
      ? `野外露宿 ${BASELINE.restDays} 日，恢复 ${heal} HP`
      : intactEstate
        ? `于祖宅【${intactEstate.name}】免费休整 ${BASELINE.restDays} 日，恢复 ${heal} HP`
        : `客栈休整 ${BASELINE.restDays} 日，花 ${cost} 钱恢复 ${heal} HP`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    isWild
      ? `你在荒野歇脚亭将就歇了 ${BASELINE.restDays} 日，勉强恢复些气力（HP +${heal}）。`
      : intactEstate
        ? `你回到【${intactEstate.name}】闭门歇息 ${BASELINE.restDays} 日，不费分文，气血大复（HP +${heal}）。`
        : `你在客栈安稳歇息 ${BASELINE.restDays} 日，花费 ${cost} 钱，精神大为好转（HP +${heal}）。`,
  );
  return maybeTriggerTroubleCrisis(nextSave, 0.35);
}

export function performHeal(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法就医。');
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  if (loc?.kind === 'wilderness') {
    throw new Error('荒野之中并无医馆，须先赶回城镇或村落就医。');
  }
  const locMods = getLocationModifiers(loc);
  const clinicCost = Math.max(10, BASELINE.clinicCost + locMods.clinicCostDelta);
  if (pc.money < clinicCost) {
    throw new Error(`医馆疗伤需 ${clinicCost} 钱，手头银两不足。`);
  }
  const medBonus = pc.skills.medicine >= 1 ? 2 : 0;
  const heal = BASELINE.clinicHeal + medBonus;

  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        money: pc.money - clinicCost,
        hp: Math.min(pc.maxHp, pc.hp + heal),
      },
    },
  };
  nextSave = advanceDays(nextSave, BASELINE.clinicDays, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'heal',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `医馆诊治 ${BASELINE.clinicDays} 日，花 ${clinicCost} 钱恢复 ${heal} HP`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `郎中为你敷药煎汤，调理 ${BASELINE.clinicDays} 日（花 ${clinicCost} 钱），伤势大愈（HP +${heal}）。`,
  );
  return nextSave;
}

export function performOddJob(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法做短工。');
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  if (loc?.kind === 'wilderness') {
    throw new Error('荒野之中无处做短工，须先前往城镇或村落。');
  }
  const locMods = getLocationModifiers(loc);
  const [baseReward, r1] = nextInt(save.rngState, BASELINE.oddJobMinReward, BASELINE.oddJobMaxReward);
  const reward = Math.max(10, baseReward + locMods.oddJobDelta);
  let nextSave: WorldSave = {
    ...save,
    rngState: r1,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        money: pc.money + reward,
      },
    },
  };
  nextSave = advanceDays(nextSave, BASELINE.oddJobDays, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'odd_job',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `做了 ${BASELINE.oddJobDays} 日短工，挣得 ${reward} 钱`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `你在市集码头帮工 ${BASELINE.oddJobDays} 日，虽颇劳累，却实实在在挣回 ${reward} 钱。`,
  );
  return maybeTriggerTroubleCrisis(nextSave, 0.35);
}

export function talkToNpc(
  save: WorldSave,
  npcId: string,
  intent: 'ask' | 'rumor' | 'gift' | 'trade' | 'quest' | 'intimidate' | 'persuade',
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法与人交谈。');
  const initialPc = save.characters[save.activeCharacterId];
  const initialNpc = save.characters[npcId];
  if (!initialNpc || initialNpc.status !== 'alive') throw new Error('对方已不在此世。');
  if (initialNpc.id === initialPc.id) throw new Error('不能与自己交谈。');
  if (initialNpc.locationId !== initialPc.locationId) throw new Error('对方并不在此地。');

  let nextSave = save;
  if (initialNpc.depth === 'shallow') {
    nextSave = promoteShallowNpc(nextSave, npcId, pack);
  }
  const pc = nextSave.characters[nextSave.activeCharacterId];
  const npc = nextSave.characters[npcId];

  if (intent === 'ask') {
    const memory = recallSharedHistory(nextSave, npc);
    if (memory) return memory;
    const existingRel = pc.relationships.find((r) => r.targetId === npc.id);
    const currentAffinity = existingRel?.affinity ?? 0;
    const isHostile =
      currentAffinity < 0 || existingRel?.type === 'rival' || existingRel?.type === 'creditor';
    // Free casual chat only warms neutral/friendly acquaintances up to 20; hostile rivals won't melt from small talk
    const affinityGain = !isHostile && currentAffinity < 20 ? Math.min(3, 20 - currentAffinity) : 0;
    const msg = isHostile
      ? `${npc.name}见你搭话，神色冷淡，只敷衍了两句便转身忙活自己的事。`
      : affinityGain > 0
        ? `你与${npc.name}（${npc.occupation}，性格：${npc.traits.join('、')}）攀谈片刻。对方言谈间流露出近来心愿是「${npc.goal}」。`
        : `你又与${npc.name}（${npc.occupation}）闲聊了几句，彼此已算熟络，单靠寒暄难再增进深交。对方近来仍念着「${npc.goal}」。`;
    if (affinityGain > 0) {
      nextSave = {
        ...nextSave,
        characters: {
          ...nextSave.characters,
          [pc.id]: upsertAffinity(pc, npc.id, affinityGain),
          [npc.id]: upsertAffinity(npc, pc.id, affinityGain),
        },
      };
    }
    nextSave = appendNarrative(nextSave, 'dialogue', msg);
    return appendEventLog(nextSave, { type: 'talk_npc', actorId: pc.id, summary: `与${npc.name}寒暄交谈` });
  }

  if (intent === 'rumor') {
    if (npcSeasonStatus(nextSave, npc.id).heard) {
      return appendNarrative(nextSave, 'dialogue', `${npc.name}摇头道：“近来的事都说过了。你问问旁人，或是下季再来。”`);
    }
    const hiddenLoc = nextSave.map.locations.find((l) => !l.discovered);
    if (hiddenLoc) {
      nextSave = {
        ...nextSave,
        map: {
          ...nextSave.map,
          locations: nextSave.map.locations.map((l) =>
            l.id === hiddenLoc.id ? { ...l, discovered: true } : l,
          ),
        },
      };
      nextSave = appendNarrative(
        nextSave,
        'dialogue',
        `${npc.name}压低声音道：“若要往外走，【${hiddenLoc.name}】那边近来风声很紧——${hiddenLoc.description}”（世界地图已揭示该地点）`,
      );
    } else {
      // Uncover a local NPC's secret as a clue if one is still unknown (dedup against ALL clues including consumed)
      const knownSecretsSet = new Set(nextSave.knownSecretNpcIds ?? []);
      const existingClueTargets = new Set(
        (nextSave.clues ?? []).filter((c) => c.targetNpcId).map((c) => c.targetNpcId!),
      );
      const gossipTarget = Object.values(nextSave.characters).find(
        (c) =>
          c.id !== pc.id &&
          c.id !== npc.id &&
          c.status === 'alive' &&
          c.depth === 'full' &&
          c.locationId === pc.locationId &&
          c.secret.trim().length > 0 &&
          !existingClueTargets.has(c.id) &&
          !knownSecretsSet.has(c.id),
      );
      if (gossipTarget) {
        nextSave = {
          ...nextSave,
          knownSecretNpcIds: [...(nextSave.knownSecretNpcIds ?? []), gossipTarget.id],
        };
        nextSave = recordClue(nextSave, {
          source: `向${npc.name}打听`,
          targetNpcId: gossipTarget.id,
          summary: `${gossipTarget.name}的隐情：${gossipTarget.secret}`,
        });
        nextSave = appendNarrative(
          nextSave,
          'dialogue',
          `${npc.name}凑近耳语：“别说是我讲的，本地的${gossipTarget.name}（${gossipTarget.occupation}）背地里${gossipTarget.secret}。”（已记入「线索与把柄账本」）`,
        );
      } else {
        const oracleRes = rollOraclePrompt(nextSave, pack, 'rumor');
        nextSave = oracleRes.save;
        nextSave = appendEventLog(nextSave, {
          type: 'oracle_rumor',
          actorId: pc.id,
          locationId: pc.locationId,
          summary: `神谕传闻【${oracleRes.entry.pairLabel}】`,
          payload: {
            actionWord: oracleRes.entry.actionWord,
            motifWord: oracleRes.entry.motifWord,
            eraStyle: oracleRes.entry.eraStyle,
          },
        });
        nextSave = appendNarrative(
          nextSave,
          'dialogue',
          `${npc.name}压低声线道：“${oracleRes.entry.text}”（神谕双词：${oracleRes.entry.pairLabel}）`,
        );
      }
    }
    return appendEventLog(nextSave, {
      type: 'rumor_npc', actorId: pc.id, summary: `向${npc.name}打听消息`, payload: { npcId },
    });
  }

  if (intent === 'gift') {
    checkGiftAvailable(nextSave, npc.id);
    if (pc.money < BASELINE.giftCost) {
      throw new Error(`赠礼置办需 ${BASELINE.giftCost} 钱，银两不足。`);
    }
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: { ...upsertAffinity(pc, npc.id, 15), money: pc.money - BASELINE.giftCost },
        [npc.id]: upsertAffinity(npc, pc.id, 15),
      },
    };
    nextSave = appendNarrative(
      nextSave,
      'dialogue',
      `你备了份 ${BASELINE.giftCost} 钱的薄礼相赠，${npc.name}喜笑颜开，与你情分大增。`,
    );
    return appendEventLog(nextSave, {
      type: 'gift_npc', actorId: pc.id, summary: `赠礼予${npc.name}`, payload: { npcId },
    });
  }

  if (intent === 'trade') {
    const med = pack.shopItems[0];
    if (!med || pc.money < med.value) {
      throw new Error(`向${npc.name}购置「${med?.name ?? '伤药'}」需 ${med?.value ?? 30} 钱，手头不足。`);
    }
    const alloc = allocateId(nextSave, 'item');
    nextSave = alloc.save;
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: {
          ...pc,
          money: pc.money - med.value,
          inventory: [...pc.inventory, { id: alloc.id, ...med }],
        },
        [npc.id]: {
          ...npc,
          money: npc.money + med.value,
        },
      },
    };
    nextSave = appendNarrative(
      nextSave,
      'dialogue',
      `你花 ${med.value} 钱向${npc.name}买下「${med.name}」收入行囊${med.category === 'medicine' ? '，伤时可在「角色」面板中取出敷用' : ''}。`,
    );
    return appendEventLog(nextSave, {
      type: 'trade_npc',
      actorId: pc.id,
      locationId: pc.locationId,
      summary: `花 ${med.value} 钱向${npc.name}购入「${med.name}」存入行囊`,
      payload: { npcId: npc.id, itemName: med.name, cost: med.value },
    });
  }

  if (intent === 'intimidate') {
    const toughTraits = ['冷峻', '多疑', '沉稳', '倔强', '隐忍', '狠辣'];
    const softTraits = ['仁厚', '实诚', '厚道', '热心'];
    const toughHit = npc.traits.find((t) => toughTraits.includes(t));
    const softHit = npc.traits.find((t) => softTraits.includes(t));
    const traitBonus = toughHit ? 1 : softHit ? -1 : 0;
    const resistSkill = Math.max(npc.skills.intimidate, npc.skills.perception);
    const reasonParts = [`对手心智/警觉`];
    if (toughHit) reasonParts.push(`「${toughHit}」抗压 +1`);
    else if (softHit) reasonParts.push(`「${softHit}」心软 -1`);

    const circ = evaluateRollCircumstances(nextSave, pc, {
      attribute: 'charm',
      skill: 'intimidate',
      targetNpcId: npc.id,
      locationId: pc.locationId,
    });

    return startContestedSkillCheck(nextSave, {
      purpose: 'adult_action',
      label: `威慑${npc.name}套问隐秘`,
      actorId: pc.id,
      attribute: 'charm',
      skill: 'intimidate',
      rollMode: circ.mode,
      advantageReasons: circ.advantageReasons,
      disadvantageReasons: circ.disadvantageReasons,
      opponentName: npc.name,
      opponentId: npc.id,
      opponentAttributeMod: npc.attributes.mind,
      opponentSkillMod: resistSkill,
      opponentExtraMod: traitBonus,
      opponentReason: reasonParts.join('，'),
      context: {
        action: 'intimidate_npc',
        npcId: npc.id,
        traitDisadvantage: circ.traitDisadvantage,
      },
      preview: {
        crit_success: '大成功：压倒对方气势，对方和盘托出隐秘并献上钱财。',
        success: '成功：套出对方的隐秘，但结下怨隙。',
        failure: '失败：未能压过对方，你名声受损且结怨。',
        crit_failure: '大失败：激怒对方，招来乡邻斥骂与记恨。',
      },
    });
  }

  if (intent === 'persuade') {
    const guardedTraits = ['多疑', '冷峻', '嗜利', '精明', '倔强', '记仇'];
    const openTraits = ['豪爽', '仁厚', '热心', '厚道', '重义'];
    const guardedHit = npc.traits.find((t) => guardedTraits.includes(t));
    const openHit = npc.traits.find((t) => openTraits.includes(t));
    const currentAff = pc.relationships.find((r) => r.targetId === npc.id)?.affinity ?? 0;
    const affMod = currentAff >= 40 ? -2 : currentAff >= 15 ? -1 : currentAff <= -20 ? 2 : 0;
    const traitMod = guardedHit ? 1 : openHit ? -1 : 0;
    const reasonParts: string[] = [];
    if (guardedHit) reasonParts.push(`「${guardedHit}」难松口 +1`);
    else if (openHit) reasonParts.push(`「${openHit}」好说话 -1`);
    if (affMod < 0) reasonParts.push(`旧交情分 ${affMod}`);
    else if (affMod > 0) reasonParts.push(`心怀芥蒂 +${affMod}`);

    const circ = evaluateRollCircumstances(nextSave, pc, {
      attribute: 'charm',
      skill: 'persuasion',
      targetNpcId: npc.id,
      locationId: pc.locationId,
    });

    return startContestedSkillCheck(nextSave, {
      purpose: 'adult_action',
      label: `劝说${npc.name}相助`,
      actorId: pc.id,
      attribute: 'charm',
      skill: 'persuasion',
      rollMode: circ.mode,
      advantageReasons: circ.advantageReasons,
      disadvantageReasons: circ.disadvantageReasons,
      opponentName: npc.name,
      opponentId: npc.id,
      opponentAttributeMod: npc.attributes.mind,
      opponentSkillMod: Math.max(npc.skills.persuasion, npc.skills.perception),
      opponentExtraMod: traitMod + affMod,
      opponentReason: reasonParts.join('，') || '对手审慎权衡',
      context: {
        action: 'persuade_npc',
        npcId: npc.id,
        traitDisadvantage: circ.traitDisadvantage,
      },
      preview: {
        crit_success: '大成功：言辞入心，对方倾力相助（赠盘缠或透露秘闻）且好感大增。',
        success: '成功：说动对方，好感提升并探得有用风声。',
        failure: '失败：对方婉拒所请，略生疏离。',
        crit_failure: '大失败：言辞失当令对方反感，好感与名声受损。',
      },
    });
  }

  // intent === 'quest'
  if (nextSave.year - npc.birthYear < BASELINE.adulthoodAge) {
    return appendNarrative(
      nextSave,
      'dialogue',
      `${npc.name}尚年幼，眨了眨眼摇头道：“家里大人不许我乱托外人办事。”`,
    );
  }
  const offers = generateQuestOffers(nextSave, pack, npc.id, 1);
  if (offers.length === 0) {
    return appendNarrative(nextSave, 'dialogue', `${npc.name}摆手道：“眼下倒无急事相托，日后再来吧。”`);
  }
  nextSave = {
    ...nextSave,
    pinnedQuestOffer: offers[0],
  };
  return appendNarrative(
    nextSave,
    'dialogue',
    `${npc.name}神色一肃：“你来得正好！我这有一桩【${offers[0].title}】的委托（酬银 ${offers[0].rewardMoney} 钱），可在下方委托栏接下。”`,
  );
}

export function startTranslatedFreeAction(
  save: WorldSave,
  translated: TranslatedFreeAction,
): WorldSave {
  if (save.phase !== 'adult') {
    throw new Error('仅可在成年阶段尝试自由行动。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('已有待确认的掷骰，请先处理。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc) throw new Error('找不到当前角色。');

  if (!translated.feasible) {
    const reason = translated.rejectReason || '此举当下难以施行。';
    let nextSave = appendNarrative(save, 'system', `【无法施行】你意欲「${translated.userText}」——${reason}`);
    return appendEventLog(nextSave, {
      type: 'free_action_rejected',
      actorId: pc.id,
      locationId: pc.locationId,
      summary: `自由行动「${translated.userText}」未施行：${reason}`,
    });
  }

  const stAdj = getStorytellerDcAdjustment(save);
  const effectiveDc = DIFFICULTY_DC[translated.difficulty] + stAdj.delta;
  const circ = evaluateRollCircumstances(save, pc, {
    attribute: translated.attribute,
    skill: translated.skill,
    locationId: pc.locationId,
  });

  return startSkillCheck(save, {
    purpose: 'adult_action',
    label: `自由行动 · ${translated.label}`,
    actorId: pc.id,
    attribute: translated.attribute,
    skill: translated.skill,
    difficulty: translated.difficulty,
    customDc: effectiveDc,
    dcModifierNotes: stAdj.reason ? [stAdj.reason] : undefined,
    rollMode: circ.mode,
    advantageReasons: circ.advantageReasons,
    disadvantageReasons: circ.disadvantageReasons,
    context: {
      action: 'free_action',
      isFreeAction: true,
      translated: translated as unknown as Record<string, unknown>,
      traitDisadvantage: circ.traitDisadvantage,
    },
    preview: translated.outcomePreview,
  });
}

export function useItem(save: WorldSave, itemId: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法使用行囊物品。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc) throw new Error('找不到当前角色。');
  const item = pc.inventory.find((i) => i.id === itemId);
  if (!item) throw new Error('行囊中未找到该物品。');
  if (item.category !== 'medicine') {
    throw new Error(`「${item.name}」并非可直接敷用的药物，可选择典当换银或赠予在场人物。`);
  }
  if (pc.hp >= pc.maxHp) {
    throw new Error('你当下气血充盈，无需浪费伤药。');
  }
  const heal = 5 + (pc.skills.medicine >= 1 ? 2 : 0);
  const nextHp = Math.min(pc.maxHp, pc.hp + heal);
  const actualHeal = nextHp - pc.hp;

  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        hp: nextHp,
        inventory: pc.inventory.filter((i) => i.id !== itemId),
      },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'item_used',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `敷用「${item.name}」，恢复 ${actualHeal} 点健康（${pc.hp} → ${nextHp}）`,
    payload: { itemId: item.id, itemName: item.name, heal: actualHeal },
  });
  return appendNarrative(
    nextSave,
    'narration',
    `你取出随身「${item.name}」敷于伤处，疼痛顿减，气血恢复 ${actualHeal} 点（当前 ${nextHp}/${pc.maxHp}）。`,
  );
}

export function computePawnValue(itemValue: number, tradeSkill: number, bonusRatio = 0): number {
  const ratio = Math.min(0.98, 0.65 + Math.max(0, tradeSkill) * 0.1 + bonusRatio);
  return Math.max(5, Math.round(itemValue * ratio));
}

export function pawnItem(save: WorldSave, itemId: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法典当物品。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc) throw new Error('找不到当前角色。');
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  const wildernessFence = loc?.kind === 'wilderness' && isNotorious(pc);
  if (!loc || (loc.kind === 'wilderness' && !wildernessFence)) {
    throw new Error('荒野之中并无当铺商贾，须前往城镇或村落方能典当（恶名绿林人物可在荒野黑市销赃）。');
  }
  const item = pc.inventory.find((i) => i.id === itemId);
  if (!item) throw new Error('行囊中未找到该物品。');
  if (item.category === 'quest') {
    throw new Error('委托要物不可典当。');
  }

  const locMods = getLocationModifiers(loc);
  const basePayout = computePawnValue(item.value, pc.skills.trade, locMods.pawnBonusRatio);
  const payout = wildernessFence ? Math.max(5, Math.round(basePayout * 0.85)) : basePayout;
  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        money: pc.money + payout,
        inventory: pc.inventory.filter((i) => i.id !== itemId),
      },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'item_pawned',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: wildernessFence
      ? `在${loc.name}暗市销赃「${item.name}」，换得 ${payout} 钱`
      : `在${loc.name}典当「${item.name}」，换得 ${payout} 钱`,
    payload: { itemId: item.id, itemName: item.name, payout, blackMarket: wildernessFence },
  });
  return appendNarrative(
    nextSave,
    'narration',
    wildernessFence
      ? `你凭绿林恶名寻到${loc.name}暗桩，将「${item.name}」私下脱手销赃，实收 ${payout} 钱。`
      : `你在${loc.name}寻了家当铺，将「${item.name}」折价典出，实收 ${payout} 钱。`,
  );
}

export function giftItem(save: WorldSave, itemId: string, npcId: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法赠物。');
  }
  const pc = save.characters[save.activeCharacterId];
  const npc = save.characters[npcId];
  if (!pc) throw new Error('找不到当前角色。');
  if (!npc || npc.status !== 'alive') throw new Error('对方已不在此世。');
  if (npc.id === pc.id) throw new Error('不能把东西赠给自己。');
  if (npc.locationId !== pc.locationId) throw new Error('对方并不在此地。');
  checkGiftAvailable(save, npcId);

  const item = pc.inventory.find((i) => i.id === itemId);
  if (!item) throw new Error('行囊中未找到该物品。');
  if (item.category === 'quest') {
    throw new Error('委托要物不可私自转赠。');
  }

  const bonus = item.category === 'heirloom' || item.category === 'valuables' ? 5 : 0;
  const affGain = Math.max(8, Math.min(30, Math.round(item.value / 2) + bonus));

  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...upsertAffinity(pc, npc.id, affGain),
        inventory: pc.inventory.filter((i) => i.id !== itemId),
      },
      [npc.id]: {
        ...upsertAffinity(npc, pc.id, affGain),
        inventory: [...npc.inventory, item],
      },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'item_gifted',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `将「${item.name}」赠予${npc.name}（好感 +${affGain}）`,
    payload: { itemId: item.id, itemName: item.name, npcId: npc.id, affinityGain: affGain },
  });
  return appendNarrative(
    nextSave,
    'dialogue',
    `你将随身的「${item.name}」双手奉予${npc.name}。对方细看之下颇为动容，郑重收下（好感 +${affGain}）。`,
  );
}

export interface BondOptionInfo {
  kind: 'sworn' | 'marry' | 'apprentice';
  label: string;
  costMoney: number;
  available: boolean;
  reason?: string;
}

const INTIMATE_OR_FAMILY_REL_TYPES = new Set([
  'parent',
  'child',
  'sibling',
  'spouse',
  'sworn',
  'mentor',
  'apprentice',
]);

function isBloodKin(a: Character, b: Character): boolean {
  if ((a.wish?.search && a.wish.targetNpcId === b.id) ||
      (b.wish?.search && b.wish.targetNpcId === a.id)) return true;
  if (
    a.family.parentIds.includes(b.id) ||
    a.family.childIds.includes(b.id) ||
    a.family.siblingIds.includes(b.id) ||
    b.family.parentIds.includes(a.id) ||
    b.family.childIds.includes(a.id) ||
    b.family.siblingIds.includes(a.id)
  ) {
    return true;
  }
  if (
    a.family.parentIds.length > 0 &&
    b.family.parentIds.some((pid) => a.family.parentIds.includes(pid))
  ) {
    return true;
  }
  return false;
}

/**
 * Computes eligible adult legacy bonds (结义 / 结亲 / 收徒) with a local living full adult NPC
 * once affinity reaches BASELINE.bondAffinityThreshold (70).
 */
export function getEligibleBondOptions(save: WorldSave, npcId: string): BondOptionInfo[] {
  if (save.phase !== 'adult') return [];
  const pc = save.characters[save.activeCharacterId];
  const npc = save.characters[npcId];
  if (!pc || !npc || pc.status !== 'alive' || npc.status !== 'alive') return [];
  if (npc.id === pc.id || npc.depth !== 'full' || npc.locationId !== pc.locationId) return [];

  const pcAge = save.year - pc.birthYear;
  const npcAge = save.year - npc.birthYear;
  if (pcAge < BASELINE.adulthoodAge || npcAge < BASELINE.adulthoodAge) return [];

  const rel = pc.relationships.find((r) => r.targetId === npc.id);
  const affinity = rel?.affinity ?? 0;
  if (affinity < BASELINE.bondAffinityThreshold) return [];

  if (rel && INTIMATE_OR_FAMILY_REL_TYPES.has(rel.type)) return [];
  if (isBloodKin(pc, npc)) return [];

  const ageGap = Math.abs(pcAge - npcAge);
  const livingSwornCount = pc.relationships.filter(
    (r) => r.type === 'sworn' && save.characters[r.targetId]?.status === 'alive',
  ).length;
  const livingApprenticeCount = pc.relationships.filter(
    (r) => r.type === 'apprentice' && save.characters[r.targetId]?.status === 'alive',
  ).length;
  const pcHasLivingSpouse = Boolean(
    pc.family.spouseId && save.characters[pc.family.spouseId]?.status === 'alive',
  );
  const npcHasLivingSpouse = Boolean(
    npc.family.spouseId && save.characters[npc.family.spouseId]?.status === 'alive',
  );
  const npcHasLivingMentor = npc.relationships.some(
    (r) => r.type === 'mentor' && save.characters[r.targetId]?.status === 'alive',
  );
  const pcTopSkillRank = Math.max(...Object.values(pc.skills));

  const options: BondOptionInfo[] = [];

  // 1. 结义 (Sworn sibling/companion)
  let swornAvail = true;
  let swornReason: string | undefined;
  if (ageGap > 20) {
    swornAvail = false;
    swornReason = '年龄相差逾二十岁，不便平辈结义';
  } else if (livingSwornCount >= BASELINE.maxSwornBonds) {
    swornAvail = false;
    swornReason = `在世义亲已达上限（${BASELINE.maxSwornBonds} 位）`;
  } else if (pc.money < BASELINE.bondCostSworn) {
    swornAvail = false;
    swornReason = `置酒结义需 ${BASELINE.bondCostSworn} 钱`;
  }
  options.push({
    kind: 'sworn',
    label: `金兰结义(${BASELINE.bondCostSworn}钱)`,
    costMoney: BASELINE.bondCostSworn,
    available: swornAvail,
    reason: swornReason,
  });

  // 2. 结亲 (Marriage)
  let marryAvail = true;
  let marryReason: string | undefined;
  if (pcHasLivingSpouse) {
    marryAvail = false;
    marryReason = '你已有在世配偶';
  } else if (npcHasLivingSpouse) {
    marryAvail = false;
    marryReason = `${npc.name}已有在世配偶`;
  } else if (ageGap > 25) {
    marryAvail = false;
    marryReason = '年岁相差悬殊，不合乡俗礼法';
  } else if (pc.money < BASELINE.bondCostMarry) {
    marryAvail = false;
    marryReason = `聘礼喜酒需 ${BASELINE.bondCostMarry} 钱`;
  }
  options.push({
    kind: 'marry',
    label: `结为连理(${BASELINE.bondCostMarry}钱)`,
    costMoney: BASELINE.bondCostMarry,
    available: marryAvail,
    reason: marryReason,
  });

  // 3. 收徒 (Take apprentice)
  let appAvail = true;
  let appReason: string | undefined;
  const ageQualifiedForMentor =
    pcAge >= npcAge + 6 || (pcAge >= npcAge + 3 && pcTopSkillRank >= 2);
  if (!ageQualifiedForMentor) {
    appAvail = false;
    appReason = '须年长对方至少 6 岁（或年长 3 岁且技艺达 +2）方可收徒';
  } else if (npcHasLivingMentor) {
    appAvail = false;
    appReason = `${npc.name}已另有在世师长`;
  } else if (livingApprenticeCount >= BASELINE.maxApprentices) {
    appAvail = false;
    appReason = `门下在世徒弟已达上限（${BASELINE.maxApprentices} 位）`;
  } else if (pc.money < BASELINE.bondCostApprentice) {
    appAvail = false;
    appReason = `敬茶拜师礼需 ${BASELINE.bondCostApprentice} 钱`;
  }
  options.push({
    kind: 'apprentice',
    label: `收为徒弟(${BASELINE.bondCostApprentice}钱)`,
    costMoney: BASELINE.bondCostApprentice,
    available: appAvail,
    reason: appReason,
  });

  return options;
}

export function formBondWithNpc(
  save: WorldSave,
  npcId: string,
  bondKind: 'sworn' | 'marry' | 'apprentice',
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法缔结羁绊。');
  }
  const pc = save.characters[save.activeCharacterId];
  const npc = save.characters[npcId];
  if (!pc || !npc || npc.status !== 'alive') throw new Error('对方已不在此世。');
  if (npc.depth !== 'full') throw new Error('须先深入了解对方，方可缔结深交羁绊。');
  if (npc.locationId !== pc.locationId) throw new Error('对方并不在此地。');

  const options = getEligibleBondOptions(save, npcId);
  const chosen = options.find((o) => o.kind === bondKind);
  if (!chosen) {
    throw new Error(`须与${npc.name}同为成年人、好感达到 ${BASELINE.bondAffinityThreshold} 且未有亲属/师徒关系方可缔结羁绊。`);
  }
  if (!chosen.available) {
    throw new Error(chosen.reason ?? '当前条件尚未满足。');
  }

  const upsertBondRel = (
    ch: Character,
    targetId: string,
    type: Character['relationships'][number]['type'],
    bonusAff: number,
  ): Character['relationships'] => {
    const exists = ch.relationships.some((r) => r.targetId === targetId);
    if (exists) {
      return ch.relationships.map((r) =>
        r.targetId === targetId
          ? { ...r, type, affinity: Math.min(100, Math.max(r.affinity, 75) + bonusAff) }
          : r,
      );
    }
    return [...ch.relationships, { targetId, type, affinity: Math.min(100, 75 + bonusAff) }];
  };

  let nextPc: Character = {
    ...pc,
    money: pc.money - chosen.costMoney,
  };
  let nextNpc: Character = { ...npc };
  let factSummary = '';
  let story = '';
  let taughtSkillNote = '';

  if (bondKind === 'marry') {
    nextPc = {
      ...nextPc,
      family: { ...nextPc.family, spouseId: npc.id },
      relationships: upsertBondRel(nextPc, npc.id, 'spouse', 15),
    };
    nextNpc = {
      ...nextNpc,
      family: { ...nextNpc.family, spouseId: pc.id },
      relationships: upsertBondRel(nextNpc, pc.id, 'spouse', 15),
    };
    factSummary = `${pc.name}与${npc.name}结为夫妇，乡邻贺喜。`;
    story = `你置办了 ${chosen.costMoney} 钱薄礼与酒席，与${npc.name}拜堂成亲、结为连理。从此生死相托，后世亦可续写家门。`;
  } else if (bondKind === 'sworn') {
    nextPc = {
      ...nextPc,
      relationships: upsertBondRel(nextPc, npc.id, 'sworn', 12),
    };
    nextNpc = {
      ...nextNpc,
      relationships: upsertBondRel(nextNpc, pc.id, 'sworn', 12),
    };
    factSummary = `${pc.name}与${npc.name}焚香歃血，结为金兰义亲。`;
    story = `你与${npc.name}置酒 ${chosen.costMoney} 钱，撮土为香、义结金兰。从此祸福同当，若有一日先去，彼此亦能相托身后事。`;
  } else {
    // apprentice: pass +1 rank of PC's best skill if higher than apprentice's rank
    const bestSkillEntry = (Object.entries(pc.skills) as Array<[keyof Character['skills'], number]>)
      .sort((a, b) => b[1] - a[1])[0];
    const nextNpcSkills = { ...npc.skills };
    if (bestSkillEntry && bestSkillEntry[1] > nextNpcSkills[bestSkillEntry[0]]) {
      const sk = bestSkillEntry[0];
      nextNpcSkills[sk] = Math.min(BASELINE.skillMax, nextNpcSkills[sk] + 1);
      taughtSkillNote = `，并亲授其一分看家本事`;
    }
    nextPc = {
      ...nextPc,
      relationships: upsertBondRel(nextPc, npc.id, 'apprentice', 12),
    };
    nextNpc = {
      ...nextNpc,
      skills: nextNpcSkills,
      relationships: upsertBondRel(nextNpc, pc.id, 'mentor', 12),
    };
    factSummary = `${pc.name}收${npc.name}为徒，传授生平技艺。`;
    story = `${npc.name}向你奉茶行拜师礼（花费 ${chosen.costMoney} 钱），正式入你门下${taughtSkillNote}。自此衣钵有人承继。`;
  }

  const fAlloc = allocateId(save, 'fact');
  let nextSave: WorldSave = {
    ...fAlloc.save,
    characters: {
      ...fAlloc.save.characters,
      [pc.id]: nextPc,
      [npc.id]: nextNpc,
    },
    facts: [
      ...fAlloc.save.facts,
      {
        id: fAlloc.id,
        year: fAlloc.save.year,
        season: fAlloc.save.season,
        locationId: pc.locationId,
        involvedNpcIds: [pc.id, npc.id],
        tags: ['bond', bondKind],
        summary: factSummary,
        weight: 2,
      },
    ],
  };

  nextSave = advanceDays(nextSave, 1, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'bond_formed',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: factSummary,
    payload: { npcId: npc.id, bondKind },
  });
  return appendNarrative(nextSave, 'event', `【缔结羁绊】${story}`);
}

export function dismissPassingYearsPrompt(save: WorldSave): WorldSave {
  if (!save.passingYearsPrompt) return save;
  return { ...save, passingYearsPrompt: undefined };
}

export function canRoleplayTraitThisSeason(save: WorldSave, pcId: string): boolean {
  for (let i = save.eventLog.length - 1; i >= 0; i--) {
    const e = save.eventLog[i];
    if (e.year < save.year) break;
    if (
      e.type === 'trait_roleplay' &&
      e.actorId === pcId &&
      e.year === save.year &&
      e.season === save.season &&
      e.payload?.mode === 'active'
    ) {
      return false;
    }
  }
  return true;
}

export function performTraitRoleplay(
  save: WorldSave,
  traitName: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法进行顺从本性扮演。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') throw new Error('找不到当前角色。');
  if (!pc.traits.includes(traitName)) {
    throw new Error(`角色并不具备「${traitName}」这一性格特质。`);
  }
  if (pc.fatePoints >= BASELINE.maxFatePoints) {
    throw new Error(`命运点已达上限（${BASELINE.maxFatePoints}），无需再借扮演积攒。`);
  }
  if (!canRoleplayTraitThisSeason(save, pc.id)) {
    throw new Error('本季已顺从本性领悟过一次，待下季或流年后再行体悟。');
  }

  const generousTraits = ['豪爽', '仁厚', '热心', '厚道', '重义', '实诚'];
  const fierceTraits = ['冷峻', '倔强', '执拗', '记仇', '护短', '急躁'];
  const shrewdTraits = ['精明', '嗜利', '狡黠'];

  let nextMoney = pc.money;
  let nextHp = pc.hp;
  let nextRep = pc.reputation;
  let daysSpent = 1;
  let story = '';

  if (generousTraits.includes(traitName)) {
    if (pc.money >= 15) {
      nextMoney -= 15;
      nextRep = Math.min(BASELINE.reputationMax, pc.reputation + 3);
      story = `你本性「${traitName}」，见街坊窘迫便顺手解囊接济 15 钱，虽荷包略紧却念头通达（名声 +3，命运点 +1）。`;
    } else {
      daysSpent = 2;
      nextRep = Math.min(BASELINE.reputationMax, pc.reputation + 2);
      story = `你本性「${traitName}」，宁可耽搁两日赶路也要替邻里出力搭手，问心无愧（耗时 2 日，名声 +2，命运点 +1）。`;
    }
  } else if (fierceTraits.includes(traitName)) {
    if (pc.hp > 2) {
      nextHp -= 1;
      story = `你本性「${traitName}」，遇事不肯退让半步，硬顶着风浪扛了下来，虽添了些皮外劳损（HP -1），心气却愈发凝聚（命运点 +1）。`;
    } else {
      nextRep = Math.max(BASELINE.reputationMin, pc.reputation - 3);
      story = `你本性「${traitName}」，言语锋芒毕露不愿曲意逢迎，虽招了些冷眼（名声 -3），却守住了自家脾性（命运点 +1）。`;
    }
  } else if (shrewdTraits.includes(traitName)) {
    nextMoney += 15;
    nextRep = Math.max(BASELINE.reputationMin, pc.reputation - 3);
    story = `你本性「${traitName}」，趁市井人情空隙算计出一笔小利（+15 钱），旁人虽暗骂精刮（名声 -3），你却自得其乐（命运点 +1）。`;
  } else {
    daysSpent = 2;
    story = `你顺从「${traitName}」的性子放缓脚步，花了两日细细观察周遭动静、筹谋后路，心境愈稳（耗时 2 日，命运点 +1）。`;
  }

  const nextFate = Math.min(BASELINE.maxFatePoints, pc.fatePoints + 1);
  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        money: nextMoney,
        hp: nextHp,
        reputation: nextRep,
        fatePoints: nextFate,
      },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'trait_roleplay',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `顺从本性扮演「${traitName}」，获 1 点命运点（当前 ${nextFate}/${BASELINE.maxFatePoints}）`,
    payload: { mode: 'active', traitName, fatePoints: nextFate },
  });
  if (daysSpent > 0) {
    nextSave = advanceDays(nextSave, daysSpent, pack);
  }
  return appendNarrative(nextSave, 'event', `【顺从本性 · 命运点 +1】${story}`);
}

function applyTraitDisadvantageReward(
  save: WorldSave,
  pcId: string,
  resolved: {
    usedFate?: 'reroll' | 'shift_tier';
    rollMode?: 'normal' | 'advantage' | 'disadvantage';
    context: Record<string, unknown>;
  },
): WorldSave {
  const traitDisadv =
    typeof resolved.context.traitDisadvantage === 'string'
      ? resolved.context.traitDisadvantage
      : undefined;
  if (!traitDisadv || resolved.usedFate || resolved.rollMode !== 'disadvantage') {
    return save;
  }
  const curPc = save.characters[pcId];
  if (!curPc || curPc.status !== 'alive' || curPc.fatePoints >= BASELINE.maxFatePoints) {
    return save;
  }
  const nextFate = Math.min(BASELINE.maxFatePoints, curPc.fatePoints + 1);
  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pcId]: { ...curPc, fatePoints: nextFate },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'trait_roleplay',
    actorId: pcId,
    locationId: curPc.locationId,
    summary: `接受性格「${traitDisadv}」掣肘（劣势检定），获得 1 点命运点（当前 ${nextFate}/${BASELINE.maxFatePoints}）`,
    payload: { mode: 'passive', trait: traitDisadv, fatePoints: nextFate },
  });
  return appendNarrative(
    nextSave,
    'system',
    `【顺从本性 · 命运点 +1】你未逆性而行，坦然承受「${traitDisadv}」带来的劣势，得 1 点命运点（当前 ${nextFate}/${BASELINE.maxFatePoints}）。`,
  );
}

function resolveTroublePermanently(
  save: WorldSave,
  pcId: string,
  factSummary: string,
  narrativeText: string,
  moneyDelta = 0,
  repDelta = 0,
): WorldSave {
  const pc = save.characters[pcId];
  const fAlloc = allocateId(save, 'fact');
  let nextSave = fAlloc.save;
  const nextMoney = Math.max(0, pc.money + moneyDelta);
  const nextRep = Math.max(BASELINE.reputationMin, Math.min(BASELINE.reputationMax, pc.reputation + repDelta));

  nextSave = {
    ...nextSave,
    activeTroubleCrisis: undefined,
    ...(pc.hp > 0
      ? {
          passingYearsPrompt: {
            reason: '心头隐患既已了断，正宜借一段流年休养生息，看看世事新局。',
            suggestedYears: 2,
          },
        }
      : {}),
    characters: {
      ...nextSave.characters,
      [pcId]: {
        ...pc,
        money: nextMoney,
        reputation: nextRep,
        trouble: undefined,
      },
    },
    facts: [
      ...nextSave.facts,
      {
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: pc.locationId,
        involvedNpcIds: [pcId],
        tags: ['trouble', 'resolved'],
        summary: factSummary,
        weight: 2,
      },
    ],
  };
  nextSave = appendEventLog(nextSave, {
    type: 'trouble_resolved',
    actorId: pcId,
    locationId: pc.locationId,
    summary: factSummary,
  });
  nextSave = clearClockByKind(nextSave, 'trouble', '隐患已了断');
  return appendNarrative(nextSave, 'event', `【隐患了断】${narrativeText}`);
}

export function performTroubleAction(save: WorldSave, optionId: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll || !save.activeTroubleCrisis) {
    throw new Error('当前没有待处理的隐患危机。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc || !pc.trouble) {
    return { ...save, activeTroubleCrisis: undefined };
  }
  const crisis = save.activeTroubleCrisis;
  const stAdj = getStorytellerDcAdjustment(save);
  const dcNotes = stAdj.reason ? [stAdj.reason] : undefined;

  if (crisis.kind === 'debt') {
    const amount = crisis.amount ?? pc.trouble.amount ?? 180;
    if (optionId === 'trouble_debt_pay') {
      if (pc.money < amount) throw new Error(`清偿旧债需 ${amount} 钱，手头银两不足。`);
      return resolveTroublePermanently(
        save,
        pc.id,
        `${pc.name}如数清偿了 ${amount} 钱旧债，彻底了结债主纠缠。`,
        `你点清 ${amount} 钱连本带利拍在桌上，当众撕毁借据，从此一身轻（名声 +5）。`,
        -amount,
        5,
      );
    }
    if (optionId === 'trouble_debt_negotiate') {
      const circ = evaluateRollCircumstances(save, pc, {
        attribute: 'charm',
        skill: 'trade',
        locationId: pc.locationId,
      });
      return startSkillCheck(save, {
        purpose: 'adult_action',
        label: '与债主讲价周旋',
        actorId: pc.id,
        attribute: 'charm',
        skill: 'trade',
        difficulty: 'normal',
        customDc: DIFFICULTY_DC.normal + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: 'debt',
          mode: 'negotiate',
          amount,
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：抓住账目漏洞反制，债主灰溜溜勾销全部旧债！',
          success: '成功：说动对方免去四成利息，暂缓催逼。',
          failure: '失败：谈判破裂，破财消灾且挨了推搡。',
          crit_failure: '大失败：讨债打手翻脸动手，陷入交锋！',
        },
      });
    }
    if (optionId === 'trouble_debt_breakout') {
      const circ = evaluateRollCircumstances(save, pc, {
        attribute: 'agility',
        skill: 'stealth',
        locationId: pc.locationId,
      });
      return startSkillCheck(save, {
        purpose: 'adult_action',
        label: '趁夜避债脱身',
        actorId: pc.id,
        attribute: 'agility',
        skill: 'stealth',
        difficulty: 'hard',
        customDc: DIFFICULTY_DC.hard + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: 'debt',
          mode: 'breakout',
          amount,
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：巧妙甩掉眼线并顺手销毁借契，旧债就此作罢！',
          success: '成功：暂且甩开催债人，喘息一时（旧债仍在）。',
          failure: '失败：被堵在巷口挨了一顿拳脚，名声受损。',
          crit_failure: '大失败：落入打手围堵，被迫迎战！',
        },
      });
    }
  }

  if (crisis.kind === 'rival' || crisis.kind === 'feud') {
    if (optionId === 'trouble_rival_parley') {
      const cost = 60;
      if (pc.money < cost) throw new Error(`备礼讲和需 ${cost} 钱，手头银两不足。`);
      const paidSave: WorldSave = {
        ...save,
        characters: { ...save.characters, [pc.id]: { ...pc, money: pc.money - cost } },
      };
      const circ = evaluateRollCircumstances(paidSave, paidSave.characters[pc.id], {
        attribute: 'charm',
        skill: 'persuasion',
        locationId: pc.locationId,
      });
      return startSkillCheck(paidSave, {
        purpose: 'adult_action',
        label: '设席备礼与对头讲和',
        actorId: pc.id,
        attribute: 'charm',
        skill: 'persuasion',
        difficulty: 'easy',
        customDc: DIFFICULTY_DC.easy + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: crisis.kind,
          mode: 'parley',
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：化干戈为玉帛，宿怨彻底一笔勾销并博得美名！',
          success: '成功：对头收礼退让，答应不再寻衅，隐患解除。',
          failure: '失败：对方收了礼却仍不松口，暂避锋芒。',
          crit_failure: '大失败：鸿门宴上翻脸伏击，当场交锋！',
        },
      });
    }
    if (optionId === 'trouble_rival_scheme') {
      const circ = evaluateRollCircumstances(save, pc, {
        attribute: 'mind',
        skill: 'perception',
        locationId: pc.locationId,
      });
      return startSkillCheck(save, {
        purpose: 'adult_action',
        label: '暗查对头软肋反制',
        actorId: pc.id,
        attribute: 'mind',
        skill: 'perception',
        difficulty: 'normal',
        customDc: DIFFICULTY_DC.normal + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: crisis.kind,
          mode: 'scheme',
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：拿捏住对头命门，迫其远遁并顺手获利！',
          success: '成功：摸清暗箭来路反将一军，对头被迫收手，隐患解除。',
          failure: '失败：打草惊蛇反遭暗算，受伤退走。',
          crit_failure: '大失败：行迹败露遭死士截杀，陷入死斗！',
        },
      });
    }
    if (optionId === 'trouble_rival_confront') {
      const circ = evaluateRollCircumstances(save, pc, {
        attribute: 'physique',
        skill: 'combat',
        locationId: pc.locationId,
      });
      return startSkillCheck(save, {
        purpose: 'adult_action',
        label: '正面硬撼了断宿怨',
        actorId: pc.id,
        attribute: 'physique',
        skill: 'combat',
        difficulty: 'hard',
        customDc: DIFFICULTY_DC.hard + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: crisis.kind,
          mode: 'confront',
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：一战震慑群宵，彻底铲除暗敌且声名大振！',
          success: '成功：压服对头爪牙，宿怨就此了结。',
          failure: '失败：负伤脱身，暗敌仍伺机而动。',
          crit_failure: '大失败：身陷重围，被迫殊死交锋！',
        },
      });
    }
  }

  if (crisis.kind === 'secret') {
    if (optionId === 'trouble_secret_hush') {
      const cost = 90;
      if (pc.money < cost) throw new Error(`打点封口需 ${cost} 钱，手头银两不足。`);
      return resolveTroublePermanently(
        save,
        pc.id,
        `${pc.name}花费 ${cost} 钱暗中打点消迹，平息了旧秘风波。`,
        `你悄悄散出 ${cost} 钱买断证物与口风，这桩隐秘终于被彻底压回暗处。`,
        -cost,
        0,
      );
    }
    if (optionId === 'trouble_secret_deflect') {
      const circ = evaluateRollCircumstances(save, pc, {
        attribute: 'charm',
        skill: 'persuasion',
        locationId: pc.locationId,
      });
      return startSkillCheck(save, {
        purpose: 'adult_action',
        label: '舌辩遮掩转移风声',
        actorId: pc.id,
        attribute: 'charm',
        skill: 'persuasion',
        difficulty: 'normal',
        customDc: DIFFICULTY_DC.normal + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: 'secret',
          mode: 'deflect',
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：巧言化解流言，众人反倒信你清白，隐患尽消！',
          success: '成功：成功转移视线，风波平息且旧秘不再成患。',
          failure: '失败：流言半真半假传开，名声受损，隐患未绝。',
          crit_failure: '大失败：当众露馅，名声大跌且遭苦主追打！',
        },
      });
    }
    if (optionId === 'trouble_secret_intimidate') {
      const circ = evaluateRollCircumstances(save, pc, {
        attribute: 'charm',
        skill: 'intimidate',
        locationId: pc.locationId,
      });
      return startSkillCheck(save, {
        purpose: 'adult_action',
        label: '威慑知情者强行封口',
        actorId: pc.id,
        attribute: 'charm',
        skill: 'intimidate',
        difficulty: 'hard',
        customDc: DIFFICULTY_DC.hard + stAdj.delta,
        dcModifierNotes: dcNotes,
        rollMode: circ.mode,
        advantageReasons: circ.advantageReasons,
        disadvantageReasons: circ.disadvantageReasons,
        context: {
          action: 'trouble_crisis',
          kind: 'secret',
          mode: 'intimidate',
          traitDisadvantage: circ.traitDisadvantage,
        },
        preview: {
          crit_success: '大成功：知情者魂飞魄散连夜搬离，隐秘永绝后患！',
          success: '成功：震慑住知情者令其闭口，隐患解除（名声微损）。',
          failure: '失败：对方反咬一口，名声受损且仍暗中窥伺。',
          crit_failure: '大失败：狗急跳墙告发官署与仇家，身陷险境！',
        },
      });
    }
  }

  throw new Error(`未知的隐患应对选项：${optionId}`);
}

export function commitAdultActionRoll(
  save: WorldSave,
  rollId: string,
  decision: RollDecision,
  pack?: EraPack,
): { save: WorldSave; needsNearDeathCheck: boolean; cause: string } {
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const pc = afterResolve.characters[afterResolve.activeCharacterId];

  if (resolved.context.action === 'free_action' && resolved.context.translated) {
    const translated = resolved.context.translated as unknown as TranslatedFreeAction;
    const tier = resolved.tier;
    const isSuccess = tier === 'success' || tier === 'crit_success';

    let nextSave = afterResolve;
    let nextMoney = pc.money;
    let nextHp = pc.hp;
    let nextRep = pc.reputation;
    const addedFacts: WorldFact[] = [];
    const updatedChars = { ...nextSave.characters };

    // Apply clamped whitelist side effects (max 2, deduplicated by kind / targetNpcId)
    const seenSideEffectKeys = new Set<string>();
    for (const se of (translated.sideEffects ?? []).slice(0, 2)) {
      const dedupKey = se.kind === 'affinityDelta' ? `affinityDelta:${se.targetNpcId}` : se.kind;
      if (seenSideEffectKeys.has(dedupKey)) continue;
      seenSideEffectKeys.add(dedupKey);
      if (se.kind === 'moneyDelta') {
        const clamped = Math.max(-80, Math.min(80, se.amount));
        if (isSuccess || clamped < 0) {
          nextMoney = Math.max(0, nextMoney + clamped);
        }
      } else if (se.kind === 'hpDelta') {
        const clamped = Math.max(-5, Math.min(3, se.amount));
        if ((isSuccess && clamped > 0) || (!isSuccess && clamped < 0)) {
          nextHp = Math.min(pc.maxHp, nextHp + clamped);
        }
      } else if (se.kind === 'reputationDelta') {
        const clamped = Math.max(-12, Math.min(12, se.amount));
        if (isSuccess || clamped < 0) {
          nextRep = Math.max(BASELINE.reputationMin, Math.min(BASELINE.reputationMax, nextRep + clamped));
        }
      } else if (se.kind === 'addFact' && se.summary.trim()) {
        const fAlloc = allocateId(nextSave, 'fact');
        nextSave = fAlloc.save;
        addedFacts.push({
          id: fAlloc.id,
          year: nextSave.year,
          season: nextSave.season,
          locationId: pc.locationId,
          involvedNpcIds: [pc.id],
          tags: ['free_action'],
          summary: se.summary.trim().slice(0, 60),
          weight: 2,
        });
      } else if (se.kind === 'affinityDelta') {
        const target = updatedChars[se.targetNpcId];
        if (target && target.status === 'alive' && target.locationId === pc.locationId) {
          const clamped = Math.max(-20, Math.min(20, se.amount));
          const delta = isSuccess ? clamped : -Math.min(10, Math.abs(clamped));
          const upsert = (ch: Character, tid: string, d: number): Character => {
            const exists = ch.relationships.some((r) => r.targetId === tid);
            return exists
              ? {
                  ...ch,
                  relationships: ch.relationships.map((r) =>
                    r.targetId === tid
                      ? { ...r, affinity: Math.max(-100, Math.min(100, r.affinity + d)) }
                      : r,
                  ),
                }
              : { ...ch, relationships: [...ch.relationships, { targetId: tid, type: 'acquaintance', affinity: d }] };
          };
          updatedChars[pc.id] = upsert(updatedChars[pc.id], target.id, delta);
          updatedChars[target.id] = upsert(target, pc.id, delta);
        }
      }
    }

    // Ensure crit_failure has real stakes even if sideEffects omitted hpDelta/moneyDelta
    if (tier === 'crit_failure' && nextHp >= pc.hp && nextMoney >= pc.money) {
      nextHp = pc.hp - 2;
    }

    updatedChars[pc.id] = {
      ...updatedChars[pc.id],
      hp: nextHp,
      money: nextMoney,
      reputation: nextRep,
    };

    nextSave = {
      ...nextSave,
      characters: updatedChars,
      facts: [...nextSave.facts, ...addedFacts],
    };

    if (tier === 'crit_success' && translated.skill) {
      nextSave = recordSkillExperience(nextSave, pc.id, translated.skill, 1);
    }

    const outText = translated.outcomeText[tier] || `你尝试「${translated.label}」，局势随之而变。`;
    nextSave = appendNarrative(nextSave, 'narration', outText);

    // Advance active quest via dynamically validated legal nextStageId (only if at required location)
    if (translated.questId && translated.questExitMapping && pack) {
      const quest = nextSave.activeQuests.find((q) => q.id === translated.questId && q.status === 'active');
      const currentPc = nextSave.characters[pc.id];
      const requiredLocId = quest ? getRequiredLocationForQuestStage(quest, pack) : null;
      const atRequiredLoc = !requiredLocId || currentPc?.locationId === requiredLocId;
      if (quest && atRequiredLoc) {
        const legalExits = new Set(getLegalQuestExits(quest, pack));
        const mappedNext = translated.questExitMapping[tier];
        if (legalExits.has(mappedNext)) {
          if (mappedNext === 'COMPLETE') {
            const latestPc = nextSave.characters[pc.id];
            nextSave = {
              ...nextSave,
              activeQuests: nextSave.activeQuests.map((q) =>
                q.id === quest.id ? { ...q, status: 'completed' as const } : q,
              ),
              completedQuestIds: [...nextSave.completedQuestIds, quest.id],
              ...(latestPc.hp > 0
                ? {
                    passingYearsPrompt: {
                      reason: `委托【${quest.title}】已借奇谋了结，不妨顺势度过一段流年，看看世事变迁。`,
                      suggestedYears: 2,
                    },
                  }
                : {}),
              characters: {
                ...nextSave.characters,
                [pc.id]: {
                  ...latestPc,
                  money: latestPc.money + quest.rewardMoney,
                  reputation: Math.min(BASELINE.reputationMax, latestPc.reputation + quest.rewardReputation),
                },
              },
            };
            nextSave = recordSkillExperience(nextSave, pc.id, quest.rewardSkill, 1);
            nextSave = appendEventLog(nextSave, {
              type: 'quest_completed',
              actorId: pc.id,
              locationId: latestPc.locationId,
              summary: `借奇谋完成委托【${quest.title}】，得酬银 ${quest.rewardMoney} 钱`,
              payload: { questId: quest.id, archetypeId: quest.archetypeId },
            });
            nextSave = appendNarrative(
              nextSave,
              'event',
              `【委托完成】你借奇谋了结「${quest.title}」，获得 ${quest.rewardMoney} 钱与 ${quest.rewardReputation} 点名声。`,
            );
            nextSave = finalizeLegacyLegendQuest(nextSave, quest, pc.id);
            nextSave = recordQuestTrust(nextSave, quest, 'completed');
            nextSave = applyQuestOutcomeLocationStatus(nextSave, quest, 'completed', false);
            nextSave = checkWishCompletion(nextSave, pack);
          } else if (mappedNext === 'FAIL') {
            nextSave = {
              ...nextSave,
              activeQuests: nextSave.activeQuests.map((q) =>
                q.id === quest.id ? { ...q, status: 'failed' as const } : q,
              ),
            };
            nextSave = appendEventLog(nextSave, {
              type: 'quest_failed',
              actorId: pc.id,
              summary: `自由行动失手，委托【${quest.title}】以失败告终`,
            });
            nextSave = recordQuestTrust(nextSave, quest, 'failed');
            nextSave = applyQuestOutcomeLocationStatus(nextSave, quest, 'failed', false);
          } else if (mappedNext !== quest.currentStageId) {
            const arch = pack.questArchetypes.find((a) => a.id === quest.archetypeId);
            const nextIdx = arch?.stages.findIndex((s) => s.id === mappedNext) ?? quest.stageIndex + 1;
            nextSave = {
              ...nextSave,
              activeQuests: nextSave.activeQuests.map((q) =>
                q.id === quest.id ? { ...q, currentStageId: mappedNext, stageIndex: Math.max(0, nextIdx) } : q,
              ),
            };
          }
        }
      }
    }

    nextSave = recordStorytellerOutcome(nextSave, tier, false);
    nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
    const finalPc = nextSave.characters[pc.id];
    return {
      save: nextSave,
      needsNearDeathCheck: finalPc.hp <= 0,
      cause: `${translated.label}途中重伤`,
    };
  }

  const npcId = String(resolved.context.npcId ?? '');
  const npc = afterResolve.characters[npcId];

  if (resolved.context.action === 'intimidate_npc' && npc) {
    let nextMoney = pc.money;
    let nextNpcMoney = npc.money;
    let nextRep = pc.reputation;
    let affinityDelta = -12;
    let text = '';
    if (resolved.tier === 'crit_success') {
      const extorted = Math.min(40, Math.max(0, npc.money));
      nextMoney += extorted;
      nextNpcMoney -= extorted;
      nextRep -= 4;
      affinityDelta = -15;
      text =
        extorted > 0
          ? `${npc.name}脸色发白，颤声道出隐秘「${npc.secret}」，还塞给你 ${extorted} 钱求你闭口。`
          : `${npc.name}脸色发白，颤声道出隐秘「${npc.secret}」，翻遍衣袋却身无分文，只求你饶过。`;
    } else if (resolved.tier === 'success') {
      nextRep -= 6;
      affinityDelta = -15;
      text = `${npc.name}迫于压力吐露了隐秘「${npc.secret}」，望你的眼神满是忌惮。`;
    } else if (resolved.tier === 'failure') {
      nextRep -= 8;
      affinityDelta = -18;
      text = `${npc.name}冷笑一声转身离去，周遭路人对你指指点点（名声 -8）。`;
    } else {
      nextRep -= 12;
      affinityDelta = -25;
      text = `${npc.name}高声叫嚷引来乡邻围观，你只得灰头土脸退开（名声 -12）。`;
    }

    const applyRel = (ch: Character, targetId: string, delta: number): Character => {
      const exists = ch.relationships.some((r) => r.targetId === targetId);
      return exists
        ? {
            ...ch,
            relationships: ch.relationships.map((r) =>
              r.targetId === targetId
                ? { ...r, affinity: Math.max(-100, Math.min(100, r.affinity + delta)) }
                : r,
            ),
          }
        : {
            ...ch,
            relationships: [
              ...ch.relationships,
              { targetId, type: delta <= -20 ? 'rival' : 'acquaintance', affinity: delta },
            ],
          };
    };

    const nextPc = applyRel(
      {
        ...pc,
        money: nextMoney,
        reputation: Math.max(BASELINE.reputationMin, nextRep),
      },
      npc.id,
      affinityDelta,
    );
    const nextNpc = applyRel({ ...npc, money: nextNpcMoney }, pc.id, affinityDelta);

    const secretUncovered =
      (resolved.tier === 'crit_success' || resolved.tier === 'success') &&
      npc.secret.trim().length > 0 &&
      !(afterResolve.knownSecretNpcIds ?? []).includes(npc.id);
    const prevSecrets = afterResolve.knownSecretNpcIds ?? [];
    const nextSecrets =
      secretUncovered && !prevSecrets.includes(npc.id)
        ? [...prevSecrets, npc.id]
        : afterResolve.knownSecretNpcIds;

    let nextSave: WorldSave = {
      ...afterResolve,
      knownSecretNpcIds: nextSecrets,
      characters: {
        ...afterResolve.characters,
        [pc.id]: nextPc,
        [npc.id]: nextNpc,
      },
    };
    if (secretUncovered) {
      nextSave = recordClue(nextSave, {
        source: `威慑${npc.name}套话`,
        targetNpcId: npc.id,
        summary: `${npc.name}的隐秘把柄：${npc.secret}`,
      });
    }
    nextSave = appendEventLog(nextSave, {
      type: 'intimidate_npc',
      actorId: pc.id,
      locationId: pc.locationId,
      summary: `威慑${npc.name}（${resolved.tier}，好感 ${affinityDelta}${secretUncovered ? '，握住把柄' : ''}）`,
      payload: { npcId: npc.id, tier: resolved.tier, affinityDelta, secretUncovered },
    });
    nextSave = recordStorytellerOutcome(nextSave, resolved.tier, false);
    nextSave = appendNarrative(nextSave, 'dialogue', text);
    nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
    return {
      save: nextSave,
      needsNearDeathCheck: nextSave.characters[pc.id].hp <= 0,
      cause: `威慑${npc.name}反遭重创`,
    };
  }

  if (resolved.context.action === 'persuade_npc' && npc) {
    let nextMoney = pc.money;
    let nextNpcMoney = npc.money;
    let nextRep = pc.reputation;
    let affinityDelta = 0;
    let revealedLocId: string | undefined;
    let text = '';

    const hiddenLoc = afterResolve.map.locations.find((l) => !l.discovered);

    if (resolved.tier === 'crit_success') {
      affinityDelta = 12;
      const giftMoney = Math.min(25, Math.max(0, Math.floor(npc.money * 0.25)));
      nextMoney += giftMoney;
      nextNpcMoney -= giftMoney;
      if (hiddenLoc) revealedLocId = hiddenLoc.id;
      text = `${npc.name}被你一番诚恳言辞彻底打动，不仅对你推心置腹（好感 +12），${giftMoney > 0 ? `还解囊相助 ${giftMoney} 钱` : '并倾囊相授见闻'}${hiddenLoc ? `，顺带指点了【${hiddenLoc.name}】的门路` : `，甚至透露了心底隐秘「${npc.secret}」`}。`;
    } else if (resolved.tier === 'success') {
      affinityDelta = 8;
      if (hiddenLoc) revealedLocId = hiddenLoc.id;
      text = `${npc.name}颔首应承，与你相谈甚欢（好感 +8）${hiddenLoc ? `，并告诉你【${hiddenLoc.name}】近来的风声（世界地图已揭示）` : `，向你分享了不少实用见闻`}。`;
    } else if (resolved.tier === 'failure') {
      affinityDelta = -4;
      text = `${npc.name}神色淡然，婉言谢绝了你的请求（好感 -4）。`;
    } else {
      affinityDelta = -12;
      nextRep -= 3;
      text = `${npc.name}觉得你言辞功利、别有所图，冷脸拂袖而去（好感 -12，名声 -3）。`;
    }

    const applyRel = (ch: Character, targetId: string, delta: number): Character => {
      const exists = ch.relationships.some((r) => r.targetId === targetId);
      return exists
        ? {
            ...ch,
            relationships: ch.relationships.map((r) =>
              r.targetId === targetId
                ? { ...r, affinity: Math.max(-100, Math.min(100, r.affinity + delta)) }
                : r,
            ),
          }
        : {
            ...ch,
            relationships: [...ch.relationships, { targetId, type: 'acquaintance', affinity: delta }],
          };
    };

    const secretShared =
      resolved.tier === 'crit_success' &&
      !hiddenLoc &&
      npc.secret.trim().length > 0 &&
      !(afterResolve.knownSecretNpcIds ?? []).includes(npc.id);
    const prevKnown = afterResolve.knownSecretNpcIds ?? [];
    const nextKnown =
      secretShared && !prevKnown.includes(npc.id)
        ? [...prevKnown, npc.id]
        : afterResolve.knownSecretNpcIds;

    let nextSave: WorldSave = {
      ...afterResolve,
      knownSecretNpcIds: nextKnown,
      map: revealedLocId
        ? {
            ...afterResolve.map,
            locations: afterResolve.map.locations.map((l) =>
              l.id === revealedLocId ? { ...l, discovered: true } : l,
            ),
          }
        : afterResolve.map,
      characters: {
        ...afterResolve.characters,
        [pc.id]: applyRel(
          { ...pc, money: nextMoney, reputation: Math.max(BASELINE.reputationMin, nextRep) },
          npc.id,
          affinityDelta,
        ),
        [npc.id]: applyRel({ ...npc, money: nextNpcMoney }, pc.id, affinityDelta),
      },
    };
    if (resolved.tier === 'crit_success') {
      nextSave = recordSkillExperience(nextSave, pc.id, 'persuasion', 1);
    }
    if (secretShared) {
      nextSave = recordClue(nextSave, {
        source: `劝说${npc.name}推心置腹`,
        targetNpcId: npc.id,
        summary: `${npc.name}透露的隐秘：${npc.secret}`,
      });
    }
    nextSave = appendEventLog(nextSave, {
      type: 'persuade_npc',
      actorId: pc.id,
      locationId: pc.locationId,
      summary: `劝说${npc.name}（${resolved.tier}，好感 ${affinityDelta >= 0 ? `+${affinityDelta}` : affinityDelta}）`,
      payload: { npcId: npc.id, tier: resolved.tier, affinityDelta },
    });
    nextSave = recordStorytellerOutcome(nextSave, resolved.tier, false);
    nextSave = appendNarrative(nextSave, 'dialogue', text);
    nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
    return {
      save: nextSave,
      needsNearDeathCheck: nextSave.characters[pc.id].hp <= 0,
      cause: `劝说${npc.name}反遭重创`,
    };
  }

  if (resolved.context.action === 'trouble_crisis') {
    const kind = String(resolved.context.kind ?? 'debt');
    const mode = String(resolved.context.mode ?? '');
    const tier = resolved.tier;
    let nextSave = afterResolve;
    let nextHp = pc.hp;
    let nextMoney = pc.money;
    let nextRep = pc.reputation;
    let spawnEnemy: { name: string; hp: number; atk: number; def: number } | undefined;

    if (kind === 'debt') {
      const origAmount = Number(resolved.context.amount ?? pc.trouble?.amount ?? 180);
      if (tier === 'crit_success') {
        nextSave = resolveTroublePermanently(
          nextSave,
          pc.id,
          `${pc.name}巧妙化解了 ${origAmount} 钱高利旧债，债主再不敢纠缠。`,
          mode === 'negotiate'
            ? `你当场拆穿高利贷账目猫腻，债主理亏只得当众勾销全部借据！`
            : `你趁夜潜入甩脱眼线并毁去借契，这笔高利旧债就此一笔勾销！`,
          0,
          mode === 'negotiate' ? 6 : -3,
        );
        nextSave = recordStorytellerOutcome(nextSave, tier, true);
        nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
        return { save: nextSave, needsNearDeathCheck: false, cause: '' };
      } else if (tier === 'success') {
        const reduced = mode === 'negotiate' ? Math.max(40, Math.round(origAmount * 0.6)) : origAmount;
        nextSave = {
          ...nextSave,
          activeTroubleCrisis: undefined,
          characters: {
            ...nextSave.characters,
            [pc.id]: {
              ...pc,
              trouble: pc.trouble
                ? {
                    ...pc.trouble,
                    amount: reduced,
                    summary:
                      mode === 'negotiate'
                        ? `旧债经周旋减至 ${reduced} 钱，债主暂缓催逼，但仍须设法清偿。`
                        : pc.trouble.summary,
                  }
                : undefined,
            },
          },
        };
        nextSave = appendEventLog(nextSave, {
          type: 'trouble_deferred',
          actorId: pc.id,
          locationId: pc.locationId,
          summary: mode === 'negotiate' ? `旧债周旋折减至 ${reduced} 钱，暂缓危机` : `趁夜避开催债人，暂获喘息`,
        });
        nextSave = appendNarrative(
          nextSave,
          'narration',
          mode === 'negotiate'
            ? `你唇枪舌剑说动债主减免四成利息，旧债折为 ${reduced} 钱，暂得喘息。`
            : `你借着夜色甩开了讨债眼线，眼下风头暂息，但旧债终究悬在头上。`,
        );
      } else if (tier === 'failure') {
        nextHp = pc.hp - 3;
        nextMoney = Math.max(0, pc.money - 30);
        nextRep = Math.max(BASELINE.reputationMin, pc.reputation - 5);
        nextSave = {
          ...nextSave,
          activeTroubleCrisis: undefined,
          characters: { ...nextSave.characters, [pc.id]: { ...pc, hp: nextHp, money: nextMoney, reputation: nextRep } },
        };
        nextSave = appendNarrative(nextSave, 'event', `周旋失利，讨债人强搜去 30 钱并推搡伤了你（HP -3，名声 -5），旧债仍未了结。`);
      } else {
        nextHp = pc.hp - 3;
        nextSave = {
          ...nextSave,
          activeTroubleCrisis: undefined,
          characters: { ...nextSave.characters, [pc.id]: { ...pc, hp: nextHp } },
        };
        spawnEnemy = { name: '讨债打手', hp: 11, atk: 3, def: 13 };
        nextSave = appendNarrative(
          nextSave,
          'event',
          nextHp <= 0
            ? `讨债打手翻脸动粗，一闷棍将你砸得昏厥倒地（HP -3）！`
            : `讨债打手翻脸动粗，先挨了一闷棍（HP -3），不得不当场迎战！`,
        );
      }
    } else if (kind === 'rival' || kind === 'feud') {
      if (tier === 'crit_success' || tier === 'success') {
        const repGain = tier === 'crit_success' ? 10 : 5;
        const lootMoney = tier === 'crit_success' && mode === 'scheme' ? 45 : 0;
        nextSave = resolveTroublePermanently(
          nextSave,
          pc.id,
          `${pc.name}彻底了断了暗敌宿怨，从此再无暗箭之忧。`,
          mode === 'parley'
            ? `杯酒释前嫌，对头答应从此井水不犯河水，宿怨一笔勾销（名声 +${repGain}）。`
            : mode === 'scheme'
              ? `你抓准对头软肋反将一军，对方被迫收手退避${lootMoney > 0 ? `并奉上 ${lootMoney} 钱息事宁人` : ''}（名声 +${repGain}）。`
              : `你正面压服对头爪牙，彻底斩断暗箭纠缠（名声 +${repGain}）。`,
          lootMoney,
          repGain,
        );
        nextSave = recordStorytellerOutcome(nextSave, tier, true);
        nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
        return { save: nextSave, needsNearDeathCheck: false, cause: '' };
      } else if (tier === 'failure') {
        nextHp = pc.hp - 3;
        nextSave = {
          ...nextSave,
          activeTroubleCrisis: undefined,
          characters: { ...nextSave.characters, [pc.id]: { ...pc, hp: nextHp } },
        };
        nextSave = appendNarrative(nextSave, 'event', `应对失手反遭暗算负伤（HP -3），对头虽暂退去，隐忧仍在。`);
      } else {
        nextHp = pc.hp - 3;
        nextSave = {
          ...nextSave,
          activeTroubleCrisis: undefined,
          characters: { ...nextSave.characters, [pc.id]: { ...pc, hp: nextHp } },
        };
        spawnEnemy = { name: '对头死士', hp: 13, atk: 4, def: 14 };
        nextSave = appendNarrative(
          nextSave,
          'event',
          nextHp <= 0
            ? `行迹败露落入对头埋伏，遭受重创昏死当场（HP -3）！`
            : `行迹败露落入对头埋伏，先受创伤（HP -3），杀手已扑至眼前！`,
        );
      }
    } else {
      // secret
      if (tier === 'crit_success' || tier === 'success') {
        const repDelta = mode === 'intimidate' ? -4 : tier === 'crit_success' ? 4 : 0;
        nextSave = resolveTroublePermanently(
          nextSave,
          pc.id,
          `${pc.name}妥善压下了旧年隐秘，风波彻底平息。`,
          mode === 'intimidate'
            ? `你一番寒声威慑令知情者再不敢多嘴，隐秘之患就此除去（名声 ${repDelta}）。`
            : `你从容遮掩转移了坊间视线，无人再疑心到你头上，旧秘之患彻底消除。`,
          0,
          repDelta,
        );
        nextSave = recordStorytellerOutcome(nextSave, tier, true);
        nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
        return { save: nextSave, needsNearDeathCheck: false, cause: '' };
      } else if (tier === 'failure') {
        nextRep = Math.max(BASELINE.reputationMin, pc.reputation - 8);
        nextSave = {
          ...nextSave,
          activeTroubleCrisis: undefined,
          characters: { ...nextSave.characters, [pc.id]: { ...pc, reputation: nextRep } },
        };
        nextSave = appendNarrative(nextSave, 'event', `遮掩不及，坊间已起几分疑声（名声 -8），风波暂压却未根除。`);
      } else {
        nextHp = pc.hp - 3;
        nextRep = Math.max(BASELINE.reputationMin, pc.reputation - 15);
        nextSave = resolveTroublePermanently(
          {
            ...nextSave,
            characters: { ...nextSave.characters, [pc.id]: { ...pc, hp: nextHp } },
          },
          pc.id,
          `${pc.name}的旧年隐秘彻底败露，名声扫地且遭苦主追打。`,
          `旧秘当众败露，你遭苦主追打负伤（HP -3，名声 -15），虽再无可藏，却落得满城非议。`,
          0,
          -15,
        );
        nextSave = recordStorytellerOutcome(nextSave, tier, true);
        nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
        return { save: nextSave, needsNearDeathCheck: nextHp <= 0, cause: '旧秘败露遭围殴重伤' };
      }
    }

    nextSave = recordStorytellerOutcome(nextSave, tier, true);
    nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
    const latestPc = nextSave.characters[pc.id];
    const needsNearDeath = latestPc.hp <= 0;
    if (!needsNearDeath && (tier === 'success' || tier === 'failure')) {
      nextSave = resetClockByKind(nextSave, 'trouble');
      nextSave = tickClocksOnSetback(nextSave, {
        troubleAmount: tier === 'failure' ? 2 : 1,
        reason: tier === 'failure' ? '应对隐患失手' : '隐患暂缓未根除',
      }).save;
    }
    if (!needsNearDeath && spawnEnemy) {
      nextSave = {
        ...nextSave,
        phase: 'combat',
        combatState: {
          enemyName: spawnEnemy.name,
          enemyHp: spawnEnemy.hp,
          enemyMaxHp: spawnEnemy.hp,
          enemyAttack: spawnEnemy.atk,
          enemyDefense: spawnEnemy.def,
          round: 1,
          contextLabel: `隐患发作遭遇${spawnEnemy.name}`,
          log: [`${spawnEnemy.name}拦住你的去路！`],
        },
      };
    }
    return {
      save: nextSave,
      needsNearDeathCheck: needsNearDeath,
      cause: '隐患发作重伤不支',
    };
  }

  if (resolved.context.action === 'outlaw_job') {
    let nextMoney = pc.money;
    let nextHp = pc.hp;
    let nextRep = pc.reputation;
    let text = '';
    if (resolved.tier === 'crit_success') {
      nextMoney += 85;
      nextRep -= 4;
      text = '你手脚干净利落，顺利办妥这桩江湖黑活，暗桩当场结清 85 钱（名声 -4）。';
    } else if (resolved.tier === 'success') {
      nextMoney += 55;
      nextRep -= 3;
      text = '你避开巡夜耳目做成这单灰差，落袋 55 钱（名声 -3）。';
    } else if (resolved.tier === 'failure') {
      nextHp -= 2;
      nextRep -= 5;
      text = '半道撞见巡丁盘查，你狼狈脱身未分得银两，反蹭了一身皮外伤（HP -2，名声 -5）。';
    } else {
      nextHp -= 4;
      nextRep -= 8;
      text = '黑活走漏风声，你遭捕快与对头夹击，带伤冲出重围（HP -4，名声 -8）！';
    }
    let nextSave: WorldSave = {
      ...afterResolve,
      characters: {
        ...afterResolve.characters,
        [pc.id]: {
          ...pc,
          money: nextMoney,
          hp: nextHp,
          reputation: Math.max(BASELINE.reputationMin, nextRep),
        },
      },
    };
    if (resolved.tier === 'crit_success') {
      nextSave = recordSkillExperience(nextSave, pc.id, 'stealth', 1);
    }
    if (pack) {
      nextSave = advanceDays(nextSave, 3, pack);
    }
    nextSave = appendEventLog(nextSave, {
      type: 'outlaw_job',
      actorId: pc.id,
      locationId: pc.locationId,
      summary: `江湖黑活（${resolved.tier}，当前银钱 ${nextMoney}）`,
    });
    nextSave = appendNarrative(nextSave, 'narration', text);
    nextSave = recordStorytellerOutcome(nextSave, resolved.tier, false);
    nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
    if (
      nextSave.characters[pc.id].hp > 0 &&
      (resolved.tier === 'failure' || resolved.tier === 'crit_failure')
    ) {
      nextSave = tickClocksOnSetback(nextSave, {
        wantedAmount: resolved.tier === 'crit_failure' ? 2 : 1,
        reason: '江湖黑活走漏风声',
      }).save;
    } else if (nextSave.characters[pc.id].hp > 0) {
      nextSave = syncSystemClocks(nextSave);
    }
    return {
      save: nextSave,
      needsNearDeathCheck: nextSave.characters[pc.id].hp <= 0,
      cause: '做江湖黑活败露遭重创',
    };
  }

  if (resolved.context.action === 'wanted_checkpoint') {
    const locName = String(resolved.context.locName ?? '城门');
    let nextMoney = pc.money;
    let nextHp = pc.hp;
    let nextRep = pc.reputation;
    let text = '';
    if (resolved.tier === 'crit_success') {
      text = `你借人群掩护绕过${locName}盘查，连官差影子都没沾着（潜行历练 +1）。`;
    } else if (resolved.tier === 'success') {
      text = `你沉住气敷衍过${locName}官差盘问，有惊无险混入城中。`;
    } else if (resolved.tier === 'failure') {
      if (nextMoney >= 35) {
        nextMoney -= 35;
        text = `${locName}衙役认出你身负恶名，你只得暗塞 35 钱买路钱才免于下狱。`;
      } else {
        nextHp -= 3;
        text = `${locName}衙役认出你恶名在身，你拿不出打点银两，挨了一顿水火棍才挣脱（HP -3）。`;
      }
    } else {
      nextHp -= 5;
      nextRep -= 5;
      text = `${locName}公差当场亮出通缉海捕文书围拿，你拼死夺路负伤逃脱（HP -5，名声 -5）！`;
    }
    let nextSave: WorldSave = {
      ...afterResolve,
      characters: {
        ...afterResolve.characters,
        [pc.id]: {
          ...pc,
          money: nextMoney,
          hp: nextHp,
          reputation: Math.max(BASELINE.reputationMin, nextRep),
        },
      },
    };
    if (resolved.tier === 'crit_success') {
      nextSave = recordSkillExperience(nextSave, pc.id, 'stealth', 1);
    }
    nextSave = appendEventLog(nextSave, {
      type: 'wanted_checkpoint',
      actorId: pc.id,
      locationId: pc.locationId,
      summary: `${locName}官差盘查（${resolved.tier}）`,
    });
    nextSave = appendNarrative(nextSave, 'event', `【恶名盘查】${text}`);
    nextSave = recordStorytellerOutcome(nextSave, resolved.tier, false);
    nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);
    if (
      nextSave.characters[pc.id].hp > 0 &&
      (resolved.tier === 'failure' || resolved.tier === 'crit_failure')
    ) {
      nextSave = tickClocksOnSetback(nextSave, {
        wantedAmount: resolved.tier === 'crit_failure' ? 2 : 1,
        reason: `${locName}官差盘查失利`,
      }).save;
    }
    return {
      save: nextSave,
      needsNearDeathCheck: nextSave.characters[pc.id].hp <= 0,
      cause: `${locName}拒捕重伤`,
    };
  }

  return { save: afterResolve, needsNearDeathCheck: false, cause: '' };
}

export function interactWithTrace(
  save: WorldSave,
  traceId: string,
  verb: 'inspect' | 'bury' | 'loot',
): WorldSave {
  if (save.phase !== 'adult' && save.phase !== 'aftermath') {
    throw new Error('当前阶段不能互动留痕。');
  }
  const trace = save.traces.find((t) => t.id === traceId);
  const pc = save.characters[save.activeCharacterId];
  if (!trace || trace.locationId !== pc.locationId) {
    throw new Error('此地未见该处留痕。');
  }

  if (verb === 'inspect') {
    let nextSave: WorldSave = {
      ...save,
      traces: save.traces.map((t) => (t.id === traceId ? { ...t, inspected: true } : t)),
    };
    const itemHint =
      trace.items.length > 0 && !trace.looted
        ? `近旁还散落着：${trace.items.map((i) => i.name).join('、')}。`
        : '周围已无遗留之物。';
    nextSave = appendNarrative(
      nextSave,
      'narration',
      `你驻足细看【${trace.ownerName}】留下的${trace.kind === 'grave' ? '坟冢' : trace.kind === 'corpse' ? '尸骨' : '旧物'}：${trace.description}${itemHint}`,
    );
    return appendEventLog(nextSave, { type: 'trace_inspect', actorId: pc.id, summary: `查看${trace.ownerName}的留痕` });
  }

  if (verb === 'bury') {
    if (trace.kind !== 'corpse') {
      return appendNarrative(save, 'system', '此处早已收敛立坟，无需再次安葬。');
    }
    const fAlloc = allocateId(save, 'fact');
    let nextSave = fAlloc.save;
    const fact: WorldFact = {
      id: fAlloc.id,
      year: nextSave.year,
      season: nextSave.season,
      locationId: pc.locationId,
      involvedNpcIds: [pc.id, trace.ownerCharacterId],
      tags: ['grave', 'legacy'],
      summary: `${pc.name}收敛了${trace.ownerName}的尸骨并立下坟冢。`,
      weight: 2,
    };
    nextSave = {
      ...nextSave,
      traces: nextSave.traces.map((t) =>
        t.id === traceId
          ? {
              ...t,
              kind: 'grave',
              buriedByNpcId: pc.id,
              inspected: true,
              description: `${trace.createdYear}年殁于此地的${trace.ownerName}之墓，由${pc.name}收敛安葬。`,
            }
          : t,
      ),
      characters: {
        ...nextSave.characters,
        [pc.id]: {
          ...pc,
          reputation: Math.min(BASELINE.reputationMax, pc.reputation + 8),
        },
      },
      facts: [...nextSave.facts, fact],
    };
    nextSave = appendNarrative(
      nextSave,
      'event',
      `你掘土收敛了${trace.ownerName}的遗骸并立起木碑，行此义举，名声 +8。`,
    );
    return appendEventLog(nextSave, { type: 'trace_bury', actorId: pc.id, summary: `安葬${trace.ownerName}并立坟` });
  }

  // verb === 'loot'
  if (trace.looted || trace.items.length === 0) {
    return appendNarrative(save, 'system', '此处已无可取之物。');
  }
  const isKin = pc.relationships.some(
    (r) =>
      r.targetId === trace.ownerCharacterId &&
      ['parent', 'child', 'sibling', 'spouse'].includes(r.type),
  );
  const repDelta = isKin ? 0 : -6;
  const takenNames = trace.items.map((i) => i.name).join('、');

  const fAlloc = allocateId(save, 'fact');
  let nextSave = fAlloc.save;
  nextSave = {
    ...nextSave,
    traces: nextSave.traces.map((t) =>
      t.id === traceId ? { ...t, looted: true, items: [], inspected: true } : t,
    ),
    characters: {
      ...nextSave.characters,
      [pc.id]: {
        ...pc,
        inventory: [...pc.inventory, ...trace.items],
        reputation: Math.max(BASELINE.reputationMin, pc.reputation + repDelta),
      },
    },
    facts: [
      ...nextSave.facts,
      {
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: pc.locationId,
        involvedNpcIds: [pc.id, trace.ownerCharacterId],
        tags: ['relic', 'loot'],
        summary: `${pc.name}收走了${trace.ownerName}遗留的${takenNames}。`,
        weight: 2,
      },
    ],
  };
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `你收起了${trace.ownerName}留下的「${takenNames}」${repDelta < 0 ? `（旁人微有非议，名声 ${repDelta}）` : '（作为故人遗念妥善收好）'}。`,
  );
  return appendEventLog(nextSave, { type: 'trace_loot', actorId: pc.id, summary: `拾取${trace.ownerName}遗物：${takenNames}` });
}

export function startCombatAction(
  save: WorldSave,
  stance: 'attack' | 'defend' | 'flee' | 'parley',
): WorldSave {
  if (save.phase !== 'combat' || !save.combatState) {
    throw new Error('当前不在战斗场景中。');
  }
  const combat = save.combatState;
  const skillMap = {
    attack: { label: `挥击${combat.enemyName}`, attr: 'physique' as const, skill: 'combat' as const, dc: combat.enemyDefense },
    defend: { label: '架招防守反击', attr: 'physique' as const, skill: 'combat' as const, dc: combat.enemyDefense - 1 },
    flee: { label: '抽身撤离战团', attr: 'agility' as const, skill: 'survival' as const, dc: 14 },
    parley: { label: '喝止劝说停手', attr: 'charm' as const, skill: 'persuasion' as const, dc: 14 },
  };
  const spec = skillMap[stance];
  const pc = save.characters[save.activeCharacterId];
  const circ = pc
    ? evaluateRollCircumstances(save, pc, {
        attribute: spec.attr,
        skill: spec.skill,
        locationId: pc.locationId,
      })
    : { mode: 'normal' as const, advantageReasons: [], disadvantageReasons: [], traitDisadvantage: undefined };
  return startSkillCheck(save, {
    purpose: 'combat',
    label: spec.label,
    actorId: save.activeCharacterId,
    attribute: spec.attr,
    skill: spec.skill,
    difficulty: spec.dc >= 16 ? 'hard' : spec.dc >= 13 ? 'normal' : 'easy',
    customDc: spec.dc,
    rollMode: circ.mode,
    advantageReasons: circ.advantageReasons,
    disadvantageReasons: circ.disadvantageReasons,
    context: { stance, traitDisadvantage: circ.traitDisadvantage },
    preview: {
      crit_success: '大成功：重创对手或一举脱身。',
      success: '成功：占据上风或安全脱险。',
      failure: '失败：露出破绽，遭到对手反击。',
      crit_failure: '大失败：门户大开，承受沉重一击！',
    },
  });
}

export function commitCombatRoll(
  save: WorldSave,
  rollId: string,
  decision: RollDecision,
): { save: WorldSave; needsNearDeathCheck: boolean } {
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const combat = afterResolve.combatState!;
  const pc = afterResolve.characters[afterResolve.activeCharacterId];
  const stance = String(resolved.context.stance ?? 'attack') as 'attack' | 'defend' | 'flee' | 'parley';

  let enemyHp = combat.enemyHp;
  let playerHp = pc.hp;
  let ended = false;
  let logLine = '';

  if (stance === 'flee' || stance === 'parley') {
    if (resolved.tier === 'success' || resolved.tier === 'crit_success') {
      ended = true;
      logLine =
        stance === 'flee'
          ? `你借地形闪转腾挪，顺利摆脱了${combat.enemyName}的追击。`
          : `你言辞恳切又暗藏锋芒，${combat.enemyName}权衡利弊后终于收手退去。`;
    } else {
      const dmg = resolved.tier === 'crit_failure' ? combat.enemyAttack + 4 : combat.enemyAttack + 2;
      playerHp -= dmg;
      logLine = `${stance === 'flee' ? '脱身未果' : '劝说无效'}，被${combat.enemyName}趁机击中（HP -${dmg}）。`;
    }
  } else {
    const baseDmg = Math.max(3, 4 + pc.attributes.physique + pc.skills.combat);
    if (resolved.tier === 'crit_success') {
      const dealt = stance === 'attack' ? baseDmg + 4 : baseDmg + 1;
      enemyHp -= dealt;
      logLine = `你破绽抓得极准，重创${combat.enemyName}（敌方 HP -${dealt}）！`;
    } else if (resolved.tier === 'success') {
      const dealt = stance === 'attack' ? baseDmg : Math.max(2, baseDmg - 2);
      const taken = stance === 'defend' ? 0 : Math.max(1, combat.enemyAttack - 1);
      enemyHp -= dealt;
      playerHp -= taken;
      logLine = `你与${combat.enemyName}硬碰一招，伤敌 ${dealt}${taken > 0 ? `，自身微损 ${taken} HP` : '，并稳稳格开来势'}。`;
    } else if (resolved.tier === 'failure') {
      const taken = stance === 'defend' ? Math.max(1, combat.enemyAttack) : combat.enemyAttack + 3;
      playerHp -= taken;
      logLine = `招式落空，反被${combat.enemyName}所伤（HP -${taken}）。`;
    } else {
      const taken = combat.enemyAttack + 6;
      playerHp -= taken;
      logLine = `脚下一滑露出大破绽，遭${combat.enemyName}狠狠一击（HP -${taken}）！`;
    }
  }

  let nextSave: WorldSave = afterResolve;
  if (resolved.tier === 'crit_failure' && nextSave.companionNpcId) {
    const comp = nextSave.characters[nextSave.companionNpcId];
    if (comp && comp.status === 'alive' && comp.locationId === pc.locationId) {
      const dmgTaken = Math.max(0, pc.hp - playerHp);
      const shield = Math.min(2, dmgTaken);
      playerHp += shield;
      const compNextHp = Math.max(1, comp.hp - (shield > 0 ? shield + 1 : 2));
      const bumpNeg = (ch: Character, targetId: string): Character => ({
        ...ch,
        relationships: ch.relationships.map((r) =>
          r.targetId === targetId ? { ...r, affinity: Math.max(-100, r.affinity - 8) } : r,
        ),
      });
      const leftToHeal = compNextHp <= 2;
      nextSave = {
        ...nextSave,
        companionNpcId: leftToHeal ? undefined : nextSave.companionNpcId,
        characters: {
          ...nextSave.characters,
          [pc.id]: { ...bumpNeg(nextSave.characters[pc.id], comp.id), hp: playerHp },
          [comp.id]: { ...bumpNeg(comp, pc.id), hp: compNextHp },
        },
      };
      nextSave = appendEventLog(nextSave, {
        type: 'companion_shield',
        actorId: comp.id,
        locationId: pc.locationId,
        summary: `战斗大失败时伙伴【${comp.name}】替你挡灾负伤（好感 -8${leftToHeal ? '，伤重离队' : ''}）`,
      });
      nextSave = appendNarrative(
        nextSave,
        'event',
        `【伙伴挡灾】${comp.name}见你门户大开，抢步替你格下重击（替你减免 ${shield} 点伤害，自身负伤且好感 -8${leftToHeal ? '，已先行离队养伤' : ''}）。`,
      );
    } else {
      nextSave = {
        ...nextSave,
        characters: { ...nextSave.characters, [pc.id]: { ...pc, hp: playerHp } },
      };
    }
  } else {
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: { ...pc, hp: playerHp },
      },
    };
  }
  nextSave = appendNarrative(nextSave, 'narration', logLine);
  nextSave = applyTraitDisadvantageReward(nextSave, pc.id, resolved);

  if (playerHp <= 0) {
    nextSave = triggerNearDeathCheck(nextSave, `与${combat.enemyName}交锋重伤`);
    return { save: nextSave, needsNearDeathCheck: true };
  }

  if (ended || enemyHp <= 0) {
    const victory = enemyHp <= 0;
    nextSave = {
      ...nextSave,
      phase: 'adult',
      combatState: undefined,
    };
    if (victory) {
      nextSave = recordSkillExperience(nextSave, pc.id, 'combat', 1);
      nextSave = appendNarrative(nextSave, 'event', `【脱险胜出】${combat.enemyName}不支溃退，危机暂解。`);
    }
    nextSave = recordStorytellerOutcome(nextSave, resolved.tier, true);
    return { save: nextSave, needsNearDeathCheck: false };
  }

  nextSave = {
    ...nextSave,
    combatState: {
      ...combat,
      enemyHp,
      round: combat.round + 1,
      log: [...combat.log, logLine],
    },
  };
  return { save: nextSave, needsNearDeathCheck: false };
}

export function interactWithBuilding(
  save: WorldSave,
  buildingId: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法进入建筑。');
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  const b = loc?.buildings.find((x) => x.id === buildingId);
  if (!b) throw new Error('此处未见该建筑。');

  if (b.kind === 'inn') return performRest(save, pack);
  if (b.kind === 'clinic') return performHeal(save, pack);
  if (b.kind === 'market') return performOddJob(save, pack);

  if (b.kind === 'yamen' && isNotorious(pc)) {
    return startWantedCheckpoint(save, b.name);
  }

  if (b.kind === 'notice') {
    const baseOffers = generateQuestOffers(save, pack, undefined, 2);
    const pinned = save.pinnedQuestOffer;
    const pinnedGiver = pinned ? save.characters[pinned.giverNpcId] : undefined;
    const pinnedLegendResolved = Boolean(
      pinned?.isLegacyLegendQuest &&
        pinned.legendId &&
        save.legends.find((l) => l.id === pinned.legendId)?.tags.includes('legend_quest_resolved'),
    );
    const pinnedValid =
      pinned &&
      pinnedGiver &&
      pinnedGiver.status === 'alive' &&
      !pinnedGiver.retired &&
      !pinnedGiver.isPlayerControlled &&
      pinnedGiver.locationId === loc!.id &&
      !pinnedLegendResolved;
    const offers = pinnedValid
      ? [pinned, ...baseOffers.filter((o) => o.archetypeId !== pinned.archetypeId)].slice(0, 2)
      : baseOffers;
    const text =
      offers.length > 0
        ? `你在「${b.name}」前驻足细看，上面贴着 ${offers.length} 份委托：${offers.map((o) => `【${o.title}】（${o.rewardMoney}钱）`).join('、')}。`
        : `「${b.name}」上只剩几张褪色的旧榜文，暂未见新委托。`;
    return appendNarrative(save, 'narration', text);
  }

  const oracleRes = rollOraclePrompt(save, pack, 'building');
  let nextSave = appendEventLog(oracleRes.save, {
    type: 'oracle_rumor',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `在「${b.name}」听到神谕风闻【${oracleRes.entry.pairLabel}】`,
    payload: {
      actionWord: oracleRes.entry.actionWord,
      motifWord: oracleRes.entry.motifWord,
      eraStyle: oracleRes.entry.eraStyle,
    },
  });
  return appendNarrative(
    nextSave,
    'narration',
    `你步入「${b.name}」小坐打探，${oracleRes.entry.text}（神谕：${oracleRes.entry.pairLabel}）`,
  );
}

export function exploreCurrentLocation(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前无法四处探访。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') {
    throw new Error('找不到当前角色。');
  }
  const loc = save.map.locations.find((l) => l.id === pc.locationId) ?? save.map.locations[0];
  let nextSave = save;
  const [roll, r1] = nextInt(nextSave.rngState, 1, 100);
  nextSave = { ...nextSave, rngState: r1 };

  const localAdultNpcs = Object.values(nextSave.characters).filter(
    (c) =>
      c.status === 'alive' &&
      !c.isPlayerControlled &&
      c.locationId === loc.id &&
      nextSave.year - c.birthYear >= BASELINE.adulthoodAge,
  );

  // Branch 1 (1..42): Meet a local or wandering NPC and surface a side-quest hook
  if (roll <= 42) {
    let metNpc = localAdultNpcs[0];
    let spawnedNew = false;
    if (localAdultNpcs.length > 0 && (loc.kind !== 'wilderness' || roll <= 24)) {
      const [idx, r2] = nextInt(nextSave.rngState, 0, localAdultNpcs.length - 1);
      nextSave = { ...nextSave, rngState: r2 };
      metNpc = localAdultNpcs[idx];
    } else {
      const alloc = allocateId(nextSave, 'npc');
      nextSave = alloc.save;
      const created = createGeneratedNpc(
        alloc.id,
        pack,
        nextSave.year,
        loc.id,
        nextSave.rngState,
        {
          socialClass: loc.kind === 'wilderness' ? 'artisan' : 'merchant',
          depth: 'full',
        },
      );
      metNpc = created.npc;
      spawnedNew = true;
      nextSave = {
        ...nextSave,
        rngState: created.rng,
        characters: {
          ...nextSave.characters,
          [metNpc.id]: metNpc,
        },
      };
    }

    // Bump familiarity gently (+5)
    const bumpRel = (ch: Character, targetId: string): Character => {
      const exists = ch.relationships.some((rel) => rel.targetId === targetId);
      return exists
        ? {
            ...ch,
            relationships: ch.relationships.map((rel) =>
              rel.targetId === targetId
                ? { ...rel, affinity: Math.min(100, rel.affinity + 5) }
                : rel,
            ),
          }
        : {
            ...ch,
            relationships: [...ch.relationships, { targetId, type: 'acquaintance', affinity: 8 }],
          };
    };
    const latestPc = nextSave.characters[pc.id];
    const latestNpc = nextSave.characters[metNpc.id];
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: bumpRel(latestPc, metNpc.id),
        [metNpc.id]: bumpRel(latestNpc, pc.id),
      },
    };

    const offers = !metNpc.retired ? generateQuestOffers(nextSave, pack, metNpc.id, 1) : [];
    const offer = offers[0];
    if (offer) {
      nextSave = { ...nextSave, pinnedQuestOffer: offer };
    }
    nextSave = appendEventLog(nextSave, {
      type: 'local_explore',
      actorId: pc.id,
      locationId: loc.id,
      summary: `在${loc.name}四处走动，偶遇${metNpc.name}（${metNpc.occupation}）${offer ? `，听闻支线【${offer.title}】` : ''}`,
      payload: { npcId: metNpc.id, spawnedNew, hasOffer: Boolean(offer) },
    });
    nextSave = appendNarrative(
      nextSave,
      'dialogue',
      `【寻访偶遇】你在${loc.name}四处转悠，${spawnedNew ? '撞见一位外乡行客' : '偶遇'}${metNpc.name}（${metNpc.occupation}），闲谈数语颇为投缘（好感 +5）。${offer ? `对方压低声音提及一桩【${offer.title}】（酬银 ${offer.rewardMoney} 钱），可在下方直接接下此支线。` : `你记下了对方的模样与来路，日后可随时搭话。`}`,
    );
    return advanceDays(nextSave, 1, pack);
  }

  // Branch 2 (43..76): Discover an undiscovered place or oracle rumor + clue
  if (roll <= 76) {
    const hiddenLoc = nextSave.map.locations.find((l) => !l.discovered);
    const oracleRes = rollOraclePrompt(nextSave, pack, 'rumor');
    nextSave = oracleRes.save;
    if (hiddenLoc) {
      nextSave = {
        ...nextSave,
        map: {
          ...nextSave.map,
          locations: nextSave.map.locations.map((l) =>
            l.id === hiddenLoc.id ? { ...l, discovered: true } : l,
          ),
        },
      };
      nextSave = appendEventLog(nextSave, {
        type: 'local_explore',
        actorId: pc.id,
        locationId: loc.id,
        summary: `在${loc.name}探访风闻，探明【${hiddenLoc.name}】去路`,
        payload: { revealedLocationId: hiddenLoc.id },
      });
      nextSave = appendNarrative(
        nextSave,
        'event',
        `【探路见闻】你在${loc.name}茶棚巷尾打探一番，不仅听得「${oracleRes.entry.text}」，还摸清了通往【${hiddenLoc.name}】的门路（世界地图已标明）。`,
      );
      return advanceDays(nextSave, 1, pack);
    }

    const clueTarget = localAdultNpcs[0];
    nextSave = recordClue(nextSave, {
      source: `${loc.name}四处探访`,
      targetNpcId: clueTarget?.id,
      summary: `${loc.name}见闻（${oracleRes.entry.pairLabel}）：${oracleRes.entry.text.slice(0, 62)}`,
    });
    nextSave = appendEventLog(nextSave, {
      type: 'local_explore',
      actorId: pc.id,
      locationId: loc.id,
      summary: `在${loc.name}探访偶得线索【${oracleRes.entry.pairLabel}】`,
      payload: { pairLabel: oracleRes.entry.pairLabel },
    });
    nextSave = appendNarrative(
      nextSave,
      'narration',
      `【市井探访】你在${loc.name}转了一圈，留心记下一桩异闻：${oracleRes.entry.text}（已记入线索账本）。`,
    );
    return advanceDays(nextSave, 1, pack);
  }

  // Branch 3 (77..100): Small adventure windfall / skill insight
  const [silverFound, r3] = nextInt(nextSave.rngState, 12, 28);
  nextSave = { ...nextSave, rngState: r3 };
  const gainSkill = loc.kind === 'wilderness' ? 'survival' : 'perception';
  const latestPc = nextSave.characters[pc.id];
  nextSave = {
    ...nextSave,
    characters: {
      ...nextSave.characters,
      [pc.id]: {
        ...latestPc,
        money: latestPc.money + silverFound,
        reputation: Math.min(BASELINE.reputationMax, latestPc.reputation + 2),
      },
    },
  };
  nextSave = recordSkillExperience(nextSave, pc.id, gainSkill, 1);
  nextSave = appendEventLog(nextSave, {
    type: 'local_explore',
    actorId: pc.id,
    locationId: loc.id,
    summary: `在${loc.name}寻访奇遇，顺手相助路人得谢礼 ${silverFound} 钱并增长「${SKILL_LABELS[gainSkill]}」历练`,
    payload: { silverFound, skill: gainSkill },
  });
  nextSave = appendNarrative(
    nextSave,
    'event',
    `【途中小遇】你在${loc.name}四处查勘地形时顺手替人解围，对方感激赠予 ${silverFound} 钱（名声 +2，「${SKILL_LABELS[gainSkill]}」历练 +1）。`,
  );
  return advanceDays(nextSave, 1, pack);
}

export function buildCurrentScene(
  save: WorldSave,
  pack: EraPack,
  narrator: NarratorPort = defaultNarrator,
): SceneView {
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc?.locationId) ?? save.map.locations[0];
  const presentNpcs = Object.values(save.characters).filter(
    (c) => c.status === 'alive' && !c.isPlayerControlled && c.locationId === loc.id,
  );
  const localTraces = save.traces.filter((t) => t.locationId === loc.id);
  const allActiveQuests = save.activeQuests.filter((q) => q.status === 'active');
  const locNameById = new Map(save.map.locations.map((l) => [l.id, l.name]));
  const activeQuest = getFocusedQuest(save, pack);

  let availableQuestOffers: SceneView['availableQuestOffers'] = [];
  if (save.phase === 'adult') {
    const baseOffers = generateQuestOffers(save, pack, undefined, 2);
    const pinned = save.pinnedQuestOffer;
    const pinnedGiver = pinned ? save.characters[pinned.giverNpcId] : undefined;
    const pinnedLegendResolved = Boolean(
      pinned?.isLegacyLegendQuest &&
        pinned.legendId &&
        save.legends.find((l) => l.id === pinned.legendId)?.tags.includes('legend_quest_resolved'),
    );
    const pinnedValid =
      pinned &&
      pinnedGiver &&
      pinnedGiver.status === 'alive' &&
      !pinnedGiver.retired &&
      !pinnedGiver.isPlayerControlled &&
      pinnedGiver.locationId === loc!.id &&
      !pinnedLegendResolved &&
      !save.activeQuests.some(
        (q) =>
          q.status === 'active' &&
          ((pinned.legendId && q.legendId === pinned.legendId) ||
            (q.archetypeId === pinned.archetypeId && q.giverNpcId === pinned.giverNpcId)),
      );
    if (pinnedValid) {
      availableQuestOffers = [
        pinned,
        ...baseOffers.filter((o) => o.archetypeId !== pinned.archetypeId),
      ].slice(0, 2);
    } else {
      availableQuestOffers = baseOffers;
    }
  }

  const actions: SceneAction[] = [];
  let activeQuestHeading: string | undefined;
  let activeQuestDescription: string | undefined;

  const attachCircumstance = (
    action: SceneAction,
    attribute: NonNullable<SceneAction['attribute']>,
    skill?: SceneAction['skill'],
    targetNpcId?: string,
  ): SceneAction => {
    if (!pc) return action;
    const circ = evaluateRollCircumstances(save, pc, {
      attribute,
      skill,
      targetNpcId,
      locationId: loc.id,
    });
    const reasons = [
      ...circ.advantageReasons.map((r) => `优势：${r}`),
      ...circ.disadvantageReasons.map((r) => `劣势：${r}`),
    ];
    return {
      ...action,
      rollMode: circ.mode !== 'normal' ? circ.mode : undefined,
      rollModeReasons: reasons.length > 0 ? reasons : undefined,
    };
  };

  if (save.phase === 'combat' && save.combatState) {
    const cb = save.combatState;
    const combatSpecs = [
      { id: 'c_attack', label: '挥击压制', attr: 'physique' as const, skill: 'combat' as const, dc: cb.enemyDefense, stance: 'attack' },
      { id: 'c_defend', label: '守势周旋', attr: 'physique' as const, skill: 'combat' as const, dc: cb.enemyDefense - 1, stance: 'defend' },
      { id: 'c_flee', label: '抽身脱逃', attr: 'agility' as const, skill: 'survival' as const, dc: 14, stance: 'flee' },
      { id: 'c_parley', label: '喝止劝说', attr: 'charm' as const, skill: 'persuasion' as const, dc: 14, stance: 'parley' },
    ];
    for (const sp of combatSpecs) {
      actions.push(
        attachCircumstance(
          {
            id: sp.id,
            label: sp.label,
            kind: 'combat',
            attribute: sp.attr,
            skill: sp.skill,
            difficulty: sp.dc >= 16 ? 'hard' : sp.dc >= 13 ? 'normal' : 'easy',
            dc: sp.dc,
            modifier: pc ? getCharacterModifier(pc, sp.attr, sp.skill) : 0,
            payload: { stance: sp.stance },
          },
          sp.attr,
          sp.skill,
        ),
      );
    }
  } else if (save.phase === 'aftermath' && save.aftermathState) {
    const af = save.aftermathState;
    const afTrace = !af.isRetirement && af.traceId ? save.traces.find((t) => t.id === af.traceId) : undefined;
    if (afTrace && afTrace.kind === 'corpse') {
      actions.push({
        id: 'af_bury',
        label: `收敛安葬${af.deceasedName}并立坟`,
        kind: 'aftermath',
        payload: { verb: 'bury' },
      });
    }
    if (afTrace && !afTrace.looted && afTrace.items.length > 0) {
      actions.push({
        id: 'af_loot',
        label: `检视并取走遗物（${afTrace.items.length}件）`,
        kind: 'aftermath',
        payload: { verb: 'loot' },
      });
    }
    if (!af.isRetirement && !af.reported) {
      actions.push({
        id: 'af_report',
        label: '报知官府或乡邻',
        kind: 'aftermath',
        payload: { verb: 'report' },
      });
    }
    const pending = save.legacyHooks.filter(h => h.deceasedId === af.deceasedId && !h.accepted && !h.dismissed);
    for (const hook of pending) {
      const original = save.activeQuests.find(q => q.id === hook.originalQuestId);
      const archetype = pack.questArchetypes.find(a => a.id === hook.archetypeId);
      const stageId = hook.currentStageId ?? original?.currentStageId ?? archetype?.stages[0]?.id;
      const stage = archetype?.stages.find(s => s.id === stageId);
      const locationId = stage?.locationHint === 'wilderness'
        ? hook.wildernessLocationId ?? original?.wildernessLocationId ?? hook.targetLocationId
        : hook.targetLocationId;
      const place = stage?.locationHint === 'current' ? '此地' : save.map.locations.find(l => l.id === locationId)?.name;
      const reward = hook.rewardMoney ?? original?.rewardMoney ?? archetype?.rewardMoney;
      const detail = [stage?.title, place, reward === undefined ? '' : `${reward}钱`].filter(Boolean).join(' · ');
      actions.push({
        id: `af_legacy_${hook.id}`,
        label: `接下${af.isRetirement ? '交托' : '遗愿'}「${hook.title}」${detail ? `（${detail}）` : ''}`,
        kind: 'aftermath',
        payload: { verb: 'accept_legacy', hookId: hook.id },
        disabled: !stage,
        disabledReason: !stage ? '当前时代包缺少这桩委托的原阶段' : undefined,
      });
    }
    const leave = af.isRetirement ? '向前辈辞行' : af.resolved ? '结束后事处理，启程' : '直接离开';
    actions.push({
      id: 'af_leave',
      label: pending.length ? `不接剩余 ${pending.length} 桩委托，${af.isRetirement ? '辞行' : '离开'}` : leave,
      kind: 'aftermath',
      payload: { verb: 'leave' },
    });
  } else if (save.phase === 'adult') {
    const stAdj = getStorytellerDcAdjustment(save);

    // Active Trouble Crisis actions take top priority so inherited/class troubles feel tangible
    if (save.activeTroubleCrisis && pc?.trouble) {
      const cr = save.activeTroubleCrisis;
      if (cr.kind === 'debt') {
        const amount = cr.amount ?? pc.trouble.amount ?? 180;
        actions.push(
          {
            id: 'trouble_debt_pay',
            label: `清偿旧债了断`,
            kind: 'trouble',
            costMoney: amount,
            disabled: pc.money < amount,
            disabledReason: `需 ${amount} 钱`,
            payload: { optionId: 'trouble_debt_pay' },
          },
          attachCircumstance(
            {
              id: 'trouble_debt_negotiate',
              label: '讲价周旋展期',
              kind: 'trouble',
              attribute: 'charm',
              skill: 'trade',
              difficulty: 'normal',
              dc: DIFFICULTY_DC.normal + stAdj.delta,
              modifier: getCharacterModifier(pc, 'charm', 'trade'),
              dcNote: stAdj.reason,
              payload: { optionId: 'trouble_debt_negotiate' },
            },
            'charm',
            'trade',
          ),
          attachCircumstance(
            {
              id: 'trouble_debt_breakout',
              label: '趁夜避债脱身',
              kind: 'trouble',
              attribute: 'agility',
              skill: 'stealth',
              difficulty: 'hard',
              dc: DIFFICULTY_DC.hard + stAdj.delta,
              modifier: getCharacterModifier(pc, 'agility', 'stealth'),
              dcNote: stAdj.reason,
              payload: { optionId: 'trouble_debt_breakout' },
            },
            'agility',
            'stealth',
          ),
        );
      } else if (cr.kind === 'rival' || cr.kind === 'feud') {
        actions.push(
          attachCircumstance(
            {
              id: 'trouble_rival_parley',
              label: '设席备礼讲和',
              kind: 'trouble',
              attribute: 'charm',
              skill: 'persuasion',
              difficulty: 'easy',
              dc: DIFFICULTY_DC.easy + stAdj.delta,
              modifier: getCharacterModifier(pc, 'charm', 'persuasion'),
              dcNote: stAdj.reason,
              costMoney: 60,
              disabled: pc.money < 60,
              disabledReason: '备礼需 60 钱',
              payload: { optionId: 'trouble_rival_parley' },
            },
            'charm',
            'persuasion',
          ),
          attachCircumstance(
            {
              id: 'trouble_rival_scheme',
              label: '暗查软肋反制',
              kind: 'trouble',
              attribute: 'mind',
              skill: 'perception',
              difficulty: 'normal',
              dc: DIFFICULTY_DC.normal + stAdj.delta,
              modifier: getCharacterModifier(pc, 'mind', 'perception'),
              dcNote: stAdj.reason,
              payload: { optionId: 'trouble_rival_scheme' },
            },
            'mind',
            'perception',
          ),
          attachCircumstance(
            {
              id: 'trouble_rival_confront',
              label: '正面了断对头',
              kind: 'trouble',
              attribute: 'physique',
              skill: 'combat',
              difficulty: 'hard',
              dc: DIFFICULTY_DC.hard + stAdj.delta,
              modifier: getCharacterModifier(pc, 'physique', 'combat'),
              dcNote: stAdj.reason,
              payload: { optionId: 'trouble_rival_confront' },
            },
            'physique',
            'combat',
          ),
        );
      } else {
        actions.push(
          {
            id: 'trouble_secret_hush',
            label: '花银封口消迹',
            kind: 'trouble',
            costMoney: 90,
            disabled: pc.money < 90,
            disabledReason: '打点需 90 钱',
            payload: { optionId: 'trouble_secret_hush' },
          },
          attachCircumstance(
            {
              id: 'trouble_secret_deflect',
              label: '舌辩遮掩风声',
              kind: 'trouble',
              attribute: 'charm',
              skill: 'persuasion',
              difficulty: 'normal',
              dc: DIFFICULTY_DC.normal + stAdj.delta,
              modifier: getCharacterModifier(pc, 'charm', 'persuasion'),
              dcNote: stAdj.reason,
              payload: { optionId: 'trouble_secret_deflect' },
            },
            'charm',
            'persuasion',
          ),
          attachCircumstance(
            {
              id: 'trouble_secret_intimidate',
              label: '威慑知情封口',
              kind: 'trouble',
              attribute: 'charm',
              skill: 'intimidate',
              difficulty: 'hard',
              dc: DIFFICULTY_DC.hard + stAdj.delta,
              modifier: getCharacterModifier(pc, 'charm', 'intimidate'),
              dcNote: stAdj.reason,
              payload: { optionId: 'trouble_secret_intimidate' },
            },
            'charm',
            'intimidate',
          ),
        );
      }
    }

    if (activeQuest) {
      const archetype = pack.questArchetypes.find((a) => a.id === activeQuest.archetypeId);
      const stage = archetype?.stages.find((s) => s.id === activeQuest.currentStageId);
      if (stage) {
        const requiredLocId = getRequiredLocationForQuestStage(activeQuest, pack);
        const targetName = locNameById.get(requiredLocId ?? activeQuest.targetLocationId) ?? '目的地';
        const needsTravel = Boolean(requiredLocId && pc && pc.locationId !== requiredLocId);
        activeQuestHeading = `委托 · ${activeQuest.title}（${stage.title}）`;
        activeQuestDescription = needsTravel
          ? `${stage.description.replace(/\{target\}/g, targetName)}（须先赶赴【${targetName}】方可推进此阶段）`
          : stage.description.replace(/\{target\}/g, targetName);

        if (needsTravel && requiredLocId && pc) {
          const route = findShortestPath(save.map, pc.locationId, requiredLocId);
          actions.push({
            id: 'act_travel_quest_target',
            label: `直赴委托地：前往【${targetName}】`,
            kind: 'travel',
            costDays: route?.totalDays,
            costMoney: route?.totalCost,
            disabled: !route,
            disabledReason: route ? undefined : '暂无可达道路',
            payload: { destLocationId: requiredLocId, multiHop: true },
          });
        }

        for (const opt of stage.options) {
          const attr = opt.attribute ?? (opt.skill ? SKILL_DEFAULT_ATTRIBUTE[opt.skill] : 'mind');
          actions.push(
            attachCircumstance(
              {
                id: `q_${activeQuest.id}_${opt.id}`,
                label: opt.label,
                kind: 'quest',
                attribute: attr,
                skill: opt.skill,
                difficulty: opt.difficulty,
                dc: DIFFICULTY_DC[opt.difficulty] + stAdj.delta,
                modifier: pc ? getCharacterModifier(pc, attr, opt.skill) : 0,
                dcNote: stAdj.reason,
                disabled: needsTravel,
                disabledReason: needsTravel ? `须先赶赴【${targetName}】方可推进` : undefined,
                payload: { questId: activeQuest.id, optionId: opt.id },
              },
              attr,
              opt.skill,
              activeQuest.giverNpcId,
            ),
          );
        }
      }
    }

    // Always allow accepting additional side quests from the current location (no active quest cap)
    if (availableQuestOffers.length > 0) {
      for (const offer of availableQuestOffers.slice(0, 2)) {
        actions.push({
          id: `accept_${offer.archetypeId}`,
          label: `接下支线：${offer.title}（${offer.rewardMoney}钱）`,
          kind: 'accept_quest',
          payload: { offer },
        });
      }
    }

    // Free exploration action to meet NPCs, discover paths, and trigger local side encounters
    actions.push({
      id: 'act_explore_local',
      label: loc.kind === 'wilderness' ? '四处探路 · 寻访奇遇' : '四处走走 · 偶遇人物与支线',
      kind: 'explore',
      costDays: 1,
      payload: {},
    });

    // Trace interactions at current location (filter actionable traces first, prefer newest)
    const actionableTraces = localTraces.filter(
      (tr) => tr.kind === 'corpse' || (!tr.looted && tr.items.length > 0),
    );
    for (const tr of actionableTraces.slice(-2)) {
      if (tr.kind === 'corpse') {
        actions.push({
          id: `tr_bury_${tr.id}`,
          label: `安葬${tr.ownerName}尸骨`,
          kind: 'trace',
          payload: { traceId: tr.id, verb: 'bury' },
        });
      }
      if (!tr.looted && tr.items.length > 0) {
        actions.push({
          id: `tr_loot_${tr.id}`,
          label: `拾取${tr.ownerName}遗物（${tr.items.length}件）`,
          kind: 'trace',
          payload: { traceId: tr.id, verb: 'loot' },
        });
      }
    }

    // Roleplay trait to earn a fate point (Design Doc §6.3)
    if (
      pc &&
      pc.fatePoints < BASELINE.maxFatePoints &&
      pc.traits.length > 0 &&
      canRoleplayTraitThisSeason(save, pc.id)
    ) {
      const primaryTrait = pc.traits[0];
      actions.push({
        id: 'act_roleplay_trait',
        label: `顺从本性 · 扮演「${primaryTrait}」（得 1 命运点）`,
        kind: 'roleplay_trait',
        payload: { traitName: primaryTrait },
      });
    }

    // Generic survival / pacing actions (costs reflect local dynamic status tags & ancestral estates)
    const isWild = loc.kind === 'wilderness';
    const intactEstateHere = getEstateAtLocation(save, loc.id, true);
    const locMods = getLocationModifiers(loc);
    const restCost = isWild || intactEstateHere ? 0 : Math.max(5, BASELINE.restCost + locMods.restCostDelta);
    const clinicCost = Math.max(10, BASELINE.clinicCost + locMods.clinicCostDelta);
    actions.push({
      id: 'act_rest',
      label: isWild ? '荒野露宿歇息' : intactEstateHere ? `回【${intactEstateHere.name}】免费休整` : '客栈休整',
      kind: 'rest',
      costMoney: restCost,
      costDays: BASELINE.restDays,
      disabled: !pc || (!isWild && !intactEstateHere && pc.money < restCost),
      disabledReason: '银两不足',
      payload: {},
    });
    if (!isWild) {
      actions.push({
        id: 'act_heal',
        label: '医馆疗伤',
        kind: 'heal',
        costMoney: clinicCost,
        costDays: BASELINE.clinicDays,
        disabled: !pc || pc.money < clinicCost,
        disabledReason: '银两不足',
        payload: {},
      });
      actions.push({
        id: 'act_odd_job',
        label: '市集做短工挣钱',
        kind: 'odd_job',
        costDays: BASELINE.oddJobDays,
        payload: {},
      });
    }
    if (pc && isNotorious(pc) && hasOutlawOpportunity(save, loc)) {
      actions.push(
        attachCircumstance(
          {
            id: 'act_outlaw_job',
            label: '江湖黑活（恶名暗差）',
            kind: 'outlaw_job',
            attribute: 'agility',
            skill: 'stealth',
            difficulty: 'normal',
            dc: DIFFICULTY_DC.normal + stAdj.delta,
            modifier: getCharacterModifier(pc, 'agility', 'stealth'),
            dcNote: stAdj.reason,
            costDays: 3,
            payload: {},
          },
          'agility',
          'stealth',
        ),
      );
    }
    actions.push({
      id: 'act_passing_years',
      label: '度季休整（流年 1~3 年）',
      kind: 'passing_years',
      payload: {},
    });
  }

  const bundle = narrator.renderSceneBundle({
    save,
    locationName: loc.name,
    locationDescription: loc.description,
    presentNpcNames: presentNpcs.map((n) => n.name),
    activeQuestHeading,
    activeQuestDescription,
    lastResolvedRoll: save.lastResolvedRoll,
    actions,
  });

  const presentNpcsSummary = [...presentNpcs]
    .sort((a, b) => {
      const rank = (c: Character) => {
        if (isRetiredLegend(c)) return 0;
        if (c.isKeyNpc) return 1;
        if (pc?.relationships.some((r) => r.targetId === c.id)) return 2;
        return 3;
      };
      return rank(a) - rank(b);
    })
    .slice(0, 8)
    .map((npc) => {
      const rel = pc?.relationships.find((r) => r.targetId === npc.id);
      const relationText = rel
        ? `${RELATIONSHIP_TYPE_LABELS[rel.type] ?? rel.type}·好感${rel.affinity}`
        : '初识';
      return {
        id: npc.id,
        name: npc.name,
        occupation: npc.occupation,
        age: Math.max(0, save.year - npc.birthYear),
        isKeyNpc: npc.isKeyNpc,
        isRetiredLegend: isRetiredLegend(npc),
        relationText,
      };
    });

  const activeQuestsSummary = allActiveQuests.map((q) => {
    const targetLocationId = getRequiredLocationForQuestStage(q, pack) ?? loc.id;
    return {
      id: q.id,
      title: q.title,
      giverName: q.giverName,
      targetLocationId,
      targetLocationName: locNameById.get(targetLocationId) ?? '远方',
      isHere: targetLocationId === loc.id,
      isTracked: activeQuest?.id === q.id,
      rewardMoney: q.rewardMoney,
    };
  });

  return {
    phase: save.phase,
    locationId: loc.id,
    locationName: loc.name,
    heading: bundle.heading,
    narration: bundle.narration,
    presentNpcIds: presentNpcs.map((n) => n.id),
    presentNpcsSummary,
    activeQuestsSummary,
    actions: bundle.actions,
    pendingRoll: save.pendingRoll,
    lastResolvedRoll: save.lastResolvedRoll,
    freeInputDisabledReason: BASELINE.freeInputDisabledReason,
    availableQuestOffers,
  };
}

// ============================================================
// Milestone 1: Clues & Leverage Ledger, Outlaw Route, Companion
// ============================================================

export function recordClue(
  save: WorldSave,
  input: { source: string; targetNpcId?: string; summary: string },
): WorldSave {
  const cleanSummary = input.summary.trim().slice(0, 120);
  if (!cleanSummary) return save;
  const existing = save.clues ?? [];
  const duplicate = existing.some(
    (c) =>
      (input.targetNpcId && c.targetNpcId === input.targetNpcId) || c.summary === cleanSummary,
  );
  if (duplicate) return save;

  const alloc = allocateId(save, 'clue');
  let nextSave = alloc.save;
  const targetNpc = input.targetNpcId ? nextSave.characters[input.targetNpcId] : undefined;
  const entry: ClueEntry = {
    id: alloc.id,
    year: nextSave.year,
    source: input.source.trim().slice(0, 40) || '坊间风声',
    targetNpcId: input.targetNpcId,
    targetNpcName: targetNpc?.name,
    summary: cleanSummary,
    consumed: false,
  };
  nextSave = {
    ...nextSave,
    clues: [...existing, entry],
  };
  return appendEventLog(nextSave, {
    type: 'clue_gained',
    actorId: nextSave.activeCharacterId,
    locationId: nextSave.characters[nextSave.activeCharacterId]?.locationId,
    summary: `记入线索把柄：${cleanSummary}`,
    payload: { clueId: entry.id, targetNpcId: entry.targetNpcId },
  });
}

/**
 * Finds alive NPCs interested in buying a target's secret clue:
 * prioritizes explicit rivals/creditors/negative edges in relationGraph, then competing local figures.
 */
export function findClueRivalBuyers(
  save: WorldSave,
  clue: ClueEntry,
): Array<{ npcId: string; name: string; reason: string; price: number }> {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || clue.consumed) return [];
  const target = clue.targetNpcId ? save.characters[clue.targetNpcId] : undefined;
  const targetPower = target ? SOCIAL_CLASS_POWER[target.socialClass] : 2;
  const basePrice = 55 + targetPower * 10;

  const edges = extractCanonicalEdges(save, { includeBurialLinks: false });
  const buyers: Array<{ npcId: string; name: string; reason: string; price: number }> = [];
  const seen = new Set<string>();

  if (clue.targetNpcId) {
    for (const e of edges) {
      const otherId =
        e.sourceId === clue.targetNpcId
          ? e.targetId
          : e.targetId === clue.targetNpcId
            ? e.sourceId
            : null;
      if (!otherId || otherId === pc.id || seen.has(otherId)) continue;
      if (e.category !== 'conflict' && e.affinity > -15) continue;
      const other = save.characters[otherId];
      if (!other || other.status !== 'alive') continue;
      seen.add(otherId);
      buyers.push({
        npcId: other.id,
        name: other.name,
        reason: e.category === 'conflict' ? `${target?.name ?? '目标'}的${e.label}` : '与目标有隙',
        price: basePrice + 15,
      });
    }
  }

  // Also include alive local full adult NPCs who are not kin/allies of the target (grey-market brokers)
  for (const ch of Object.values(save.characters)) {
    if (
      buyers.length >= 5 ||
      seen.has(ch.id) ||
      ch.id === pc.id ||
      ch.id === clue.targetNpcId ||
      ch.status !== 'alive' ||
      ch.depth !== 'full' ||
      ch.locationId !== pc.locationId ||
      save.year - ch.birthYear < BASELINE.adulthoodAge
    ) {
      continue;
    }
    const relToTarget = clue.targetNpcId
      ? ch.relationships.find((r) => r.targetId === clue.targetNpcId)
      : undefined;
    if (relToTarget && relToTarget.affinity >= 40) continue;
    seen.add(ch.id);
    buyers.push({
      npcId: ch.id,
      name: ch.name,
      reason: '本地暗市买主',
      price: basePrice,
    });
  }

  return buyers;
}

export function sellClueToRival(
  save: WorldSave,
  clueId: string,
  buyerNpcId: string,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法交易线索。');
  }
  const pc = save.characters[save.activeCharacterId];
  const clue = (save.clues ?? []).find((c) => c.id === clueId);
  if (!pc) throw new Error('找不到当前角色。');
  if (!clue || clue.consumed) throw new Error('该线索把柄不存在或已消耗。');

  const buyers = findClueRivalBuyers(save, clue);
  const matchedBuyer = buyers.find((b) => b.npcId === buyerNpcId);
  const buyer = save.characters[buyerNpcId];
  if (!buyer || buyer.status !== 'alive' || !matchedBuyer) {
    throw new Error('所选买主不愿收买此条把柄。');
  }

  const upsertDelta = (ch: Character, targetId: string, delta: number): Character => {
    const exists = ch.relationships.some((r) => r.targetId === targetId);
    return exists
      ? {
          ...ch,
          relationships: ch.relationships.map((r) =>
            r.targetId === targetId
              ? { ...r, affinity: Math.max(-100, Math.min(100, r.affinity + delta)) }
              : r,
          ),
        }
      : {
          ...ch,
          relationships: [
            ...ch.relationships,
            { targetId, type: delta < 0 ? 'rival' : 'acquaintance', affinity: delta },
          ],
        };
  };

  let nextPc: Character = {
    ...upsertDelta(pc, buyer.id, 15),
    money: pc.money + matchedBuyer.price,
    reputation: Math.max(BASELINE.reputationMin, pc.reputation - 3),
  };
  const nextChars: Record<string, Character> = {
    ...save.characters,
    [buyer.id]: upsertDelta(buyer, pc.id, 15),
  };
  if (clue.targetNpcId && nextChars[clue.targetNpcId]?.status === 'alive') {
    nextPc = upsertDelta(nextPc, clue.targetNpcId, -20);
    nextChars[clue.targetNpcId] = upsertDelta(nextChars[clue.targetNpcId], pc.id, -20);
  }
  nextChars[pc.id] = nextPc;

  const fAlloc = allocateId(save, 'fact');
  let nextSave = fAlloc.save;
  const factSummary = `${pc.name}将关于${clue.targetNpcName ?? '他人'}的隐秘把柄密售予${buyer.name}，换得 ${matchedBuyer.price} 钱。`;

  nextSave = {
    ...nextSave,
    clues: (nextSave.clues ?? []).map((c) => (c.id === clueId ? { ...c, consumed: true } : c)),
    characters: nextChars,
    facts: [
      ...nextSave.facts,
      {
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: pc.locationId,
        involvedNpcIds: [pc.id, buyer.id, ...(clue.targetNpcId ? [clue.targetNpcId] : [])],
        tags: ['clue', 'black_market'],
        summary: factSummary,
        weight: 2,
      },
    ],
  };

  nextSave = appendEventLog(nextSave, {
    type: 'clue_sold',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `将「${clue.targetNpcName ?? '把柄'}」线索售予${buyer.name}，得 ${matchedBuyer.price} 钱（好感 +15，名声 -3）`,
    payload: { clueId, buyerNpcId, price: matchedBuyer.price },
  });
  nextSave = syncSystemClocks(nextSave);
  return appendNarrative(
    nextSave,
    'event',
    `【黑市售密】你暗中将「${clue.summary}」卖给了${buyer.name}（${matchedBuyer.reason}），落袋 ${matchedBuyer.price} 钱，对方大悦（好感 +15，名声 -3）。`,
  );
}

export function submitClueToYamen(save: WorldSave, clueId: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法呈报官府。');
  }
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc?.locationId);
  if (!pc || !loc || loc.kind === 'wilderness') {
    throw new Error('须身处州城、集镇或村落，方能向官府呈递线索。');
  }
  const clue = (save.clues ?? []).find((c) => c.id === clueId);
  if (!clue || clue.consumed) throw new Error('该线索把柄不存在或已消耗。');

  const repGain = 8;
  const silverReward = 25;
  const nextChars: Record<string, Character> = { ...save.characters };
  let nextPc: Character = {
    ...pc,
    money: pc.money + silverReward,
    reputation: Math.min(BASELINE.reputationMax, pc.reputation + repGain),
  };
  if (clue.targetNpcId && nextChars[clue.targetNpcId]?.status === 'alive') {
    const bumpNeg = (ch: Character, targetId: string): Character => {
      const exists = ch.relationships.some((r) => r.targetId === targetId);
      return exists
        ? {
            ...ch,
            relationships: ch.relationships.map((r) =>
              r.targetId === targetId
                ? { ...r, affinity: Math.max(-100, r.affinity - 15) }
                : r,
            ),
          }
        : {
            ...ch,
            relationships: [...ch.relationships, { targetId, type: 'rival', affinity: -15 }],
          };
    };
    nextPc = bumpNeg(nextPc, clue.targetNpcId);
    nextChars[clue.targetNpcId] = bumpNeg(nextChars[clue.targetNpcId], pc.id);
  }
  nextChars[pc.id] = nextPc;

  const fAlloc = allocateId(save, 'fact');
  let nextSave = fAlloc.save;
  const factSummary = `${pc.name}将${clue.targetNpcName ?? '隐秘'}的把柄呈交${loc.name}官署，获赏银 ${silverReward} 钱、名声大涨。`;

  nextSave = {
    ...nextSave,
    clues: (nextSave.clues ?? []).map((c) => (c.id === clueId ? { ...c, consumed: true } : c)),
    characters: nextChars,
    facts: [
      ...nextSave.facts,
      {
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: loc.id,
        involvedNpcIds: [pc.id, ...(clue.targetNpcId ? [clue.targetNpcId] : [])],
        tags: ['clue', 'yamen'],
        summary: factSummary,
        weight: 2,
      },
    ],
  };

  nextSave = syncSystemClocks(nextSave);
  nextSave = appendEventLog(nextSave, {
    type: 'clue_submitted',
    actorId: pc.id,
    locationId: loc.id,
    summary: `向${loc.name}官府呈交把柄线索，名声 +${repGain}、赏银 ${silverReward} 钱`,
    payload: { clueId, repGain, silverReward },
  });
  return appendNarrative(
    nextSave,
    'event',
    `【呈报官府】你将「${clue.summary}」具状呈递${loc.name}衙署，官府核实后嘉奖赏银 ${silverReward} 钱，坊间交口称赞（名声 +${repGain}）。`,
  );
}

export function isNotorious(pc: Character | undefined): boolean {
  return Boolean(pc && pc.reputation <= -20);
}

export function hasOutlawOpportunity(save: WorldSave, loc: LocationNode | undefined): boolean {
  if (!loc) return false;
  if (loc.kind === 'wilderness') return true;
  if (loc.statusTags?.includes('bandit_plague') || loc.statusTags?.includes('corrupt_rule')) {
    return true;
  }
  return (save.groupCards ?? []).some(
    (g) => g.locationId === loc.id && /[帮漕匪寨盗黑绿林]/.test(g.name),
  );
}

function startWantedCheckpoint(save: WorldSave, locName: string): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || save.pendingRoll !== null) return save;
  const stAdj = getStorytellerDcAdjustment(save);
  const circ = evaluateRollCircumstances(save, pc, {
    attribute: 'agility',
    skill: 'stealth',
    locationId: pc.locationId,
  });
  return startSkillCheck(save, {
    purpose: 'adult_action',
    label: `${locName}官差盘查（恶名通缉）`,
    actorId: pc.id,
    attribute: 'agility',
    skill: 'stealth',
    difficulty: 'normal',
    customDc: DIFFICULTY_DC.normal + stAdj.delta,
    dcModifierNotes: stAdj.reason ? [stAdj.reason] : undefined,
    rollMode: circ.mode,
    advantageReasons: circ.advantageReasons,
    disadvantageReasons: circ.disadvantageReasons,
    context: {
      action: 'wanted_checkpoint',
      locName,
      traitDisadvantage: circ.traitDisadvantage,
    },
    preview: {
      crit_success: '大成功：神不知鬼不觉混过官差盘查，潜行历练 +1。',
      success: '成功：镇定应付过关，未被识破恶名。',
      failure: '失败：遭官差识破，须花 35 钱打点买路（无钱则挨杖 -3 HP）。',
      crit_failure: '大失败：当街被捕快围堵，拼死突围负伤（HP -5，名声 -5）！',
    },
  });
}

export function performOutlawJob(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法承接江湖黑活。');
  }
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc?.locationId);
  if (!pc || !isNotorious(pc)) {
    throw new Error('仅恶名远扬（名声 ≤ -20）的绿林人物方可接洽江湖黑活。');
  }
  if (!hasOutlawOpportunity(save, loc)) {
    throw new Error('此地官府森严且无暗桩帮派，暂寻不到江湖黑活门路。');
  }
  const stAdj = getStorytellerDcAdjustment(save);
  const circ = evaluateRollCircumstances(save, pc, {
    attribute: 'agility',
    skill: 'stealth',
    locationId: pc.locationId,
  });
  return startSkillCheck(save, {
    purpose: 'adult_action',
    label: `江湖黑活（${loc!.name}暗差）`,
    actorId: pc.id,
    attribute: 'agility',
    skill: 'stealth',
    difficulty: 'normal',
    customDc: DIFFICULTY_DC.normal + stAdj.delta,
    dcModifierNotes: stAdj.reason ? [stAdj.reason] : undefined,
    rollMode: circ.mode,
    advantageReasons: circ.advantageReasons,
    disadvantageReasons: circ.disadvantageReasons,
    context: {
      action: 'outlaw_job',
      eraId: pack.id,
      traitDisadvantage: circ.traitDisadvantage,
    },
    preview: {
      crit_success: '大成功：干脆利落做成大单，得 85 钱且潜行历练 +1（名声 -4）。',
      success: '成功：顺利办妥暗差，得 55 钱（名声 -3）。',
      failure: '失败：撞见巡夜仓皇退走，分文未得且负轻伤（HP -2，名声 -5）。',
      crit_failure: '大失败：风声走漏遭捕快与对头夹击（HP -4，名声 -8）！',
    },
  });
}

export const COMPANION_HIRE_COST = 45;

export function getCompanion(save: WorldSave): Character | null {
  if (!save.companionNpcId) return null;
  const comp = save.characters[save.companionNpcId];
  if (!comp || comp.status !== 'alive') return null;
  return comp;
}

export function canInviteCompanion(
  save: WorldSave,
  npcId: string,
): { canBondInvite: boolean; canHire: boolean; hireCost: number; isCurrentCompanion: boolean; reason?: string } {
  const pc = save.characters[save.activeCharacterId];
  const npc = save.characters[npcId];
  if (!pc || !npc || save.phase !== 'adult') {
    return { canBondInvite: false, canHire: false, hireCost: COMPANION_HIRE_COST, isCurrentCompanion: false };
  }
  if (save.companionNpcId === npcId && npc.status === 'alive') {
    return {
      canBondInvite: false,
      canHire: false,
      hireCost: COMPANION_HIRE_COST,
      isCurrentCompanion: true,
      reason: '已是同行伙伴',
    };
  }
  if (getCompanion(save)) {
    return {
      canBondInvite: false,
      canHire: false,
      hireCost: COMPANION_HIRE_COST,
      isCurrentCompanion: false,
      reason: '最多同时携带 1 位同行伙伴，请先道别现有伙伴',
    };
  }
  if (
    npc.id === pc.id ||
    npc.status !== 'alive' ||
    npc.retired ||
    npc.depth !== 'full' ||
    npc.locationId !== pc.locationId ||
    save.year - npc.birthYear < BASELINE.adulthoodAge
  ) {
    return { canBondInvite: false, canHire: false, hireCost: COMPANION_HIRE_COST, isCurrentCompanion: false };
  }

  const rel = pc.relationships.find((r) => r.targetId === npc.id);
  const aff = rel?.affinity ?? 0;
  const bondTypes = new Set(['friend', 'sworn', 'apprentice', 'spouse', 'sibling', 'child', 'parent', 'mentor']);
  const canBondInvite = Boolean(rel && aff >= 60 && bondTypes.has(rel.type));
  const canHire = !canBondInvite && aff >= 0 && npc.socialClass !== 'gentry';

  return {
    canBondInvite,
    canHire,
    hireCost: COMPANION_HIRE_COST,
    isCurrentCompanion: false,
  };
}

export function inviteCompanion(save: WorldSave, npcId: string, hire = false): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法邀请同行伙伴。');
  }
  const pc = save.characters[save.activeCharacterId];
  const npc = save.characters[npcId];
  if (!pc || !npc) throw new Error('找不到目标人物。');

  const elig = canInviteCompanion(save, npcId);
  if (hire) {
    if (!elig.canHire) {
      throw new Error(elig.reason ?? `${npc.name}不愿受雇随行。`);
    }
    if (pc.money < COMPANION_HIRE_COST) {
      throw new Error(`雇佣${npc.name}护卫随行需 ${COMPANION_HIRE_COST} 钱，手头不足。`);
    }
  } else if (!elig.canBondInvite) {
    throw new Error(elig.reason ?? `需与${npc.name}深交（好感 ≥ 60 的亲友/义亲/徒弟/配偶）方可免费结伴同行。`);
  }

  const cost = hire ? COMPANION_HIRE_COST : 0;
  let nextSave: WorldSave = {
    ...save,
    companionNpcId: npc.id,
    characters: {
      ...save.characters,
      [pc.id]: { ...pc, money: pc.money - cost },
      [npc.id]: { ...npc, money: npc.money + cost },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'companion_joined',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: hire
      ? `花 ${cost} 钱雇佣【${npc.name}】（${npc.occupation}）结伴同行`
      : `邀得故交【${npc.name}】（${npc.occupation}）结伴同行`,
    payload: { companionNpcId: npc.id, hired: hire, cost },
  });
  return appendNarrative(
    nextSave,
    'dialogue',
    hire
      ? `你付了 ${cost} 钱盘缠雇佣${npc.name}（${npc.occupation}）同行护卫。对方束紧行囊道：“拿人钱财，一路上但有所长必尽力襄助！”`
      : `${npc.name}爽快收拾包袱与你结伴同行：“咱俩交情在这儿，江湖路远正该彼此照应！”`,
  );
}

export function dismissCompanion(save: WorldSave): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法解散伙伴。');
  }
  const comp = getCompanion(save);
  if (!comp) return { ...save, companionNpcId: undefined };
  const pc = save.characters[save.activeCharacterId];
  const locName = save.map.locations.find((l) => l.id === pc?.locationId)?.name ?? '此地';

  let nextSave: WorldSave = {
    ...save,
    companionNpcId: undefined,
  };
  nextSave = appendEventLog(nextSave, {
    type: 'companion_left',
    actorId: pc?.id,
    locationId: pc?.locationId,
    summary: `与同行伙伴【${comp.name}】在${locName}拱手道别`,
    payload: { companionNpcId: comp.id },
  });
  return appendNarrative(
    nextSave,
    'dialogue',
    `你与同行伙伴${comp.name}在${locName}拱手道别，对方暂留此地歇脚，约定后会有期。`,
  );
}

// ============================================================
// Milestone 2: Ancestral Estates & Heirloom Cache
// ============================================================

export function getEstatePurchaseCost(kind: LocationNode['kind']): number {
  if (kind === 'city') return 220;
  if (kind === 'town') return 180;
  return 140;
}

export function getEstateAtLocation(
  save: WorldSave,
  locationId: string,
  intactOnly = false,
): AncestralEstate | undefined {
  const list = (save.estates ?? []).filter((e) => e.locationId === locationId);
  const intact = list.find((e) => e.status === 'intact');
  if (intactOnly) return intact;
  return intact ?? list[0];
}

export function buyAncestralEstate(save: WorldSave, customName?: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法置办据点祖宅。');
  }
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc?.locationId);
  if (!pc || !loc || loc.kind === 'wilderness') {
    throw new Error('仅可在州城、集镇或村落置办落脚祖宅。');
  }
  if (getEstateAtLocation(save, loc.id, true)) {
    throw new Error(`${loc.name}已有一处完好祖宅，无需重复置办。`);
  }
  const cost = getEstatePurchaseCost(loc.kind);
  if (pc.money < cost) {
    throw new Error(`在${loc.name}置办落脚宅院需 ${cost} 钱，手头银两不足。`);
  }

  const estateAlloc = allocateId(save, 'estate');
  let nextSave = estateAlloc.save;
  const fAlloc = allocateId(nextSave, 'fact');
  nextSave = fAlloc.save;

  const surname = pc.name.slice(0, 1);
  const name = customName?.trim().slice(0, 20) || `${loc.name}·${surname}氏旧宅`;
  const estate: AncestralEstate = {
    id: estateAlloc.id,
    name,
    locationId: loc.id,
    founderCharacterId: pc.id,
    founderName: pc.name,
    foundedYear: nextSave.year,
    status: 'intact',
  };

  nextSave = {
    ...nextSave,
    estates: [...(nextSave.estates ?? []), estate],
    characters: {
      ...nextSave.characters,
      [pc.id]: { ...pc, money: pc.money - cost },
    },
    facts: [
      ...nextSave.facts,
      {
        id: fAlloc.id,
        year: nextSave.year,
        season: nextSave.season,
        locationId: loc.id,
        involvedNpcIds: [pc.id],
        tags: ['estate', 'legacy'],
        summary: `${nextSave.year}年，${pc.name}于${loc.name}置办下【${name}】，供本世与后世落脚留痕。`,
        weight: 2,
      },
    ],
  };

  nextSave = appendEventLog(nextSave, {
    type: 'estate_founded',
    actorId: pc.id,
    locationId: loc.id,
    summary: `花 ${cost} 钱于${loc.name}置办祖宅【${name}】`,
    payload: { estateId: estate.id, cost },
  });
  return appendNarrative(
    nextSave,
    'event',
    `【置办祖宅】你花费 ${cost} 钱在${loc.name}购下一处小院，题名【${name}】。此后本世与后世途经此地皆可免费休整，并可在院中封存「传家秘匣」。`,
  );
}

export function sealEstateCache(
  save: WorldSave,
  estateId: string,
  itemIds: string[],
  message: string,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法封存传家秘匣。');
  }
  const pc = save.characters[save.activeCharacterId];
  const estate = (save.estates ?? []).find((e) => e.id === estateId);
  if (!pc || !estate) throw new Error('找不到目标祖宅。');
  if (estate.locationId !== pc.locationId) {
    throw new Error('须身处该祖宅所在地，方可封存传家秘匣。');
  }
  if (estate.status !== 'intact') {
    throw new Error('该处祖宅已化为废墟，无法再封存新秘匣。');
  }

  const cleanMsg = message.trim().slice(0, 60);
  const uniqueIds = Array.from(new Set(itemIds)).slice(0, 2);
  const pickedItems = uniqueIds
    .map((id) => pc.inventory.find((i) => i.id === id))
    .filter((i): i is NonNullable<typeof i> => Boolean(i));
  if (pickedItems.some((i) => i.category === 'quest')) {
    throw new Error('委托要物不可封入秘匣。');
  }

  const prevItems = estate.cache?.items ?? [];
  if (prevItems.length + pickedItems.length > 2) {
    throw new Error('传家秘匣最多存放 2 件随身物品。');
  }
  if (pickedItems.length === 0 && !cleanMsg) {
    throw new Error('请至少放入 1 件物品或写下一句留给后人的遗言。');
  }

  const movedIdSet = new Set(pickedItems.map((i) => i.id));
  const keepPrevOwner = Boolean(estate.cache && estate.cache.sealedByCharacterId !== pc.id);
  const nextCache = {
    items: [...prevItems, ...pickedItems],
    message: cleanMsg || estate.cache?.message || '愿后人安康顺遂。',
    sealedByName: keepPrevOwner ? estate.cache!.sealedByName : pc.name,
    sealedByCharacterId: keepPrevOwner ? estate.cache!.sealedByCharacterId : pc.id,
    sealedYear: keepPrevOwner ? estate.cache!.sealedYear : save.year,
  };

  let nextSave: WorldSave = {
    ...save,
    estates: (save.estates ?? []).map((e) => (e.id === estateId ? { ...e, cache: nextCache } : e)),
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        inventory: pc.inventory.filter((i) => !movedIdSet.has(i.id)),
      },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'estate_cache_sealed',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `于【${estate.name}】封存传家秘匣（存物 ${nextCache.items.length} 件）`,
    payload: { estateId, itemCount: nextCache.items.length },
  });
  return appendNarrative(
    nextSave,
    'event',
    `【封存秘匣】你在【${estate.name}】暗格中妥善封存传家秘匣${pickedItems.length > 0 ? `（放入：${pickedItems.map((i) => i.name).join('、')}）` : ''}，留字：“${nextCache.message}”。`,
  );
}

export function openEstateCache(save: WorldSave, estateId: string): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法开启传家秘匣。');
  }
  const pc = save.characters[save.activeCharacterId];
  const estate = (save.estates ?? []).find((e) => e.id === estateId);
  if (!pc || !estate) throw new Error('找不到目标祖宅。');
  if (estate.locationId !== pc.locationId) {
    throw new Error('须身处该祖宅所在地，方可开启传家秘匣。');
  }
  if (!estate.cache) {
    throw new Error('该处暂未封存传家秘匣。');
  }

  const cache = estate.cache;
  const isDescendant = cache.sealedByCharacterId !== pc.id;
  const nextFate = isDescendant
    ? Math.min(BASELINE.maxFatePoints, pc.fatePoints + 1)
    : pc.fatePoints;

  let nextSave: WorldSave = {
    ...save,
    estates: (save.estates ?? []).map((e) =>
      e.id === estateId ? { ...e, cache: undefined } : e,
    ),
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        inventory: [...pc.inventory, ...cache.items],
        fatePoints: nextFate,
      },
    },
  };

  nextSave = appendEventLog(nextSave, {
    type: 'estate_cache_opened',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `开启【${estate.name}】传家秘匣，取出 ${cache.items.length} 件旧物并读先人留字`,
    payload: { estateId, sealedBy: cache.sealedByName, isDescendant },
  });
  return appendNarrative(
    nextSave,
    'event',
    `【启封传家秘匣】你在${estate.status === 'ruined' ? `【${estate.name}】残垣瓦砾之下` : `【${estate.name}】暗格之中`}起出 ${cache.sealedYear} 年由【${cache.sealedByName}】封存的秘匣${cache.items.length > 0 ? `，得遗物：${cache.items.map((i) => i.name).join('、')}` : ''}。匣中纸笺写道：“${cache.message}”${nextFate > pc.fatePoints ? '（承前人余荫，命运点 +1）' : ''}`,
  );
}

export function isRetiredLegend(ch: Character | undefined): boolean {
  return Boolean(ch && ch.status === 'alive' && ch.retired && !ch.isPlayerControlled);
}

/**
 * Wildermyth-inspired reunion with a living retired predecessor protagonist.
 * Grants skill mentoring in their strongest craft, affinity boost, and vivid reminiscence.
 */
export function visitRetiredLegend(
  save: WorldSave,
  legendCharId: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) {
    throw new Error('当前阶段无法拜访归隐前辈。');
  }
  const pc = save.characters[save.activeCharacterId];
  const legend = save.characters[legendCharId];
  if (!pc || !legend) throw new Error('找不到目标人物。');
  if (!isRetiredLegend(legend)) {
    throw new Error('此人并非健在的前世归隐传奇。');
  }
  if (legend.locationId !== pc.locationId) {
    throw new Error(`须先前往【${legend.name}】隐居之地，方可上门拜访。`);
  }

  const visitedThisYear = save.eventLog.some(
    (e) =>
      e.type === 'visited_retired_legend' &&
      e.actorId === pc.id &&
      e.year === save.year &&
      e.payload?.legendCharId === legend.id,
  );
  if (visitedThisYear) {
    throw new Error(`今年已登门拜访过「${legend.name}」前辈，明年再来话旧吧。`);
  }

  const isFirstVisit = !save.eventLog.some(
    (e) =>
      e.type === 'visited_retired_legend' &&
      e.actorId === pc.id &&
      e.payload?.legendCharId === legend.id,
  );

  // Prefer the retired legend's strongest skill where PC isn't already maxed
  const skillKeys = Object.keys(legend.skills) as Array<keyof Character['skills']>;
  skillKeys.sort((a, b) => legend.skills[b] - legend.skills[a]);
  const improvableSkill = skillKeys.find((k) => pc.skills[k] < BASELINE.skillMax);
  const bestSkill = improvableSkill ?? skillKeys[0] ?? 'lore';
  const canImprove = Boolean(improvableSkill);
  const expGain = canImprove ? (isFirstVisit ? 2 : 1) : 0;

  const upsertRel = (
    ch: Character,
    targetId: string,
    delta: number,
    newRelType: 'mentor' | 'apprentice',
  ): Character => {
    const exists = ch.relationships.some((r) => r.targetId === targetId);
    if (exists) {
      return {
        ...ch,
        relationships: ch.relationships.map((r) =>
          r.targetId === targetId
            ? { ...r, affinity: Math.max(-100, Math.min(100, r.affinity + delta)) }
            : r,
        ),
      };
    }
    return {
      ...ch,
      relationships: [...ch.relationships, { targetId, type: newRelType, affinity: Math.max(25, delta) }],
    };
  };

  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: upsertRel(pc, legend.id, isFirstVisit ? 15 : 8, 'mentor'),
      [legend.id]: upsertRel(legend, pc.id, isFirstVisit ? 15 : 8, 'apprentice'),
    },
  };

  if (canImprove) {
    nextSave = recordSkillExperience(nextSave, pc.id, bestSkill, expGain);
  }

  const legendAge = Math.max(0, nextSave.year - legend.birthYear);
  const bio = [...nextSave.biographies].reverse().find((b) => b.characterId === legend.id);
  const parting = legend.retiredPartingWords
    ? `“${legend.retiredPartingWords}”`
    : '“世事如棋，莫忘初心。”';
  const memoryLine = bio?.epithet
    ? `前辈追忆起自己被称为「${bio.epithet}」的往昔，言谈间满是沧桑与豁达。`
    : `前辈微笑着讲起早年走过的风浪。`;
  const heirloomLine = legend.retiredHeirloomName
    ? `临别时还嘱咐你留意当年留下的「${legend.retiredHeirloomName}」。`
    : '';

  if (isFirstVisit) {
    const fAlloc = allocateId(nextSave, 'fact');
    nextSave = fAlloc.save;
    nextSave = {
      ...nextSave,
      facts: [
        ...nextSave.facts,
        {
          id: fAlloc.id,
          year: nextSave.year,
          season: nextSave.season,
          locationId: pc.locationId,
          involvedNpcIds: [pc.id, legend.id],
          tags: ['legacy', 'reunion'],
          summary: `${pc.name}拜访前世归隐传奇${legend.name}${canImprove ? `，获其指点「${SKILL_LABELS[bestSkill]}」。` : '，促膝长谈往昔旧事。'}`,
          weight: 3,
        },
      ],
    };
  }

  nextSave = appendEventLog(nextSave, {
    type: 'visited_retired_legend',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `拜访前世归隐传奇【${legend.name}】${canImprove ? `，请教「${SKILL_LABELS[bestSkill]}」（历练 +${expGain}）` : '，听其追忆往昔'}`,
    payload: { legendCharId: legend.id, skill: bestSkill, expGain, isFirstVisit },
  });

  nextSave = appendNarrative(
    nextSave,
    'dialogue',
    `【重逢前世传奇】你在小院中见到已年届 ${legendAge} 岁的【${legend.name}】前辈。${memoryLine}前辈道：${parting}${heirloomLine}${canImprove ? `临行前亲手指点了你几手「${SKILL_LABELS[bestSkill]}」（历练 +${expGain}，好感上升）。` : `你诸艺皆已臻化境，前辈欣慰抚须（好感上升）。`}`,
  );
  // Advance day AFTER logging visit & narrative so year-rollover longevity check cannot kill the legend mid-visit or skew cooldown year
  return advanceDays(nextSave, 1, pack);
}
