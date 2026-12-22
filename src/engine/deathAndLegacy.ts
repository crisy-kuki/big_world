import type { Character } from '@/types/character';
import type { EraPack } from '@/types/era';
import type {
  Biography,
  LegendEntry,
  TakeoverCandidate,
  Trace,
  WorldFact,
  WorldSave,
} from '@/types/world';
import {
  BASELINE,
  SOCIAL_CLASS_LABELS,
  SOCIAL_CLASS_POWER,
} from './constants';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { spawnNewborn } from './infancy';
import { hashSeed, nextInt, pickOne } from './prng';
import { acceptLegacyHookAsQuest, convertQuestsOnDeath } from './questEngine';
import { interactWithTrace } from './sceneEngine';
import { runYearlyWorldTick } from './timeAndSim';
import { createGeneratedNpc } from './worldGen';

function computeLocationDistances(save: WorldSave, startLocId: string): Map<string, number> {
  const dist = new Map<string, number>([[startLocId, 0]]);
  const queue: string[] = [startLocId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curDist = dist.get(cur)!;
    for (const road of save.map.roads) {
      const next = road.fromId === cur ? road.toId : road.toId === cur ? road.fromId : null;
      if (!next) continue;
      const candDist = curDist + road.days;
      if (!dist.has(next) || candDist < dist.get(next)!) {
        dist.set(next, candDist);
        queue.push(next);
      }
    }
  }
  return dist;
}

function describeRelation(deceased: Character, candidate: Character): { label: string; isDeepBond: boolean; sortBonus: number } {
  const rel = candidate.relationships.find((r) => r.targetId === deceased.id);
  const reverseRel = deceased.relationships.find((r) => r.targetId === candidate.id);
  const r = rel ?? reverseRel;
  if (!r) return { label: '同地路人', isDeepBond: false, sortBonus: 0 };

  const typeMap: Record<string, string> = {
    parent: '双亲',
    child: '子女',
    sibling: '手足',
    spouse: '配偶',
    friend: '挚友',
    mentor: '师长',
    rival: '宿敌',
    creditor: '债主',
    benefactor: '恩人',
    acquaintance: '相识',
  };
  const isFamily = ['parent', 'child', 'sibling', 'spouse'].includes(r.type);
  const isDeepBond = isFamily || r.affinity >= 60;
  const sortBonus = isFamily ? 100 : r.affinity >= 50 ? 60 : 25;
  return {
    label: `${typeMap[r.type] ?? '相识'}（好感 ${r.affinity}）`,
    isDeepBond,
    sortBonus,
  };
}

