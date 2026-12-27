import type { Character, Wish } from '@/types/character';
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
  RELATIONSHIP_TYPE_LABELS,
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
  const reverseRel = deceased.relationships.find((r) => r.targetId === candidate.id);
  const rel = candidate.relationships.find((r) => r.targetId === deceased.id);
  if (!reverseRel && !rel) return { label: '同地路人', isDeepBond: false, sortBonus: 0 };

  const invertAsymmetric: Record<string, string> = {
    parent: 'child',
    child: 'parent',
    mentor: 'apprentice',
    apprentice: 'mentor',
  };
  const roleType = reverseRel ? reverseRel.type : (invertAsymmetric[rel!.type] ?? rel!.type);
  const affinity = rel?.affinity ?? reverseRel!.affinity;

  const isLegacyBond = ['spouse', 'sworn', 'apprentice', 'mentor'].includes(roleType);
  const isFamily = ['parent', 'child', 'sibling', 'spouse'].includes(roleType);
  const isDeepBond = isFamily || isLegacyBond || affinity >= 60;
  const sortBonus =
    roleType === 'spouse'
      ? 115
      : roleType === 'sworn' || roleType === 'apprentice'
        ? 108
        : isFamily
          ? 100
          : roleType === 'mentor'
            ? 90
            : affinity >= 50
              ? 60
              : 25;
  return {
    label: `${RELATIONSHIP_TYPE_LABELS[roleType] ?? '相识'}（好感 ${affinity}）`,
    isDeepBond,
    sortBonus,
  };
}

export function buildTakeoverCandidates(
  save: WorldSave,
  deceasedId: string,
  pack: EraPack,
  opts?: { isRetirement?: boolean },
): { save: WorldSave; candidates: TakeoverCandidate[] } {
  const deceased = save.characters[deceasedId];
  if (!deceased) return { save, candidates: [] };

  const distances = computeLocationDistances(save, deceased.locationId);
  const deceasedPower = SOCIAL_CLASS_POWER[deceased.socialClass];
  let nextSave = save;

  const eligible: Array<{ cand: TakeoverCandidate; score: number }> = [];

  for (const ch of Object.values(nextSave.characters)) {
    if (ch.id === deceasedId || ch.status !== 'alive' || ch.depth !== 'full' || ch.retired) continue;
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

    // Anti-exploit #2: Stronger or noticeably wealthier NPC must carry an explicit trouble (applied only if chosen)
    let troubleWarning = ch.trouble?.summary;
    let assignedTrouble: Character['trouble'];
    if (!troubleWarning && (powerTier > deceasedPower || ch.money > deceased.money + 120)) {
      assignedTrouble = {
        kind: 'debt',
        summary: '家业背后暗藏官司与旧债（180 钱），接手即须面对债主与对头。',
        amount: 180,
      };
      troubleWarning = assignedTrouble.summary;
    }

    const powerPenalty = relInfo.isDeepBond ? 0 : Math.abs(powerTier - deceasedPower) * 4;
    const score = relInfo.sortBonus - d * 18 - powerPenalty;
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
        assignedTrouble,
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
      relationLabel: opts?.isRetirement ? '邻近热心路人' : '撞见尸首的过路人',
      isDiscoverer: true,
      powerTier: SOCIAL_CLASS_POWER[discoverer.socialClass],
    });
    spawned++;
  }

  return { save: nextSave, candidates: picked };
}

/**
 * Pure deterministic death verdict (epithet + two-sentence eulogy) from a protagonist's life deeds.
 */
