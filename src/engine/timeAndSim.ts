import type { Character, SkillKey } from '@/types/character';
import type { EraPack } from '@/types/era';
import type {
  PassingYearsState,
  Season,
  WorldDomain,
  WorldFact,
  WorldSave,
} from '@/types/world';
import { resetClockByKind, syncSystemClocks, tickClocksOnSetback } from './clocks';
import { shiftGroupClout } from './codexEngine';
import {
  BASELINE,
  annualTradeIncome,
  computeLongevityDc,
  computeMaxHp,
  computeNearDeathDc,
  SKILL_LABELS,
  SOCIAL_CLASS_POWER,
} from './constants';
import { evaluateD20Tier, resolvePendingRoll, startSkillCheck } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { rollOraclePrompt } from './oracleEngine';
import { nextFloat, nextInt, pickOne } from './prng';
import { advanceRegionalDevelopments } from './regionalDevelopments';
import { evaluateStoryteller, recordStorytellerOutcome } from './storyteller';
import { rollAdultWorldDice } from './worldDice';
import { createGeneratedNpc, promoteMinorCharacterToAdult } from './worldGen';

export function seasonFromDay(dayOfYear: number): Season {
  if (dayOfYear <= 90) return 'spring';
  if (dayOfYear <= 180) return 'summer';
  if (dayOfYear <= 270) return 'autumn';
  return 'winter';
}

export function getCharacterAge(character: Character, currentYear: number): number {
  return Math.max(0, currentYear - character.birthYear);
}

export function recordSkillExperience(
  save: WorldSave,
  actorId: string,
  skill: SkillKey,
  amount = 1,
): WorldSave {
  const actor = save.characters[actorId];
  if (!actor || actor.status !== 'alive') return save;

  const currentRank = actor.skills[skill];
  if (currentRank >= BASELINE.skillMax) return save;

  const nextExp = (actor.skillProgress[skill] ?? 0) + amount;
  if (nextExp < BASELINE.skillExpPerRank) {
    return {
      ...save,
      characters: {
        ...save.characters,
        [actorId]: {
          ...actor,
          skillProgress: {
            ...actor.skillProgress,
            [skill]: nextExp,
          },
        },
      },
    };
  }

  const newRank = Math.min(BASELINE.skillMax, currentRank + 1);
  const remainder = nextExp - BASELINE.skillExpPerRank;
  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [actorId]: {
        ...actor,
        skills: {
          ...actor.skills,
          [skill]: newRank,
        },
        skillProgress: {
          ...actor.skillProgress,
          [skill]: newRank >= BASELINE.skillMax ? 0 : remainder,
        },
      },
    },
  };

  nextSave = appendEventLog(nextSave, {
    type: 'skill_improved',
    actorId,
    locationId: actor.locationId,
    summary: `【${actor.name}】的「${SKILL_LABELS[skill]}」历练有成，提升至 +${newRank}`,
    payload: { skill, newRank },
  });
  if (actor.isPlayerControlled) {
    nextSave = appendNarrative(
      nextSave,
      'system',
      `经此历练，你的「${SKILL_LABELS[skill]}」更进一步（当前 +${newRank}）。`,
    );
  }
  return nextSave;
}