export function buildTakeoverCandidates(
  save: WorldSave,
  deceasedId: string,
  pack: EraPack,
): { save: WorldSave; candidates: TakeoverCandidate[] } {
  const deceased = save.characters[deceasedId];
  if (!deceased) return { save, candidates: [] };

  const distances = computeLocationDistances(save, deceased.locationId);
  const deceasedPower = SOCIAL_CLASS_POWER[deceased.socialClass];
  let nextSave = save;

  const eligible: Array<{ cand: TakeoverCandidate; score: number }> = [];

  for (const ch of Object.values(nextSave.characters)) {
    if (ch.id === deceasedId || ch.status !== 'alive' || ch.depth !== 'full') continue;
    const age = nextSave.year - ch.birthYear;
    if (age < 14) continue;

    const d = distances.get(ch.locationId) ?? 99;
    if (d > 3) continue;

    const relInfo = describeRelation(deceased, ch);
    const powerTier = SOCIAL_CLASS_POWER[ch.socialClass];

    // Anti-exploit #1: Elite / much stronger NPCs cannot be taken over unless deep bond
    if (powerTier >= deceasedPower + 2 && !relInfo.isDeepBond) {
      continue;
    }

    // Anti-exploit #2: Stronger or noticeably wealthier NPC must carry an explicit trouble
    let troubleWarning = ch.trouble?.summary;
    if (!troubleWarning && (powerTier > deceasedPower || ch.money > deceased.money + 120)) {
      const assignedTrouble = {
        kind: 'debt' as const,
        summary: '家业背后暗藏官司与旧债（180 钱），接手即须面对债主与对头。',
        amount: 180,
      };
      nextSave = {
        ...nextSave,
        characters: {
          ...nextSave.characters,
          [ch.id]: { ...ch, trouble: assignedTrouble },
        },
      };
      troubleWarning = assignedTrouble.summary;
    }

    const score = relInfo.sortBonus - d * 18 - Math.abs(powerTier - deceasedPower) * 4;
    eligible.push({
      cand: {
        characterId: ch.id,
        name: ch.name,
        age,
        occupation: ch.occupation,
        socialClass: ch.socialClass,
        distanceDays: d,
        relationLabel: relInfo.label,
        isDiscoverer: false,
        powerTier,
        troubleWarning,
      },
      score,
    });
  }

  eligible.sort((a, b) => b.score - a.score);
  const picked = eligible.slice(0, 4).map((e) => e.cand);

  // Isolated death fallback: ensure at least 2 candidates by spawning discoverer(s) on site
  const discovererRoles = ['过路旅人', '山野拾荒者', '寻亲行客'];
  let spawned = 0;
  while (picked.length < 2) {
    const alloc = allocateId(nextSave, 'npc');
    nextSave = alloc.save;
    const [role, r1] = pickOne(nextSave.rngState, discovererRoles);
    const created = createGeneratedNpc(
      alloc.id,
      pack,
      nextSave.year,
      deceased.locationId,
      r1,
      {
        socialClass: spawned === 0 ? 'destitute' : 'peasant',
        depth: 'full',
      },
    );
    const discoverer: Character = {
      ...created.npc,
      occupation: role,
    };
    nextSave = {
      ...nextSave,
      rngState: created.rng,
      characters: {
        ...nextSave.characters,
        [discoverer.id]: discoverer,
      },
    };
    picked.push({
      characterId: discoverer.id,
      name: discoverer.name,
      age: nextSave.year - discoverer.birthYear,
      occupation: discoverer.occupation,
      socialClass: discoverer.socialClass,
      distanceDays: 0,
      relationLabel: '撞见尸首的过路人',
      isDiscoverer: true,
      powerTier: SOCIAL_CLASS_POWER[discoverer.socialClass],
    });
    spawned++;
  }

  return { save: nextSave, candidates: picked };
}

