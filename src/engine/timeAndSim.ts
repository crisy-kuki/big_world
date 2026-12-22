import type { Character, SkillKey } from '@/types/character';
import type { EraPack } from '@/types/era';
import type {
  PassingYearsState,
  Season,
  WorldDomain,
  WorldFact,
  WorldSave,
} from '@/types/world';
import {
  BASELINE,
  computeLongevityDc,
  computeMaxHp,
  SKILL_LABELS,
} from './constants';
import { evaluateD20Tier, resolvePendingRoll, startSkillCheck } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { nextFloat, nextInt, pickOne } from './prng';
import { evaluateStoryteller, recordStorytellerOutcome } from './storyteller';
import { rollAdultWorldDice } from './worldDice';
import { createGeneratedNpc } from './worldGen';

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

    if (age >= BASELINE.elderlyAge && (age - BASELINE.elderlyAge) % BASELINE.elderlyDecayInterval === 0) {
      const nextPhys = Math.max(BASELINE.attrMin, ch.attributes.physique - 1);
      const nextMaxHp = computeMaxHp(nextPhys, ch.conditions);
      updatedChars[id] = {
        ...ch,
        attributes: { ...ch.attributes, physique: nextPhys },
        maxHp: nextMaxHp,
        hp: Math.min(ch.hp, nextMaxHp),
      };
      if (ch.isPlayerControlled) {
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
        if (isRelated) {
          yearlySummaries.push(`故人【${latest.name}】于 ${nextYear} 年寿终正寝，享年 ${age} 岁。`);
        }
        const factAlloc = allocateId({ ...nextSave, rngState: r }, 'fact');
        nextSave = factAlloc.save;
        newFacts.push({
          id: factAlloc.id,
          year: nextYear,
          season: nextSave.season,
          locationId: latest.locationId,
          involvedNpcIds: [id],
          tags: ['death', 'natural'],
          summary: `${latest.name}（${latest.occupation}）寿终正寝。`,
          weight: 1,
        });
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
        nextYear - c.birthYear >= 22 &&
        nextYear - c.birthYear <= 38 &&
        c.family.childIds.length < 2,
    );

    let birthsThisYear = 0;
    for (const parent of fertile) {
      if (birthsThisYear >= 3 || livingCount >= BASELINE.maxLivingCoreNpcs) break;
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
        const child: Character = {
          ...created.npc,
          occupation: '幼童',
          family: { parentIds: [parent.id], siblingIds: [...parent.family.childIds], childIds: [] },
          relationships: [{ targetId: parent.id, type: 'parent', affinity: 70 }],
        };
        updatedChars[child.id] = child;
        updatedChars[parent.id] = {
          ...updatedChars[parent.id],
          family: {
            ...updatedChars[parent.id].family,
            childIds: [...updatedChars[parent.id].family.childIds, child.id],
          },
          relationships: [
            ...updatedChars[parent.id].relationships,
            { targetId: child.id, type: 'child', affinity: 70 },
          ],
        };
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

  nextSave = {
    ...nextSave,
    rngState: r,
    characters: updatedChars,
    facts: [...nextSave.facts, ...newFacts],
  };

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
    const ticked = runYearlyWorldTick(nextSave, pack);
    nextSave = ticked.save;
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
  years = Math.max(1, Math.min(5, years));

  const summaryLines: string[] = [];
  const eventsTriggered: string[] = [];

  for (let i = 0; i < years; i++) {
    const ticked = runYearlyWorldTick(nextSave, pack);
    nextSave = ticked.save;
    summaryLines.push(...ticked.yearlySummaries);
  }

  // Livelihood settlement & minor natural healing over passing years
  const pc = nextSave.characters[nextSave.activeCharacterId];
  if (pc && pc.status === 'alive') {
    const [netPerYear, r1] = nextInt(nextSave.rngState, 10, 35);
    const earned = netPerYear * years;
    const healedHp = Math.min(pc.maxHp, pc.hp + years * 3);
    nextSave = {
      ...nextSave,
      rngState: r1,
      characters: {
        ...nextSave.characters,
        [pc.id]: {
          ...pc,
          money: Math.max(0, pc.money + earned),
          hp: healedHp,
        },
      },
    };
    summaryLines.unshift(
      `流年匆匆，转眼过了 ${years} 年（今为 ${nextSave.year} 年）。你以「${pc.occupation}」糊口，净攒下 ${earned} 钱，伤势亦有所缓和。`,
    );
  }

  // Storyteller triggers 0-1 world dice event during passing years
  const directive = evaluateStoryteller(nextSave);
  const [evRoll, r2] = nextFloat(nextSave.rngState);
  nextSave = { ...nextSave, rngState: r2 };
  if (evRoll < directive.worldDiceChance) {
    const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];
    const [dom, r3] = pickOne(nextSave.rngState, domains);
    nextSave = { ...nextSave, rngState: r3 };
    const wd = rollAdultWorldDice(nextSave, dom, pack);
    // Keep passing_years flow intact even if wildlife rolled combat; summarize instead
    nextSave = { ...wd.save, phase: 'adult', combatState: undefined };
    eventsTriggered.push(wd.outcome.summary);
    nextSave = recordStorytellerOutcome(nextSave, wd.outcome.tier, true);
  }

  // Check if active PC needs elderly longevity check
  const updatedPc = nextSave.characters[nextSave.activeCharacterId];
  const age = updatedPc ? nextSave.year - updatedPc.birthYear : 0;
  const needsLongevity = Boolean(updatedPc && updatedPc.status === 'alive' && age >= BASELINE.elderlyAge);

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
  };

  if (needsLongevity && updatedPc) {
    const dc = computeLongevityDc(age);
    nextSave = startSkillCheck(nextSave, {
      purpose: 'longevity',
      label: `寿终检定（${age} 岁）`,
      actorId: updatedPc.id,
      attribute: 'physique',
      difficulty: dc >= 19 ? 'extreme' : dc >= 16 ? 'hard' : dc >= 13 ? 'normal' : 'easy',
      customDc: dc,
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
  decision: 'accept' | 'reroll' | 'shift_tier',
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
  return {
    ...save,
    phase: 'adult',
    passingYearsState: undefined,
  };
}