export function generateDeathVerdict(
  pc: Character,
  cause: string,
  age: number,
  wishCompleted: boolean,
  locName: string,
  questCount: number,
): { epithet: string; eulogy: string } {
  const shortLoc = locName.replace(/[城县镇村郡府]$/, '').slice(0, 2) || '此地';
  let epithet = `${shortLoc}寒士`;
  if (pc.reputation >= 45 && wishCompleted) {
    epithet = `${shortLoc}大侠`;
  } else if (pc.reputation >= 25) {
    epithet = `${shortLoc}义士`;
  } else if (pc.reputation <= -30) {
    epithet = '绿林枭客';
  } else if (pc.reputation <= -15) {
    epithet = '乱世逐利客';
  } else if (age >= 70) {
    epithet = wishCompleted ? '期颐完人' : '桑榆老客';
  } else if (wishCompleted && pc.money >= 300) {
    epithet = `${shortLoc}陶朱`;
  } else if (wishCompleted) {
    epithet = '得偿夙愿人';
  } else if (/战|斗|伤|刺|匪|兽/.test(cause)) {
    epithet = '孤勇未竟人';
  } else if (questCount >= 3) {
    epithet = '四方奔走客';
  } else {
    epithet = '人间过客';
  }

  const line1 =
    pc.reputation >= 25
      ? `一生以${pc.occupation}行于世间，仗义疏财，${locName}内外多念其名。`
      : pc.reputation <= -15
        ? `半生混迹灰途、行事不拘常法，令人敬畏亦招来诸多是非。`
        : `以${pc.occupation}安身立命，于尘世浮沉间历经 ${age} 载寒暑。`;

  const line2 = wishCompleted
    ? `生前已了「${pc.wish?.title ?? '平生所愿'}」，临终无憾而去，旧事留予后人评说。`
    : pc.wish
      ? `纵因「${cause}」骤然落幕、尚余「${pc.wish.title}」未竟，此身行迹犹存江湖。`
      : `终因「${cause}」辞世于${locName}，一捧黄土外，余音仍在乡野流传。`;

  return {
    epithet,
    eulogy: `${line1}${line2}`,
  };
}

export const RETIREMENT_AGE = 55;
export const RETIREMENT_EARLY_WISH_AGE = 45;

export function canRetireCharacter(save: WorldSave): { eligible: boolean; reason?: string } {
  if (save.phase !== 'adult') {
    return { eligible: false, reason: '须在成年自由态下归隐传火。' };
  }
  if (save.pendingRoll !== null) {
    return { eligible: false, reason: '请先确认当前待决掷骰。' };
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') {
    return { eligible: false, reason: '找不到健在的主角。' };
  }
  const age = Math.max(0, save.year - pc.birthYear);
  if (age >= RETIREMENT_AGE) {
    return { eligible: true, reason: `年届 ${age} 岁，可金盆洗手、归隐传火。` };
  }
  if (pc.wish?.completed && age >= RETIREMENT_EARLY_WISH_AGE) {
    return { eligible: true, reason: `已成夙愿且年届 ${age} 岁，可功成归隐。` };
  }
  return {
    eligible: false,
    reason: pc.wish?.completed
      ? `已了却心愿，满 ${RETIREMENT_EARLY_WISH_AGE} 岁即可归隐（尚差 ${RETIREMENT_EARLY_WISH_AGE - age} 年）。`
      : `满 ${RETIREMENT_AGE} 岁（或达成心愿后满 ${RETIREMENT_EARLY_WISH_AGE} 岁）即可归隐。`,
  };
}

export function generateRetirementVerdict(
  pc: Character,
  age: number,
  wishCompleted: boolean,
  locName: string,
): { epithet: string; eulogy: string } {
  const shortLoc = locName.replace(/[城县镇村郡府]$/, '').slice(0, 2) || '此地';
  const epithet =
    pc.reputation >= 40 && wishCompleted
      ? `${shortLoc}归隐大侠`
      : pc.reputation >= 20
        ? `${shortLoc}耆宿`
        : pc.reputation <= -20
          ? '金盆洗手客'
          : wishCompleted
            ? '功成逸士'
            : '归山老客';
  const line1 = `于 ${age} 岁急流勇退，在${locName}金盆洗手，留一缕清风于市井江湖。`;
  const line2 = wishCompleted
    ? `生平已偿「${pc.wish?.title ?? '夙愿'}」，往后闭门课徒、静观世变，待后人上门话旧。`
    : `虽尚留些许尘缘未尽，然知进退、存火种，本人仍居于${locName}安享暮年。`;
  return { epithet, eulogy: `${line1}${line2}` };
}

/**
 * Wildermyth-inspired living retirement ("金盆洗手 · 归隐传火"):
 * Keeps the protagonist ALIVE as a retired legend residing at their estate/location so
 * future generations can visit them, hear past deeds, and learn their best skill.
 */