export function settleDeath(
  save: WorldSave,
  cause: string,
  pack: EraPack,
): WorldSave {
  const pcId = save.activeCharacterId;
  const pc = save.characters[pcId];
  if (!pc) throw new Error('找不到当前角色，无法结算死亡。');

  let nextSave = save;
  const loc = nextSave.map.locations.find((l) => l.id === pc.locationId) ?? nextSave.map.locations[0];
  const age = nextSave.year - pc.birthYear;
  const leftItems = [...pc.inventory];

  // Mark deceased
  const deadPc: Character = {
    ...pc,
    hp: 0,
    status: 'dead',
    isPlayerControlled: false,
    inventory: [],
    deathInfo: {
      year: nextSave.year,
      locationId: pc.locationId,
      cause,
    },
  };
  nextSave = {
    ...nextSave,
    characters: {
      ...nextSave.characters,
      [pcId]: deadPc,
    },
  };

  // Convert unfinished quests into facts + legacy hooks
  const questConv = convertQuestsOnDeath(nextSave, pcId, pack);
  nextSave = questConv.save;

  // Check if close kin or close friend is at same location to auto-erect a grave
  const localKin = Object.values(nextSave.characters).find(
    (c) =>
      c.id !== pcId &&
      c.status === 'alive' &&
      c.locationId === pc.locationId &&
      c.relationships.some(
        (r) =>
          r.targetId === pcId &&
          (['parent', 'child', 'sibling', 'spouse'].includes(r.type) || r.affinity >= 55),
      ),
  );

  // Spawn Trace on local map
  const [tx, r1] = nextInt(nextSave.rngState, 60, 320);
  const [ty, r2] = nextInt(r1, 90, 195);
  nextSave = { ...nextSave, rngState: r2 };
  const traceAlloc = allocateId(nextSave, 'trace');
  nextSave = traceAlloc.save;

  const trace: Trace = {
    id: traceAlloc.id,
    kind: localKin ? 'grave' : 'corpse',
    locationId: pc.locationId,
    x: tx,
    y: ty,
    ownerCharacterId: pcId,
    ownerName: pc.name,
    createdYear: nextSave.year,
    buriedByNpcId: localKin?.id,
    items: leftItems,
    inspected: false,
    looted: leftItems.length === 0,
    description: localKin
      ? `${nextSave.year}年殁于${loc.name}（${cause}），由故亲${localKin.name}收殓立坟。`
      : `${nextSave.year}年殁于${loc.name}（${cause}），遗骸尚暴于此。`,
  };
  nextSave = {
    ...nextSave,
    traces: [...nextSave.traces, trace],
  };

  if (localKin) {
    const fAlloc = allocateId(nextSave, 'fact');
    nextSave = fAlloc.save;
    const buryFact: WorldFact = {
      id: fAlloc.id,
      year: nextSave.year,
      season: nextSave.season,
      locationId: pc.locationId,
      involvedNpcIds: [pcId, localKin.id],
      tags: ['grave', 'death'],
      summary: `${localKin.name}在${loc.name}为${pc.name}收尸立坟。`,
      weight: 2,
    };
    nextSave = { ...nextSave, facts: [...nextSave.facts, buryFact] };
  }

  // Generate Biography from eventLog
  const highlights = nextSave.eventLog
    .filter((e) => e.actorId === pcId)
    .slice(-8)
    .map((e) => `${e.year}年：${e.summary}`);

  const bioAlloc = allocateId(nextSave, 'bio');
  nextSave = bioAlloc.save;
  const biography: Biography = {
    id: bioAlloc.id,
    generation: pc.generation ?? nextSave.generation,
    characterId: pcId,
    name: pc.name,
    birthYear: pc.birthYear,
    deathYear: nextSave.year,
    deathCause: cause,
    deathLocationName: loc.name,
    backgroundTitle: pc.backgroundCard?.title ?? `${SOCIAL_CLASS_LABELS[pc.socialClass]}出身`,
    wishTitle: pc.wish?.title,
    wishCompleted: Boolean(pc.wish?.completed),
    summary: `第 ${pc.generation ?? nextSave.generation} 世【${pc.name}】，${pc.birthYear}—${nextSave.year}年，享年 ${age} 岁，以${pc.occupation}立身，最终因「${cause}」殁于${loc.name}。${pc.wish?.completed ? `生前已了却心愿「${pc.wish.title}」。` : pc.wish ? `临终仍挂念「${pc.wish.title}」。` : ''}`,
    highlights,
  };

  // Append Legend entry
  const legAlloc = allocateId(nextSave, 'leg');
  nextSave = legAlloc.save;
  const legend: LegendEntry = {
    id: legAlloc.id,
    year: nextSave.year,
    locationId: pc.locationId,
    subjectCharacterId: pcId,
    title: `${pc.name}之终`,
    originalText: `${nextSave.year}年，${pc.name}（${pc.occupation}）于${loc.name}因${cause}身故，年 ${age} 岁${leftItems.length > 0 ? `，留有遗物${leftItems.map((i) => i.name).join('、')}` : ''}。`,
    tags: ['death', 'biography'],
  };

  nextSave = {
    ...nextSave,
    biographies: [...nextSave.biographies, biography],
    legends: [...nextSave.legends, legend],
  };

  // Build anti-exploit takeover candidates
  const built = buildTakeoverCandidates(nextSave, pcId, pack);
  nextSave = built.save;

  nextSave = {
    ...nextSave,
    phase: 'death_settlement',
    pendingRoll: null,
    combatState: undefined,
    passingYearsState: undefined,
    aftermathState: undefined,
    deathSettlementState: {
      deceasedId: pcId,
      cause,
      locationId: pc.locationId,
      year: nextSave.year,
      biographyId: biography.id,
      leftItems,
      candidates: built.candidates,
    },
  };

  nextSave = appendEventLog(nextSave, {
    type: 'character_died',
    actorId: pcId,
    locationId: pc.locationId,
    summary: `第 ${biography.generation} 世【${pc.name}】殁于${loc.name}（${cause}，享年 ${age} 岁）`,
    payload: { cause, age, biographyId: biography.id, traceId: trace.id },
  });
  nextSave = appendNarrative(nextSave, 'event', `【一世落幕】${biography.summary}`);

  return nextSave;
}