export function runYearlyWorldTick(
  save: WorldSave,
  pack: EraPack,
): { save: WorldSave; yearlySummaries: string[] } {
  const nextYear = save.year + 1;
  let nextSave: WorldSave = {
    ...save,
    year: nextYear,
  };
  let r = nextSave.rngState;
  const yearlySummaries: string[] = [];
  const updatedChars: Record<string, Character> = { ...nextSave.characters };
  const newFacts: WorldFact[] = [];
  const settlements = nextSave.map.locations.filter((l) => l.kind !== 'wilderness');

  // 1. Aging, elderly decay, and NPC natural death
  const aliveIds = Object.keys(updatedChars).filter((id) => updatedChars[id].status === 'alive');
  for (const id of aliveIds) {
    const ch = updatedChars[id];
    const age = nextYear - ch.birthYear;

    // Promote childhood characters to an adult occupation upon reaching adulthood
    // (skip the active PC only during infancy, where finalizeAdulthood handles their graduation)
    if (
      (save.phase !== 'infancy' || !ch.isPlayerControlled) &&
      ch.occupation === '幼童' &&
      age >= BASELINE.adulthoodAge
    ) {
      const grad = promoteMinorCharacterToAdult(ch, pack, r, nextSave.eventLog);
      r = grad.rng;
      updatedChars[id] = grad.character;
    }

    const agedCh = updatedChars[id];
    if (age >= BASELINE.elderlyAge && (age - BASELINE.elderlyAge) % BASELINE.elderlyDecayInterval === 0) {
      const nextPhys = Math.max(BASELINE.attrMin, agedCh.attributes.physique - 1);
      const nextMaxHp = computeMaxHp(nextPhys, agedCh.conditions);
      updatedChars[id] = {
        ...agedCh,
        attributes: { ...agedCh.attributes, physique: nextPhys },
        maxHp: nextMaxHp,
        hp: Math.min(agedCh.hp, nextMaxHp),
      };
      if (agedCh.isPlayerControlled) {
        yearlySummaries.push(`年届 ${age} 岁，你感到筋骨渐衰（体魄 ${nextPhys}，健康上限 ${nextMaxHp}）。`);
      }
    }

    // NPC natural longevity check (active PC longevity check is handled interactively via pendingRoll)
    if (!ch.isPlayerControlled && age >= BASELINE.elderlyAge) {
      const latest = updatedChars[id];
      const dc = computeLongevityDc(age);
      const [raw, r1] = nextInt(r, 1, 20);
      r = r1;
      const tier = evaluateD20Tier(raw, raw + latest.attributes.physique, dc);
      if (tier === 'failure' || tier === 'crit_failure') {
        updatedChars[id] = {
          ...latest,
          status: 'dead',
          hp: 0,
          deathInfo: {
            year: nextYear,
            locationId: latest.locationId,
            cause: '寿终正寝',
          },
        };
        const pc = updatedChars[nextSave.activeCharacterId];
        const isRelated = pc?.relationships.some((rel) => rel.targetId === id);
        if (isRelated || latest.retired) {
          yearlySummaries.push(
            latest.retired
              ? `前世归隐传奇【${latest.name}】于 ${nextYear} 年寿终正寝，享年 ${age} 岁。`
              : `故人【${latest.name}】于 ${nextYear} 年寿终正寝，享年 ${age} 岁。`,
          );
        }
        const factAlloc = allocateId({ ...nextSave, rngState: r }, 'fact');
        nextSave = factAlloc.save;
        const displayOcc = latest.occupation.replace(/^归隐前辈（原(.*)）$/, '$1');
        newFacts.push({
          id: factAlloc.id,
          year: nextYear,
          season: nextSave.season,
          locationId: latest.locationId,
          involvedNpcIds: [id],
          tags: latest.retired ? ['death', 'natural', 'legacy'] : ['death', 'natural'],
          summary: latest.retired
            ? `归隐传奇${latest.name}（原${displayOcc}）寿终正寝，享年 ${age} 岁。`
            : `${latest.name}（${displayOcc}）寿终正寝。`,
          weight: latest.retired ? 3 : 1,
        });
        if (latest.retired) {
          const [tx, rt1] = nextInt(r, 60, 320);
          const [ty, rt2] = nextInt(rt1, 90, 195);
          r = rt2;
          const trAlloc = allocateId({ ...nextSave, rngState: r }, 'trace');
          nextSave = trAlloc.save;
          const legAlloc = allocateId(nextSave, 'leg');
          nextSave = legAlloc.save;
          const locName = nextSave.map.locations.find((l) => l.id === latest.locationId)?.name ?? '当地';
          nextSave = {
            ...nextSave,
            traces: [
              ...nextSave.traces,
              {
                id: trAlloc.id,
                kind: 'grave',
                locationId: latest.locationId,
                x: tx,
                y: ty,
                ownerCharacterId: latest.id,
                ownerName: latest.name,
                createdYear: nextYear,
                items: [...latest.inventory],
                inspected: false,
                looted: latest.inventory.length === 0,
                description: `${nextYear}年，归隐前辈${latest.name}在${locName}寿终正寝，乡邻为其立坟纪念。`,
              },
            ],
            legends: [
              ...nextSave.legends,
              {
                id: legAlloc.id,
                year: nextYear,
                locationId: latest.locationId,
                subjectCharacterId: latest.id,
                title: `${latest.name}安然辞世`,
                originalText: `${nextYear}年，归隐传奇${latest.name}于${locName}寿终正寝，享年 ${age} 岁。`,
                tags: ['death', 'legacy'],
              },
            ],
          };
          updatedChars[id] = { ...updatedChars[id], inventory: [] };
        }
      }
    }
  }

  // 2. Count living full NPCs (excluding player) for population homeostasis
  const countLivingCoreNpcs = () =>
    Object.values(updatedChars).filter(
      (c) => c.status === 'alive' && c.depth === 'full' && !c.isPlayerControlled,
    ).length;

  let livingCount = countLivingCoreNpcs();

  // 3. Controlled births among adult NPCs (age 22..38)
  if (livingCount <= BASELINE.maxLivingCoreNpcs) {
    const birthChance = livingCount > 45 ? 0.03 : 0.08;
    const fertile = Object.values(updatedChars).filter(
      (c) =>
        c.status === 'alive' &&
        c.depth === 'full' &&
        !c.isPlayerControlled &&
        c.gender === 'female' &&
        nextYear - c.birthYear >= 22 &&
        nextYear - c.birthYear <= 38 &&
        c.family.childIds.length < 2,
    );

    let birthsThisYear = 0;
    for (const parent of fertile) {
      if (birthsThisYear >= 3 || livingCount >= BASELINE.maxLivingCoreNpcs) break;
      const latestParentCheck = updatedChars[parent.id];
      if (!latestParentCheck || latestParentCheck.family.childIds.length >= 2) continue;
      const spouseCheckId = latestParentCheck.family.spouseId;
      const spouseCheck =
        spouseCheckId && updatedChars[spouseCheckId]?.status === 'alive'
          ? updatedChars[spouseCheckId]
          : undefined;
      if (spouseCheck && spouseCheck.family.childIds.length >= 2) continue;
      const [roll, r1] = nextFloat(r);
      r = r1;
      if (roll < birthChance) {
        const childAlloc = allocateId({ ...nextSave, rngState: r }, 'npc');
        nextSave = childAlloc.save;
        const surname = parent.name.slice(0, 1);
        const created = createGeneratedNpc(
          childAlloc.id,
          pack,
          nextYear,
          parent.locationId,
          r,
          { surname, age: 0, socialClass: parent.socialClass, depth: 'full' },
        );
        r = created.rng;
        const latestParent = updatedChars[parent.id];
        const spouseId = latestParent.family.spouseId;
        const spouse = spouseId && updatedChars[spouseId]?.status === 'alive' ? updatedChars[spouseId] : undefined;
        const existingSibIds = Array.from(
          new Set([...latestParent.family.childIds, ...(spouse?.family.childIds ?? [])]),
        );
        const childParentIds = spouse ? [parent.id, spouse.id] : [parent.id];
        const childRels: Character['relationships'] = [
          { targetId: parent.id, type: 'parent', affinity: 70 },
          ...(spouse ? [{ targetId: spouse.id, type: 'parent' as const, affinity: 70 }] : []),
          ...existingSibIds.map((sid) => ({ targetId: sid, type: 'sibling' as const, affinity: 60 })),
        ];
        const child: Character = {
          ...created.npc,
          occupation: '幼童',
          family: { parentIds: childParentIds, siblingIds: existingSibIds, childIds: [] },
          relationships: childRels,
        };
        updatedChars[child.id] = child;
        updatedChars[parent.id] = {
          ...latestParent,
          family: {
            ...latestParent.family,
            childIds: [...latestParent.family.childIds, child.id],
          },
          relationships: [
            ...latestParent.relationships,
            { targetId: child.id, type: 'child', affinity: 70 },
          ],
        };
        if (spouse) {
          updatedChars[spouse.id] = {
            ...spouse,
            family: {
              ...spouse.family,
              childIds: spouse.family.childIds.includes(child.id)
                ? spouse.family.childIds
                : [...spouse.family.childIds, child.id],
            },
            relationships: [
              ...spouse.relationships,
              { targetId: child.id, type: 'child', affinity: 70 },
            ],
          };
          if (spouse.isPlayerControlled) {
            yearlySummaries.push(
              `${nextYear}年，你的配偶${latestParent.name}为你诞下孩儿【${child.name}】。`,
            );
          }
        }
        for (const sid of existingSibIds) {
          const sib = updatedChars[sid];
          if (!sib) continue;
          updatedChars[sid] = {
            ...sib,
            family: {
              ...sib.family,
              siblingIds: sib.family.siblingIds.includes(child.id)
                ? sib.family.siblingIds
                : [...sib.family.siblingIds, child.id],
            },
            relationships: [
              ...sib.relationships,
              { targetId: child.id, type: 'sibling', affinity: 60 },
            ],
          };
        }
        birthsThisYear++;
        livingCount++;
      }
    }
  }

  // 4. Population floor homeostasis: migrate newcomers if living core NPCs < 28
  if (livingCount < BASELINE.minLivingCoreNpcs) {
    const target = BASELINE.minLivingCoreNpcs + 3;
    let migrated = 0;
    while (livingCount < target) {
      const [loc, r1] = pickOne(r, settlements);
      r = r1;
      const alloc = allocateId({ ...nextSave, rngState: r }, 'npc');
      nextSave = alloc.save;
      const created = createGeneratedNpc(alloc.id, pack, nextYear, loc.id, r, { depth: 'full' });
      r = created.rng;
      updatedChars[created.npc.id] = created.npc;
      livingCount++;
      migrated++;
    }
    if (migrated > 0) {
      yearlySummaries.push(`${nextYear}年有 ${migrated} 位外乡人迁入郡中落脚谋生。`);
    }
  }

  // 5. Lightweight yearly NPC social evolution (1~2 organic same-location ties per year)
  const adultNpcByLoc = new Map<string, Character[]>();
  for (const ch of Object.values(updatedChars)) {
    if (
      ch.status === 'alive' &&
      ch.depth === 'full' &&
      !ch.isPlayerControlled &&
      nextYear - ch.birthYear >= BASELINE.adulthoodAge
    ) {
      const list = adultNpcByLoc.get(ch.locationId) ?? [];
      list.push(ch);
      adultNpcByLoc.set(ch.locationId, list);
    }
  }
  const activeLocIds = Array.from(adultNpcByLoc.entries())
    .filter(([, list]) => list.length >= 2)
    .map(([locId]) => locId);

  const upsertNpcPairRel = (
    ch: Character,
    targetId: string,
    type: Character['relationships'][number]['type'],
    affinity: number,
  ): Character => {
    const exists = ch.relationships.some((rel) => rel.targetId === targetId);
    return {
      ...ch,
      relationships: exists
        ? ch.relationships.map((rel) => (rel.targetId === targetId ? { ...rel, type, affinity } : rel))
        : [...ch.relationships, { targetId, type, affinity }],
    };
  };

  if (activeLocIds.length > 0) {
    const [socialEventsCount, rCnt] = nextInt(r, 1, Math.min(2, activeLocIds.length));
    r = rCnt;
    const lockedTypes = new Set(['parent', 'child', 'sibling', 'spouse', 'sworn', 'mentor', 'apprentice', 'rival', 'creditor']);
    const locNameMap = new Map(nextSave.map.locations.map((l) => [l.id, l.name]));

    for (let evIdx = 0; evIdx < socialEventsCount; evIdx++) {
      let chosenLocId: string;
      [chosenLocId, r] = pickOne(r, activeLocIds);
      const locals = (adultNpcByLoc.get(chosenLocId) ?? []).map((c) => updatedChars[c.id]);
      if (locals.length < 2) continue;

      let aIdx: number;
      let bIdx: number;
      [aIdx, r] = nextInt(r, 0, locals.length - 1);
      [bIdx, r] = nextInt(r, 0, locals.length - 2);
      if (bIdx >= aIdx) bIdx++;

      const a = locals[aIdx];
      const b = locals[bIdx];
      if (!a || !b || a.id === b.id) continue;

      const existingRel =
        a.relationships.find((rel) => rel.targetId === b.id) ??
        b.relationships.find((rel) => rel.targetId === a.id);
      const isFamilyPair =
        a.family.spouseId === b.id ||
        a.family.parentIds.includes(b.id) ||
        a.family.childIds.includes(b.id) ||
        a.family.siblingIds.includes(b.id) ||
        b.family.spouseId === a.id ||
        b.family.parentIds.includes(a.id) ||
        b.family.childIds.includes(a.id) ||
        b.family.siblingIds.includes(a.id);
      if (isFamilyPair || (existingRel && lockedTypes.has(existingRel.type))) continue;

      const shareGroup = Boolean(
        a.groupIds?.length && b.groupIds?.length && a.groupIds.some((gid) => b.groupIds?.includes(gid)),
      );
      const shareTrait = a.traits.some((t) => b.traits.includes(t));
      const powerDiff = Math.abs(SOCIAL_CLASS_POWER[a.socialClass] - SOCIAL_CLASS_POWER[b.socialClass]);
      const [moodRoll, rMood] = nextFloat(r);
      r = rMood;

      const locLabel = locNameMap.get(chosenLocId) ?? '郡中';
      let relType: Character['relationships'][number]['type'];
      let nextAff: number;
      let factSummary: string;

      if (existingRel?.type === 'friend') {
        if (existingRel.affinity >= 55 && moodRoll < 0.65) {
          relType = 'sworn';
          nextAff = 78;
          factSummary = `${locLabel}的${a.name}与${b.name}多年相交莫逆，结为义亲。`;
        } else {
          // Existing friends gently warm up without duplicating "just became friends" facts or abruptly turning hostile
          const warmed = Math.min(75, existingRel.affinity + 8);
          updatedChars[a.id] = upsertNpcPairRel(a, b.id, 'friend', warmed);
          updatedChars[b.id] = upsertNpcPairRel(b, a.id, 'friend', warmed);
          continue;
        }
      } else if (shareGroup || shareTrait || (powerDiff <= 1 && moodRoll < 0.68)) {
        relType = 'friend';
        nextAff = 55;
        factSummary = `${locLabel}的${a.name}（${a.occupation}）与${b.name}（${b.occupation}）投缘相识，结为挚友。`;
      } else if (powerDiff >= 2 && moodRoll >= 0.45) {
        relType = 'creditor';
        nextAff = -35;
        factSummary = `${locLabel}的${a.name}与${b.name}因银钱租债起了纠葛，关系日渐紧张。`;
      } else {
        relType = 'rival';
        nextAff = -45;
        factSummary = `${locLabel}的${a.name}与${b.name}因营生利害生隙，渐成宿敌。`;
      }

      updatedChars[a.id] = upsertNpcPairRel(a, b.id, relType, nextAff);
      updatedChars[b.id] = upsertNpcPairRel(b, a.id, relType, nextAff);

      const factAlloc = allocateId({ ...nextSave, rngState: r }, 'fact');
      nextSave = factAlloc.save;
      newFacts.push({
        id: factAlloc.id,
        year: nextYear,
        season: nextSave.season,
        locationId: chosenLocId,
        involvedNpcIds: [a.id, b.id],
        tags: ['social', relType],
        summary: factSummary,
        weight: 1,
      });
    }
  }

  const nextCompanionId =
    nextSave.companionNpcId && updatedChars[nextSave.companionNpcId]?.status === 'alive'
      ? nextSave.companionNpcId
      : undefined;
  if (nextSave.companionNpcId && !nextCompanionId) {
    const deadComp = updatedChars[nextSave.companionNpcId];
    yearlySummaries.push(`同行伙伴【${deadComp?.name ?? '故人'}】于${nextYear}年辞世，旅途自此孑然一身。`);
  }

  nextSave = {
    ...nextSave,
    rngState: r,
    companionNpcId: nextCompanionId,
    characters: updatedChars,
    facts: [...nextSave.facts, ...newFacts],
  };

  // 6. Lightweight yearly group clout shift (at most 1 group per year)
  const localGroupsPool = (nextSave.groupCards ?? []).filter((g) => Boolean(g.locationId));
  if (localGroupsPool.length > 0) {
    const [cloutRoll, rClout1] = nextFloat(nextSave.rngState);
    nextSave = { ...nextSave, rngState: rClout1 };
    if (cloutRoll < 0.38) {
      const [pickedGroup, rClout2] = pickOne(nextSave.rngState, localGroupsPool);
      const [dirRoll, rClout3] = nextFloat(rClout2);
      nextSave = { ...nextSave, rngState: rClout3 };
      const gLoc = nextSave.map.locations.find((l) => l.id === pickedGroup.locationId);
      const tags = gLoc?.statusTags ?? [];
      const isOutlaw = /[帮漕匪寨盗黑绿林]/.test(pickedGroup.name);
      let delta: 1 | -1;
      let reason: string;
      if (tags.includes('trade_boom') || tags.includes('peaceful_order')) {
        delta = isOutlaw ? -1 : 1;
        reason = isOutlaw ? '地方秩序整肃' : '当地市景兴旺';
      } else if (tags.includes('bandit_plague') || tags.includes('corrupt_rule')) {
        delta = isOutlaw ? 1 : -1;
        reason = isOutlaw ? '乱局之中趁势坐大' : '地方动荡受损';
      } else if (tags.includes('famine_strain')) {
        delta = -1;
        reason = '荒年民生凋敝';
      } else {
        delta = dirRoll < 0.52 ? 1 : -1;
        reason = delta > 0 ? '连年经营得法' : '时运流转渐趋式微';
      }
      nextSave = shiftGroupClout(nextSave, pickedGroup.id, delta, reason);
    }
  }

  nextSave = advanceRegionalDevelopments(nextSave, yearlySummaries);
  nextSave = appendEventLog(nextSave, {
    type: 'year_passed',
    summary: `岁次更迭至 ${nextYear} 年（郡中在世有名人物 ${livingCount} 人）`,
    payload: { year: nextYear, livingCoreNpcs: livingCount },
  });

  return { save: nextSave, yearlySummaries };
}