export function retireCharacter(
  save: WorldSave,
  pack: EraPack,
  opts?: { heirloomItemId?: string; partingWords?: string },
): WorldSave {
  const check = canRetireCharacter(save);
  if (!check.eligible) {
    throw new Error(check.reason ?? '当前条件尚不能归隐传火。');
  }
  const pcId = save.activeCharacterId;
  const pc = save.characters[pcId];
  let nextSave = save;
  const loc = nextSave.map.locations.find((l) => l.id === pc.locationId) ?? nextSave.map.locations[0];
  const age = Math.max(0, nextSave.year - pc.birthYear);
  const partingWords =
    (opts?.partingWords ?? '').trim().slice(0, 60) ||
    '江湖路远，莫贪一时虚名；常回来看看，老夫还有几手旧艺可教。';

  // Pick optional heirloom to seal into local estate cache (or leave as a relic trace if no estate exists)
  const chosenHeirloom =
    opts?.heirloomItemId ? pc.inventory.find((i) => i.id === opts.heirloomItemId) : undefined;
  if (chosenHeirloom && chosenHeirloom.category === 'quest') {
    throw new Error('委托任务物品不可作为传火遗泽封存。');
  }
  const remainingInventory = chosenHeirloom
    ? pc.inventory.filter((i) => i.id !== chosenHeirloom.id)
    : [...pc.inventory];

  const baseOcc = pc.occupation.replace(/^归隐前辈（原(.*)）$/, '$1');
  const retiredPc: Character = {
    ...pc,
    status: 'alive',
    isPlayerControlled: false,
    isKeyNpc: true,
    retired: true,
    retiredYear: nextSave.year,
    retiredLocationId: pc.locationId,
    retiredPartingWords: partingWords,
    retiredHeirloomName: chosenHeirloom?.name,
    inventory: remainingInventory,
    occupation: `归隐前辈（原${baseOcc}）`,
  };

  nextSave = {
    ...nextSave,
    characters: {
      ...nextSave.characters,
      [pcId]: retiredPc,
    },
  };

  // A living predecessor can offer unfinished business without creating a death record.
  const questConv = convertQuestsOnDeath(nextSave, pcId, pack, true);
  nextSave = questConv.save;

  // Seal heirloom + parting words into an intact local estate cache if one exists, otherwise spawn a relic trace
  const localEstateIdx = (nextSave.estates ?? []).findIndex(
    (e) => e.locationId === pc.locationId && e.status === 'intact' && !e.cache,
  );
  if (chosenHeirloom && localEstateIdx !== -1) {
    const nextEstates = [...(nextSave.estates ?? [])];
    nextEstates[localEstateIdx] = {
      ...nextEstates[localEstateIdx],
      cache: {
        items: [{ ...chosenHeirloom, originCharacterId: chosenHeirloom.originCharacterId ?? pcId }],
        message: partingWords,
        sealedByName: pc.name,
        sealedByCharacterId: pcId,
        sealedYear: nextSave.year,
      },
    };
    nextSave = { ...nextSave, estates: nextEstates };
  } else if (chosenHeirloom) {
    const [tx, r1] = nextInt(nextSave.rngState, 60, 320);
    const [ty, r2] = nextInt(r1, 90, 195);
    nextSave = { ...nextSave, rngState: r2 };
    const tAlloc = allocateId(nextSave, 'trace');
    nextSave = tAlloc.save;
    nextSave = {
      ...nextSave,
      traces: [
        ...nextSave.traces,
        {
          id: tAlloc.id,
          kind: 'relic',
          locationId: pc.locationId,
          x: tx,
          y: ty,
          ownerCharacterId: pcId,
          ownerName: `${pc.name}·遗泽`,
          createdYear: nextSave.year,
          items: [{ ...chosenHeirloom, originCharacterId: chosenHeirloom.originCharacterId ?? pcId }],
          inspected: false,
          looted: false,
          description: `${nextSave.year}年，【${pc.name}】归隐传火时留下的「${chosenHeirloom.name}」，附言：“${partingWords}”`,
        },
      ],
    };
  }

  // Generate Biography + LegendEntry
  const highlights = nextSave.eventLog
    .filter((e) => e.actorId === pcId)
    .slice(-8)
    .map((e) => `${e.year}年：${e.summary}`);
  const verdict = generateRetirementVerdict(pc, age, Boolean(pc.wish?.completed), loc.name);

  const bioAlloc = allocateId(nextSave, 'bio');
  nextSave = bioAlloc.save;
  const biography: Biography = {
    id: bioAlloc.id,
    generation: pc.generation ?? nextSave.generation,
    characterId: pcId,
    name: pc.name,
    birthYear: pc.birthYear,
    deathYear: nextSave.year,
    deathCause: '功成归隐',
    deathLocationName: loc.name,
    backgroundTitle: pc.backgroundCard?.title ?? `${SOCIAL_CLASS_LABELS[pc.socialClass]}出身`,
    wishTitle: pc.wish?.title,
    wishCompleted: Boolean(pc.wish?.completed),
    epithet: verdict.epithet,
    eulogy: verdict.eulogy,
    retired: true,
    summary: `第 ${pc.generation ?? nextSave.generation} 世【${pc.name}】，${pc.birthYear}年生，于 ${nextSave.year} 年（${age} 岁）在${loc.name}金盆洗手归隐传火。临别留语：“${partingWords}”${chosenHeirloom ? `，并托付传家物「${chosenHeirloom.name}」。` : '。'}`,
    highlights,
  };

  const legAlloc = allocateId(nextSave, 'leg');
  nextSave = legAlloc.save;
  const legend: LegendEntry = {
    id: legAlloc.id,
    year: nextSave.year,
    locationId: pc.locationId,
    subjectCharacterId: pcId,
    title: `${pc.name}归隐传火`,
    originalText: `${nextSave.year}年，${pc.name}（${age}岁）在${loc.name}金盆洗手归隐，后世犹闻其居于当地安度晚年。`,
    tags: ['retirement', 'biography'],
  };

  const fAlloc = allocateId(nextSave, 'fact');
  nextSave = fAlloc.save;
  const fact: WorldFact = {
    id: fAlloc.id,
    year: nextSave.year,
    season: nextSave.season,
    locationId: pc.locationId,
    involvedNpcIds: [pcId],
    tags: ['retirement', 'legacy'],
    summary: `${pc.name}于${loc.name}金盆洗手归隐传火（${age}岁），仍健在当地。`,
    weight: 3,
  };

  nextSave = {
    ...nextSave,
    biographies: [...nextSave.biographies, biography],
    legends: [...nextSave.legends, legend],
    facts: [...nextSave.facts, fact],
  };

  const built = buildTakeoverCandidates(nextSave, pcId, pack, { isRetirement: true });
  nextSave = {
    ...built.save,
    phase: 'death_settlement',
    pendingRoll: null,
    lastResolvedRoll: undefined,
    combatState: undefined,
    passingYearsState: undefined,
    passingYearsPrompt: undefined,
    pendingWishChoices: undefined,
    activeTroubleCrisis: undefined,
    aftermathState: undefined,
    pinnedQuestOffer: undefined,
    knownSecretNpcIds: undefined,
    companionNpcId: undefined,
    clocks: [],
    deathSettlementState: {
      deceasedId: pcId,
      cause: '功成归隐',
      locationId: pc.locationId,
      year: nextSave.year,
      biographyId: biography.id,
      leftItems: chosenHeirloom ? [chosenHeirloom] : [],
      candidates: built.candidates,
      isRetirement: true,
    },
  };

  nextSave = appendEventLog(nextSave, {
    type: 'character_retired',
    actorId: pcId,
    locationId: pc.locationId,
    summary: `第 ${biography.generation} 世【${pc.name}】于${loc.name}归隐传火（${age}岁）`,
    payload: { age, biographyId: biography.id, heirloom: chosenHeirloom?.name },
  });
  return appendNarrative(nextSave, 'event', `【归隐传火】${biography.summary}`);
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

  // Check if close kin or close friend (age >= 14) is at same location to auto-erect a grave
  const localKin = Object.values(nextSave.characters).find(
    (c) =>
      c.id !== pcId &&
      c.status === 'alive' &&
      c.locationId === pc.locationId &&
      nextSave.year - c.birthYear >= 14 &&
      c.relationships.some(
        (r) =>
          r.targetId === pcId &&
          (['parent', 'child', 'sibling', 'spouse', 'sworn', 'mentor', 'apprentice'].includes(r.type) ||
            r.affinity >= 55),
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

  const questCount = nextSave.eventLog.filter(
    (e) => e.actorId === pcId && e.type === 'quest_completed',
  ).length;
  const verdict = generateDeathVerdict(
    pc,
    cause,
    age,
    Boolean(pc.wish?.completed),
    loc.name,
    questCount,
  );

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
    epithet: verdict.epithet,
    eulogy: verdict.eulogy,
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
    lastResolvedRoll: undefined,
    combatState: undefined,
    passingYearsState: undefined,
    passingYearsPrompt: undefined,
    pendingWishChoices: undefined,
    activeTroubleCrisis: undefined,
    aftermathState: undefined,
    pinnedQuestOffer: undefined,
    knownSecretNpcIds: undefined,
    companionNpcId: undefined,
    clocks: [],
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

function takeoverWishes(save: WorldSave, previous: Character, candidate: Character, pack?: EraPack) {
  let nextSave = save;
  const choices: Wish[] = [];
  const add = (wish: Omit<Wish, 'id' | 'completed'>) => {
    const alloc = allocateId(nextSave, 'wish');
    nextSave = alloc.save;
    choices.push({ ...wish, id: alloc.id, completed: false });
  };
  const oldWish = previous.wish;
  if (oldWish?.kind === 'find_kin' && !oldWish.completed && oldWish.search) {
    add({
      ...oldWish,
      title: `续寻亲人 · ${oldWish.search.name}`,
      description: `接过${previous.name}的线索，继续查访${oldWish.search.name}的下落。`,
    });
  }

  // Pick goals native to this era. A prosperous successor should still have something to earn.
  const first = ['merchant', 'peasant', 'destitute'].includes(candidate.socialClass) ? 'wealth' : 'renown';
  const templates = pack?.wishTemplates ?? [];
  const personal = templates.filter(t => t.kind !== 'find_kin' && !t.triggerFlag);
  for (const tpl of [...templates.filter(t => t.kind === first), ...personal, ...templates]) {
    if (choices.length === 3) break;
    if (tpl.kind === 'find_kin' || choices.some(w => w.kind === tpl.kind)) continue;
    if (tpl.kind === 'wealth' && candidate.money >= (tpl.targetAmount ?? 350)) continue;
    if (tpl.kind === 'renown' && candidate.reputation >= (tpl.targetAmount ?? 30)) continue;
    add({ title: tpl.title, description: tpl.description, kind: tpl.kind, targetAmount: tpl.targetAmount });
  }
  if (choices.length < 2 && !choices.some(w => w.kind === 'wealth')) {
    const targetAmount = Math.max(350, candidate.money + 150);
    add({ kind: 'wealth', title: '攒下安家钱', description: `凭一身本领攒够 ${targetAmount} 钱，安顿家业。`, targetAmount });
  }
  if (choices.length < 2) {
    add({ kind: 'renown', title: '立足乡里', description: '解人之困，让名声达到 30。', targetAmount: 30 });
  }
  return { save: nextSave, choices };
}

export function chooseTakeover(
  save: WorldSave,
  candidateId: string,
  pack?: EraPack,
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
  const trace = [...save.traces]
    .reverse()
    .find(
      (t) =>
        t.ownerCharacterId === ds.deceasedId &&
        (t.kind === 'corpse' || t.kind === 'grave'),
    );
  const legacyHook = save.legacyHooks.find(
    (h) => h.deceasedId === ds.deceasedId && !h.accepted && !h.dismissed,
  );

  const wishes = takeoverWishes(save, deceased, cand, pack);
  const effectiveTrouble = cand.trouble ?? candMeta.assignedTrouble;
  const successor: Character = {
    ...cand,
    retired: undefined,
    retiredYear: undefined,
    retiredLocationId: undefined,
    retiredPartingWords: undefined,
    retiredHeirloomName: undefined,
    locationId: ds.locationId,
    isPlayerControlled: true,
    generation: nextGen,
    fatePoints: Math.min(BASELINE.maxFatePoints, carriedFate),
    wish: wishes.choices[0],
    goal: wishes.choices[0].title,
    trouble: effectiveTrouble,
    backgroundCard: {
      title: `接替者 · ${SOCIAL_CLASS_LABELS[cand.socialClass]}${cand.occupation}`,
      originSummary: ds.isRetirement
        ? `原为${cand.occupation}（与前人${deceased.name}关系：${candMeta.relationLabel}），于${save.year}年接过归隐前辈衣钵。`
        : `原为${cand.occupation}（与前人${deceased.name}关系：${candMeta.relationLabel}），于${save.year}年目睹其身故。`,
      childhoodHighlights: effectiveTrouble ? [`自带隐患：${effectiveTrouble.summary}`] : ['平素安分谋生'],
      closeNpcIds: cand.relationships.map((r) => r.targetId).slice(0, 3),
      starterNote: effectiveTrouble ? `背负麻烦：${effectiveTrouble.summary}` : '身家清白，自此续写江湖行迹。',
    },
  };

  const nextPhase = ds.isRetirement && !legacyHook ? 'adult' : 'aftermath';
  let nextSave: WorldSave = {
    ...wishes.save,
    generation: nextGen,
    activeCharacterId: successor.id,
    phase: nextPhase,
    pendingRoll: null,
    lastResolvedRoll: undefined,
    passingYearsPrompt: undefined,
    pendingWishChoices: wishes.choices,
    activeTroubleCrisis: undefined,
    knownSecretNpcIds: undefined,
    deathSettlementState: undefined,
    clocks: [],
    characters: {
      ...save.characters,
      [successor.id]: successor,
    },
    aftermathState: nextPhase === 'adult'
      ? undefined
      : {
          deceasedId: deceased.id,
          deceasedName: deceased.name,
          isRetirement: ds.isRetirement,
          traceId: ds.isRetirement ? '' : (trace?.id ?? ''),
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
    ds.isRetirement
      ? `【第 ${nextGen} 世 · 传火接棒】镜头转向「${successor.name}」（${successor.occupation}）。前辈${deceased.name}已在本地归隐安居，往后仍可前往拜访请教旧艺。${troubleLine}`
      : `【第 ${nextGen} 世 · 接替】镜头转向「${successor.name}」（${successor.occupation}）。你站在${deceased.name}身故之处，须先决断如何料理后事。${troubleLine}`,
  );

  return nextSave;
}

export function performAftermathAction(
  save: WorldSave,
  verb: 'bury' | 'loot' | 'report' | 'accept_legacy' | 'leave',
  pack: EraPack,
  hookId?: string,
): WorldSave {
  if (save.phase !== 'aftermath' || !save.aftermathState) {
    throw new Error('当前不在后事处理阶段。');
  }
  const af = save.aftermathState;
  if (af.isRetirement && verb !== 'accept_legacy' && verb !== 'leave') {
    throw new Error('前辈仍健在，请选择接手委托或辞行。');
  }
  let nextSave = save;

  if (verb === 'bury') {
    if (!af.traceId) return appendNarrative(nextSave, 'system', '此处未见可安葬的遗骸。');
    nextSave = interactWithTrace(nextSave, af.traceId, 'bury');
    nextSave = { ...nextSave, aftermathState: { ...af, resolved: true } };
    return nextSave;
  }

  if (verb === 'loot') {
    if (!af.traceId) return appendNarrative(nextSave, 'system', '此处未见可检视的遗物。');
    nextSave = interactWithTrace(nextSave, af.traceId, 'loot');
    nextSave = { ...nextSave, aftermathState: { ...af, resolved: true } };
    return nextSave;
  }

  if (verb === 'report') {
    if (af.reported) {
      return appendNarrative(nextSave, 'system', '此事已报知官府与乡邻，无需重复奔走。');
    }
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
      aftermathState: { ...af, resolved: true, reported: true },
    };
    nextSave = appendNarrative(nextSave, 'narration', `你赶去报知了官府与乡邻，录了口供（名声 +3）。`);
    return nextSave;
  }

  if (verb === 'accept_legacy') {
    const selectedId = hookId ?? af.legacyHook?.id;
    const available = nextSave.legacyHooks.filter(h => h.deceasedId === af.deceasedId && !h.accepted && !h.dismissed);
    const selected = available.find(h => h.id === selectedId);
    if (!selected) return appendNarrative(nextSave, 'system', '这桩委托已不在待接之列。');
    nextSave = acceptLegacyHookAsQuest(nextSave, selected.id, pack);
    nextSave = {
      ...nextSave,
      aftermathState: { ...af, legacyHook: available.find(h => h.id !== selected.id), resolved: true },
    };
    return nextSave;
  }

  if (verb === 'leave') {
    return {
      ...nextSave,
      phase: 'adult',
      aftermathState: undefined,
      legacyHooks: nextSave.legacyHooks.map(h =>
        h.deceasedId === af.deceasedId && !h.accepted ? { ...h, dismissed: true } : h,
      ),
    };
  }

  return nextSave;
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
    ds.isRetirement
      ? `转眼又过 ${jumpYears} 载（时至 ${nextSave.year} 年），前辈已归隐多年，新的命途在同一片天地间再度萌芽。`
      : `转眼又过 ${jumpYears} 载（时至 ${nextSave.year} 年），旧人坟头草已青，新的命途在同一片天地间再度萌芽。`,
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
  return tpl.replace('{text}', () => legend.originalText);
}