export function chooseTakeover(
  save: WorldSave,
  candidateId: string,
): WorldSave {
  if (save.phase !== 'death_settlement' || !save.deathSettlementState) {
    throw new Error('当前不在死亡结算阶段，无法接替。');
  }
  const ds = save.deathSettlementState;
  const candMeta = ds.candidates.find((c) => c.characterId === candidateId);
  const cand = save.characters[candidateId];
  const deceased = save.characters[ds.deceasedId];
  if (!candMeta || !cand || !deceased) {
    throw new Error(`无效的接替候选人：${candidateId}`);
  }

  const nextGen = save.generation + 1;
  const carriedFate = Math.min(BASELINE.takeoverFateCap, Math.max(1, deceased.fatePoints));
  const trace = save.traces.find((t) => t.ownerCharacterId === ds.deceasedId);
  const legacyHook = save.legacyHooks.find(
    (h) => h.deceasedId === ds.deceasedId && !h.accepted && !h.dismissed,
  );

  const successor: Character = {
    ...cand,
    locationId: ds.locationId,
    isPlayerControlled: true,
    generation: nextGen,
    fatePoints: Math.min(BASELINE.maxFatePoints, carriedFate),
    backgroundCard: {
      title: `接替者 · ${SOCIAL_CLASS_LABELS[cand.socialClass]}${cand.occupation}`,
      originSummary: `原为${cand.occupation}（与前人${deceased.name}关系：${candMeta.relationLabel}），于${save.year}年目睹其身故。`,
      childhoodHighlights: cand.trouble ? [`自带隐患：${cand.trouble.summary}`] : ['平素安分谋生'],
      closeNpcIds: cand.relationships.map((r) => r.targetId).slice(0, 3),
      starterNote: cand.trouble ? `背负麻烦：${cand.trouble.summary}` : '身家清白，自此续写江湖行迹。',
    },
  };

  let nextSave: WorldSave = {
    ...save,
    generation: nextGen,
    activeCharacterId: successor.id,
    phase: 'aftermath',
    pendingRoll: null,
    deathSettlementState: undefined,
    characters: {
      ...save.characters,
      [successor.id]: successor,
    },
    aftermathState: {
      deceasedId: deceased.id,
      deceasedName: deceased.name,
      traceId: trace?.id ?? '',
      locationId: ds.locationId,
      legacyHook,
      resolved: false,
    },
  };

  const troubleLine = successor.trouble ? `（切记此身原有麻烦：${successor.trouble.summary}）` : '';
  nextSave = appendEventLog(nextSave, {
    type: 'takeover_chosen',
    actorId: successor.id,
    locationId: ds.locationId,
    summary: `第 ${nextGen} 世接替【${successor.name}】（${candMeta.relationLabel}，继承命运点 ${successor.fatePoints}）`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `【第 ${nextGen} 世 · 接替】镜头转向「${successor.name}」（${successor.occupation}）。你站在${deceased.name}身故之处，须先决断如何料理后事。${troubleLine}`,
  );

  return nextSave;
}

export function performAftermathAction(
  save: WorldSave,
  verb: 'bury' | 'loot' | 'report' | 'accept_legacy' | 'leave',
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'aftermath' || !save.aftermathState) {
    throw new Error('当前不在后事处理阶段。');
  }
  const af = save.aftermathState;
  let nextSave = save;

  if (verb === 'bury' && af.traceId) {
    nextSave = interactWithTrace(nextSave, af.traceId, 'bury');
    nextSave = { ...nextSave, aftermathState: { ...af, resolved: true } };
    return nextSave;
  }

  if (verb === 'loot' && af.traceId) {
    nextSave = interactWithTrace(nextSave, af.traceId, 'loot');
    nextSave = { ...nextSave, aftermathState: { ...af, resolved: true } };
    return nextSave;
  }

  if (verb === 'report') {
    const pc = nextSave.characters[nextSave.activeCharacterId];
    const fAlloc = allocateId(nextSave, 'fact');
    nextSave = fAlloc.save;
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: { ...pc, reputation: Math.min(BASELINE.reputationMax, pc.reputation + 3) },
      },
      facts: [
        ...nextSave.facts,
        {
          id: fAlloc.id,
          year: nextSave.year,
          season: nextSave.season,
          locationId: af.locationId,
          involvedNpcIds: [pc.id, af.deceasedId],
          tags: ['report_death'],
          summary: `${pc.name}将${af.deceasedName}身故一事报知官府与乡邻。`,
          weight: 1,
        },
      ],
      aftermathState: { ...af, resolved: true },
    };
    nextSave = appendNarrative(nextSave, 'narration', `你赶去报知了官府与乡邻，录了口供（名声 +3）。`);
    return nextSave;
  }

  if (verb === 'accept_legacy' && af.legacyHook) {
    nextSave = acceptLegacyHookAsQuest(nextSave, af.legacyHook.id, pack);
    nextSave = {
      ...nextSave,
      aftermathState: { ...af, legacyHook: undefined, resolved: true },
    };
    return nextSave;
  }

  // verb === 'leave' -> enter adult free play
  return {
    ...nextSave,
    phase: 'adult',
    aftermathState: undefined,
  };
}