export function advanceDays(save: WorldSave, days: number, pack: EraPack): WorldSave {
  if (days <= 0) return save;
  let nextSave = save;
  let remainingDays = days;
  let currentDay = nextSave.dayOfYear;

  // Decay acute conditions on active character
  const pc = nextSave.characters[nextSave.activeCharacterId];
  if (pc && pc.conditions.some((c) => c.kind === 'acute' && c.remainingDays !== undefined)) {
    const nextConds = pc.conditions
      .map((c) =>
        c.kind === 'acute' && c.remainingDays !== undefined
          ? { ...c, remainingDays: c.remainingDays - days }
          : c,
      )
      .filter((c) => c.kind !== 'acute' || (c.remainingDays ?? 1) > 0);
    const nextMaxHp = computeMaxHp(pc.attributes.physique, nextConds);
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: {
          ...pc,
          conditions: nextConds,
          maxHp: nextMaxHp,
          hp: Math.min(pc.hp, nextMaxHp),
        },
      },
    };
  }

  while (currentDay + remainingDays > BASELINE.daysPerYear) {
    const toYearEnd = BASELINE.daysPerYear - currentDay + 1;
    remainingDays -= toYearEnd;
    currentDay = 1;
    const ticked = runYearlyWorldTick({ ...nextSave, dayOfYear: 1, season: 'spring' }, pack);
    nextSave = ticked.save;
    if (ticked.yearlySummaries.length > 0) {
      nextSave = appendNarrative(nextSave, 'event', ticked.yearlySummaries.join('\n'));
    }
  }

  const finalDay = currentDay + remainingDays;
  return {
    ...nextSave,
    dayOfYear: finalDay,
    season: seasonFromDay(finalDay),
  };
}

export function enterPassingYears(
  save: WorldSave,
  yearsRequested: number | undefined,
  pack: EraPack,
): { save: WorldSave; summary: PassingYearsState } {
  if (save.phase !== 'adult') {
    throw new Error('仅可在成年自由阶段进入流年过渡。');
  }
  if (save.pendingRoll !== null) {
    throw new Error('请先确认当前待决掷骰。');
  }

  let nextSave = save;
  let years = yearsRequested;
  if (years === undefined) {
    const [rolledYears, nextRng] = nextInt(
      nextSave.rngState,
      BASELINE.passingYearsMin,
      BASELINE.passingYearsMax,
    );
    years = rolledYears;
    nextSave = { ...nextSave, rngState: nextRng };
  }
  years = Number.isFinite(years) ? Math.max(1, Math.min(5, Math.floor(years))) : BASELINE.passingYearsMin;

  const summaryLines: string[] = [];
  const eventsTriggered: string[] = [];

  for (let i = 0; i < years; i++) {
    const ticked = runYearlyWorldTick(nextSave, pack);
    nextSave = ticked.save;
    summaryLines.push(...ticked.yearlySummaries);
  }

  // Livelihood settlement, household upkeep, reputation fade & minor natural healing over passing years
  const pc = nextSave.characters[nextSave.activeCharacterId];
  if (pc && pc.status === 'alive') {
    const [minNet, maxNet] =
      nextSave.chaos === 'chaotic'
        ? [-24, 4]
        : nextSave.chaos === 'unrest'
          ? [-14, 10]
          : [5, 18];
    const [netPerYear, r1] = nextInt(nextSave.rngState, minNet, maxNet);
    const tradeIncome = pc.career?.baseId ? annualTradeIncome(!!pc.career.sponsorId) * years : 0;
    const grossEarned = netPerYear * years + tradeIncome;
    if (tradeIncome) summaryLines.push(`「${pc.occupation}」的营生额外进账 ${tradeIncome} 钱，已计入家计。`);
    const wealthUpkeep =
      pc.money > 400 ? Math.round((pc.money - 400) * 0.15 * years) : 0;
    const netMoneyDelta = grossEarned - wealthUpkeep;
    const nextMoney = Math.max(0, pc.money + netMoneyDelta);
    const repFade = Math.trunc(pc.reputation * 0.15 * Math.min(2, years));
    const nextRep = pc.reputation - repFade;
    nextSave = {
      ...nextSave,
      rngState: r1,
      characters: {
        ...nextSave.characters,
        [pc.id]: {
          ...pc,
          money: nextMoney,
          reputation: nextRep,
        },
      },
    };
    const moneyText =
      netMoneyDelta >= 0
        ? `净余 ${netMoneyDelta} 钱`
        : `因年景与家计岁赋净耗 ${Math.abs(netMoneyDelta)} 钱`;
    summaryLines.unshift(
      `流年匆匆，转眼过了 ${years} 年（今为 ${nextSave.year} 年，你年届 ${nextSave.year - pc.birthYear} 岁）。你以「${pc.occupation}」糊口，${moneyText}。`,
    );

    // Mention a living close kin or friend if no deaths were already logged in yearlySummaries
    const hasDeathSummary = summaryLines.some((s) => s.includes('寿终正寝'));
    if (!hasDeathSummary) {
      const closeAlive = pc.relationships
        .map((rel) => ({ rel, ch: nextSave.characters[rel.targetId] }))
        .filter((x) => x.ch && x.ch.status === 'alive')
        .sort((a, b) => b.rel.affinity - a.rel.affinity)[0];
      if (closeAlive?.ch) {
        const kinAge = nextSave.year - closeAlive.ch.birthYear;
        const locName =
          nextSave.map.locations.find((l) => l.id === closeAlive.ch!.locationId)?.name ?? '郡中';
        summaryLines.push(
          `故人近况：${closeAlive.ch.name}（今 ${kinAge} 岁）仍在${locName}以「${closeAlive.ch.occupation}」度日，尚算安稳。`,
        );
      }
    }

    // Add 1 Ironsworn-style Oracle flavor vignette so passing years stays fresh
    const pyOracle = rollOraclePrompt(nextSave, pack, 'passing_years');
    nextSave = pyOracle.save;
    summaryLines.push(pyOracle.entry.text);
  }

  // Storyteller triggers 0-1 world dice event during passing years
  const directive = evaluateStoryteller(nextSave);
  const passingEventChance = Math.min(
    0.85,
    directive.worldDiceChance + (nextSave.chaos === 'chaotic' ? 0.25 : nextSave.chaos === 'unrest' ? 0.15 : 0),
  );
  const [evRoll, r2] = nextFloat(nextSave.rngState);
  nextSave = { ...nextSave, rngState: r2 };
  let passingCalamityCause: string | undefined;
  let sufferedPassingHazard = false;
  if (evRoll < passingEventChance) {
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    const [dom, r3] = pickOne(nextSave.rngState, domains);
    nextSave = { ...nextSave, rngState: r3 };
    const wd = rollAdultWorldDice(nextSave, dom, pack);
    const pcAfterEvent = wd.save.characters[wd.save.activeCharacterId];
    if (wd.outcome.tier === 'failure' || wd.outcome.tier === 'crit_failure') {
      sufferedPassingHazard = true;
    }
    const isSevereCalamity =
      wd.outcome.tier === 'crit_failure' &&
      (nextSave.chaos !== 'peaceful' || (pcAfterEvent?.hp ?? 1) <= 0);
    // Severe calamities in unsettled/chaotic times (plague, raid, freeze) can push PC to near-death
    if (isSevereCalamity && pcAfterEvent && pcAfterEvent.status === 'alive') {
      const calamityExtra = nextSave.chaos === 'chaotic' ? 13 : 11;
      const calamityHp = pcAfterEvent.hp - calamityExtra;
      nextSave = {
        ...wd.save,
        phase: 'adult',
        combatState: undefined,
        characters: {
          ...wd.save.characters,
          [pcAfterEvent.id]: { ...pcAfterEvent, hp: calamityHp },
        },
      };
      if (calamityHp <= 0) {
        passingCalamityCause = `流年遭遇「${wd.outcome.event.title}」`;
      } else {
        summaryLines.push(`灾祸余波令你重伤失血（额外 HP -${calamityExtra}，当前健康 ${calamityHp}）。`);
      }
    } else {
      const safeChars =
        pcAfterEvent && pcAfterEvent.status === 'alive' && pcAfterEvent.hp <= 0
          ? {
              ...wd.save.characters,
              [pcAfterEvent.id]: { ...pcAfterEvent, hp: 1 },
            }
          : wd.save.characters;
      nextSave = { ...wd.save, phase: 'adult', combatState: undefined, characters: safeChars };
    }
    eventsTriggered.push(wd.outcome.summary);
    nextSave = recordStorytellerOutcome(nextSave, wd.outcome.tier, true);
  }

  // Natural passing-years healing only when the years passed without major calamity
  const pcForHeal = nextSave.characters[nextSave.activeCharacterId];
  if (!sufferedPassingHazard && pcForHeal && pcForHeal.status === 'alive' && pcForHeal.hp > 0) {
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pcForHeal.id]: {
          ...pcForHeal,
          hp: Math.min(pcForHeal.maxHp, pcForHeal.hp + years * 2),
        },
      },
    };
  }

  // Sync/tick progress clocks and trigger trouble only when the PC is not already facing near-death calamity
  let activeTroubleCrisis = nextSave.activeTroubleCrisis;
  if (!passingCalamityCause && (nextSave.characters[nextSave.activeCharacterId]?.hp ?? 0) > 0) {
    nextSave = syncSystemClocks(nextSave);
    nextSave = tickClocksOnSetback(nextSave, {
      wantedAmount: 1,
      reason: '流年期间恶名未消',
    }).save;

    const pcForTrouble = nextSave.characters[nextSave.activeCharacterId];
    if (pcForTrouble?.status === 'alive' && pcForTrouble.trouble && !activeTroubleCrisis) {
      const tr = pcForTrouble.trouble;
      const titleMap: Record<typeof tr.kind, string> = {
        debt: '旧债催逼上门',
        rival: '暗敌寻衅发难',
        secret: '旧秘风声走漏',
        feud: '宿怨寻仇上门',
      };
      activeTroubleCrisis = {
        kind: tr.kind,
        title: titleMap[tr.kind],
        summary: tr.summary,
        amount: tr.amount,
      };
      // Reset trouble clock on burst so subsequent deferral/failure ticks from 0 instead of immediately re-firing
      nextSave = resetClockByKind(nextSave, 'trouble');
      summaryLines.push(`【隐患爆发】流年之间，你身上背负的麻烦终究找上门来：${tr.summary}`);
      eventsTriggered.push(`【隐患】${activeTroubleCrisis.title}`);
      nextSave = appendEventLog(nextSave, {
        type: 'trouble_triggered',
        actorId: pcForTrouble.id,
        locationId: pcForTrouble.locationId,
        summary: `随身隐患爆发：【${activeTroubleCrisis.title}】${tr.summary}`,
        payload: { kind: tr.kind, amount: tr.amount },
      });
    }
  }

  // Check if active PC needs elderly longevity check
  const updatedPc = nextSave.characters[nextSave.activeCharacterId];
  const age = updatedPc ? nextSave.year - updatedPc.birthYear : 0;
  const needsLongevity = Boolean(
    updatedPc && updatedPc.status === 'alive' && !passingCalamityCause && age >= BASELINE.elderlyAge,
  );

  const passingYearsState: PassingYearsState = {
    yearsAdvanced: years,
    summaryLines,
    eventsTriggered,
    awaitingLongevityCheck: needsLongevity,
  };

  nextSave = {
    ...nextSave,
    phase: 'passing_years',
    passingYearsState,
    passingYearsPrompt: undefined,
    activeTroubleCrisis,
    pinnedQuestOffer: undefined,
  };

  if (passingCalamityCause && updatedPc && updatedPc.status === 'alive') {
    const scarCount = updatedPc.conditions.filter(
      (c) => c.kind === 'scar' || c.kind === 'chronic',
    ).length;
    const ndDc = computeNearDeathDc(updatedPc.hp, scarCount);
    nextSave = startSkillCheck(nextSave, {
      purpose: 'near_death',
      label: `濒死检定（${passingCalamityCause}）`,
      actorId: updatedPc.id,
      attribute: 'physique',
      difficulty: ndDc >= 19 ? 'extreme' : ndDc >= 16 ? 'hard' : 'normal',
      customDc: ndDc,
      rollMode: scarCount >= 2 ? 'disadvantage' : 'normal',
      disadvantageReasons: scarCount >= 2 ? ['旧伤累累，元气难续'] : undefined,
      context: { cause: passingCalamityCause },
      preview: {
        crit_success: '大成功：硬凭一口真气挺了过来（恢复至 3 HP，不留旧伤）。',
        success: '成功：捡回一条命（恢复至 1 HP，但留下 1 道旧伤，上限 -2）。',
        failure: '失败：未能熬过此劫，就此身死。',
        crit_failure: '大失败：当场毙命，客死此地。',
      },
    });
  } else if (needsLongevity && updatedPc) {
    const dc = computeLongevityDc(age);
    const minLongevityYear = updatedPc.birthYear + BASELINE.elderlyAge;
    let usedLongevityFate = false;
    for (let i = nextSave.eventLog.length - 1; i >= 0; i--) {
      const e = nextSave.eventLog[i];
      if (e.year < minLongevityYear) break;
      if (
        e.type === 'roll_resolved' &&
        e.actorId === updatedPc.id &&
        e.payload?.purpose === 'longevity' &&
        Boolean(e.payload?.usedFate)
      ) {
        usedLongevityFate = true;
        break;
      }
    }
    const allowFate = age < BASELINE.longevityFateMaxAge && !usedLongevityFate;
    nextSave = startSkillCheck(nextSave, {
      purpose: 'longevity',
      label: `寿终检定（${age} 岁）`,
      actorId: updatedPc.id,
      attribute: 'physique',
      difficulty: dc >= 19 ? 'extreme' : dc >= 16 ? 'hard' : dc >= 13 ? 'normal' : 'easy',
      customDc: dc,
      allowFate,
      dcModifierNotes: !allowFate ? ['大限将至，命运点难再续命'] : undefined,
      context: { age },
      preview: {
        crit_success: '大成功：老当益壮，尚能安然度岁。',
        success: '成功：虽染暮气，仍撑过这一岁。',
        failure: '失败：油尽灯枯，寿终正寝。',
        crit_failure: '大失败：骤然溘逝，一世至此落幕。',
      },
    });
  }

  nextSave = appendEventLog(nextSave, {
    type: 'passing_years',
    actorId: nextSave.activeCharacterId,
    summary: `度过流年 ${years} 年（至 ${nextSave.year} 年）`,
    payload: { years, eventsTriggered },
  });
  nextSave = appendNarrative(nextSave, 'narration', summaryLines.join('\n'));

  return { save: nextSave, summary: passingYearsState };
}