export function chooseReincarnate(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'death_settlement' || !save.deathSettlementState) {
    throw new Error('当前不在死亡结算阶段，无法投胎。');
  }
  const ds = save.deathSettlementState;
  const deceased = save.characters[ds.deceasedId];

  const [jumpYears, r1] = nextInt(
    save.rngState,
    BASELINE.reincarnateJumpMin,
    BASELINE.reincarnateJumpMax,
  );
  let nextSave: WorldSave = { ...save, rngState: r1 };

  for (let i = 0; i < jumpYears; i++) {
    nextSave = runYearlyWorldTick(nextSave, pack).save;
  }

  const carriedFate = Math.min(
    BASELINE.reincarnateFateCap,
    Math.max(1, deceased?.fatePoints ?? 1),
  );

  nextSave = appendNarrative(
    nextSave,
    'system',
    `转眼又过 ${jumpYears} 载（时至 ${nextSave.year} 年），旧人坟头草已青，新的命途在同一片天地间再度萌芽。`,
  );

  return spawnNewborn(nextSave, pack, {
    isReincarnation: true,
    predecessorId: ds.deceasedId,
    carriedFatePoints: carriedFate,
  });
}

export function getDriftedLegendText(
  legend: LegendEntry,
  currentYear: number,
  pack: EraPack,
): string {
  const elapsed = currentYear - legend.year;
  if (elapsed < 15 || pack.styleGuide.legendDriftTemplates.length === 0) {
    return legend.originalText;
  }
  const idx = hashSeed(legend.id) % pack.styleGuide.legendDriftTemplates.length;
  const tpl = pack.styleGuide.legendDriftTemplates[idx];
  return tpl.replace('{text}', legend.originalText);
}