export function commitLongevityRoll(
  save: WorldSave,
  rollId: string,
  decision: 'accept' | 'reroll' | 'shift_tier' | 'push',
): { save: WorldSave; survived: boolean } {
  if (save.phase !== 'passing_years' || !save.passingYearsState?.awaitingLongevityCheck) {
    throw new Error('当前无需进行寿终检定。');
  }
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const survived = resolved.tier === 'success' || resolved.tier === 'crit_success';

  const nextSave: WorldSave = {
    ...afterResolve,
    passingYearsState: {
      ...afterResolve.passingYearsState!,
      awaitingLongevityCheck: false,
      pendingDeathCause: survived ? undefined : '年迈寿终正寝',
      summaryLines: [
        ...afterResolve.passingYearsState!.summaryLines,
        survived ? '所幸你气脉犹存，平安度过了这一关。' : '终究敌不过岁月催人，你安详合眼，一世至此而终。',
      ],
    },
  };

  return { save: nextSave, survived };
}

export function confirmPassingYears(save: WorldSave): WorldSave {
  if (save.phase !== 'passing_years' || !save.passingYearsState) {
    throw new Error('当前不在流年结算阶段。');
  }
  if (save.pendingRoll !== null || save.passingYearsState.awaitingLongevityCheck) {
    throw new Error('请先完成寿终检定。');
  }
  if (save.passingYearsState.pendingDeathCause) {
    throw new Error('角色已寿终正寝，无法继续成年行动。');
  }
  return {
    ...save,
    phase: 'adult',
    passingYearsState: undefined,
  };
}
