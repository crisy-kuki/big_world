import type { Character } from '@/types/character';
import type { EraPack, QuestArchetype } from '@/types/era';
import type { ActiveQuest, LegacyQuestHook, QuestOffer } from '@/types/scene';
import type { LegendEntry, ResolvedRoll, WorldFact, WorldSave } from '@/types/world';
import { shiftGroupClout } from './codexEngine';
import { getDriftedLegendText } from './deathAndLegacy';
import { BASELINE, DIFFICULTY_DC, DIFFICULTY_LABELS } from './constants';
import { evaluateRollCircumstances, resolvePendingRoll, startSkillCheck } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { applyLocationStatusTag } from './locationStatus';
import { pickOne } from './prng';
import {
  evaluateStoryteller,
  getStorytellerDcAdjustment,
  recordStorytellerOutcome,
} from './storyteller';
import { advanceDays, recordSkillExperience } from './timeAndSim';

export interface QuestRollCommitResult {
  save: WorldSave;
  resolved: ResolvedRoll;
  outcomeText: string;
  questEnded?: 'completed' | 'failed';
  needsNearDeathCheck: boolean;
}

function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

function buildPersonalHook(save: WorldSave, archetype: QuestArchetype, pc: Character, giver: Character): string {
  for (const pref of archetype.hookPreference) {
    if (pref === 'wish' && pc.wish && !pc.wish.completed) {
      return `此事隐约牵扯到你的心愿「${pc.wish.title}」。`;
    }
    if (pref === 'close_npc') {
      const rel = pc.relationships.find((r) => r.targetId === giver.id);
      if (rel) return `${giver.name}与你有旧交，特来托付。`;
    }
    if (pref === 'predecessor' && save.biographies.length > 0) {
      const prev = save.biographies[save.biographies.length - 1];
      return `席间有人提起昔年「${prev.name}」的旧事，此事竟与当年颇有渊源。`;
    }
    if (pref === 'background' && pc.backgroundCard) {
      return `对方听闻你是${pc.backgroundCard.title}，特意找上门来。`;
    }
    if (pref === 'reputation' && Math.abs(pc.reputation) >= 10) {
      return pc.reputation > 0
        ? `你近日名声渐起，${giver.name}慕名相托。`
        : `${giver.name}知你行事不拘常法，愿出银两请你出手。`;
    }
  }
  return `${giver.name}（${giver.occupation}）正为此事焦头烂额，急寻可靠人手。`;
}

export function generateQuestOffers(
  save: WorldSave,
  pack: EraPack,
  specificGiverId?: string,
  maxOffers = 2,
): QuestOffer[] {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive') return [];

  const activeArchetypes = new Set(
    save.activeQuests.filter((q) => q.status === 'active').map((q) => q.archetypeId),
  );
  const availableArchetypes = pack.questArchetypes.filter(
    (a) =>
      !activeArchetypes.has(a.id) &&
      (!a.minChaos || a.minChaos.includes(save.chaos)),
  );
  if (availableArchetypes.length === 0) return [];

  const isEligibleGiver = (c: Character) =>
    c.status === 'alive' && c.depth === 'full' && !c.isPlayerControlled;
  const isAdult = (c: Character) => save.year - c.birthYear >= BASELINE.adulthoodAge;

  const localFullNpcs = Object.values(save.characters).filter(
    (c) => isEligibleGiver(c) && c.locationId === pc.locationId,
  );
  const localAdults = localFullNpcs.filter(isAdult);
  const worldFullNpcs = Object.values(save.characters).filter(isEligibleGiver);
  const worldAdults = worldFullNpcs.filter(isAdult);
  const allFullNpcs =
    localAdults.length > 0
      ? localAdults
      : localFullNpcs.length > 0
        ? localFullNpcs
        : worldAdults.length > 0
          ? worldAdults
          : worldFullNpcs;
  if (allFullNpcs.length === 0) return [];

  const otherSettlements = save.map.locations.filter(
    (l) => l.id !== pc.locationId && l.kind !== 'wilderness',
  );
  const wildernesses = save.map.locations.filter((l) => l.kind === 'wilderness');

  const directive = evaluateStoryteller(save);
  const offers: QuestOffer[] = [];
  const count = Math.min(maxOffers, availableArchetypes.length);

  // Deterministic selection based on year + completed count + location so different settlements offer varied quests
  let locHash = 0;
  for (let idx = 0; idx < pc.locationId.length; idx++) {
    locHash = (locHash * 31 + pc.locationId.charCodeAt(idx)) % 997;
  }
  const offset =
    (save.year + save.completedQuestIds.length + save.activeQuests.length + locHash) %
    availableArchetypes.length;

  for (let i = 0; i < count; i++) {
    const archetype = availableArchetypes[(offset + i) % availableArchetypes.length];
    const specificCandidate = specificGiverId ? save.characters[specificGiverId] : undefined;
    const validSpecific =
      specificCandidate &&
      specificCandidate.status === 'alive' &&
      !specificCandidate.isPlayerControlled &&
      !specificCandidate.retired &&
      save.year - specificCandidate.birthYear >= BASELINE.adulthoodAge
        ? specificCandidate
        : undefined;
    const giver = validSpecific ?? allFullNpcs[(offset + i) % allFullNpcs.length];

    const needsWild = archetype.stages.some((s) => s.locationHint === 'wilderness');
    const targetPool = needsWild && wildernesses.length > 0 ? wildernesses : otherSettlements;
    const targetLoc =
      targetPool.length > 0
        ? targetPool[(offset + i) % targetPool.length]
        : save.map.locations[0];

    const vars = {
      giver: giver.name,
      target: targetLoc.name,
      region: save.map.regionName,
    };

    const scaledRewardMoney = Math.max(55, Math.round((archetype.rewardMoney * 0.55) / 5) * 5);

    offers.push({
      archetypeId: archetype.id,
      title: fillTemplate(archetype.titleTemplate, vars),
      summary: fillTemplate(archetype.summaryTemplate, vars),
      giverNpcId: giver.id,
      giverName: giver.name,
      hookText: buildPersonalHook(save, archetype, pc, giver),
      targetLocationId: targetLoc.id,
      difficultyLabel: DIFFICULTY_LABELS[directive.preferredDifficulty],
      rewardMoney: scaledRewardMoney,
    });
  }

  // Incubate aged drifted legends (>= 15 years old) into exclusive legacy-legend quests
  const activeLegendIds = new Set(
    save.activeQuests.filter((q) => q.status === 'active' && q.legendId).map((q) => q.legendId!),
  );
  const agedLegend = [...save.legends]
    .reverse()
    .find(
      (leg) =>
        save.year - leg.year >= 15 &&
        leg.subjectCharacterId !== pc.id &&
        !leg.tags.includes('legend_quest_resolved') &&
        !activeLegendIds.has(leg.id) &&
        (Boolean(leg.subjectCharacterId) ||
          leg.tags.some((t) => ['death', 'biography', 'wish', 'legacy', 'relic'].includes(t))),
    );
  const legendArch =
    pack.questArchetypes.find((a) => a.id === 'q_relic') ??
    pack.questArchetypes.find((a) => a.id === 'q_investigate') ??
    pack.questArchetypes[0];
  if (
    agedLegend &&
    legendArch &&
    !save.activeQuests.some((q) => q.status === 'active' && q.archetypeId === legendArch.id) &&
    allFullNpcs.length > 0 &&
    offers.length > 0
  ) {
    const drifted = agedLegend.aiDriftedText?.trim() || getDriftedLegendText(agedLegend, save.year, pack);
    const specificLegGiver = specificGiverId ? save.characters[specificGiverId] : undefined;
    const giver =
      specificLegGiver &&
      specificLegGiver.status === 'alive' &&
      !specificLegGiver.isPlayerControlled &&
      !specificLegGiver.retired &&
      save.year - specificLegGiver.birthYear >= BASELINE.adulthoodAge
        ? specificLegGiver
        : allFullNpcs[offset % allFullNpcs.length];
    const legLoc =
      save.map.locations.find((l) => l.id === agedLegend.locationId) ?? save.map.locations[0];
    const legOffer: QuestOffer = {
      archetypeId: legendArch.id,
      title: `【前世秘闻】探访「${agedLegend.title}」真相`,
      summary: `坊间久传一段走样旧闻：“${drifted.slice(0, 72)}”。${giver.name}托你前往【${legLoc.name}】查清当年实情。`,
      giverNpcId: giver.id,
      giverName: giver.name,
      hookText: `此事距今已逾 ${save.year - agedLegend.year} 年，似与前人留痕有着隐秘牵连。`,
      targetLocationId: legLoc.id,
      difficultyLabel: DIFFICULTY_LABELS[directive.preferredDifficulty],
      rewardMoney: Math.max(70, Math.round((legendArch.rewardMoney * 0.65) / 5) * 5),
      legendId: agedLegend.id,
      isLegacyLegendQuest: true,
    };
    const filtered = offers.filter((o) => o.archetypeId !== legendArch.id);
    return [legOffer, ...filtered].slice(0, maxOffers);
  }

  return offers;
}

export function finalizeLegacyLegendQuest(
  save: WorldSave,
  quest: ActiveQuest,
  actorId: string,
): WorldSave {
  if (!quest.isLegacyLegendQuest || !quest.legendId) return save;
  const targetLeg = save.legends.find((l) => l.id === quest.legendId);
  if (targetLeg?.tags.includes('legend_quest_resolved')) return save;
  const pcNow = save.characters[actorId];
  if (!pcNow) return save;
  const bonusFate = Math.min(BASELINE.maxFatePoints, pcNow.fatePoints + 1);
  const bonusRep = Math.min(BASELINE.reputationMax, pcNow.reputation + 12);
  let nextSave: WorldSave = {
    ...save,
    legends: save.legends.map((l) =>
      l.id === quest.legendId && !l.tags.includes('legend_quest_resolved')
        ? { ...l, tags: [...l.tags, 'legend_quest_resolved'] }
        : l,
    ),
    characters: {
      ...save.characters,
      [actorId]: { ...pcNow, fatePoints: bonusFate, reputation: bonusRep },
    },
  };
  nextSave = appendEventLog(nextSave, {
    type: 'legend_quest_completed',
    actorId,
    locationId: pcNow.locationId,
    summary: `揭晓前世秘闻【${targetLeg?.title ?? quest.title}】真相（名声 +12，命运点 +1）`,
    payload: { legendId: quest.legendId, questId: quest.id },
  });
  return appendNarrative(
    nextSave,
    'event',
    `【前世真相大白】拨开经年走样的坊间传言，当年真貌终得重见天日：“${targetLeg?.originalText ?? '尘封旧事已明。'}” 你心生慨叹，声望大振（名声 +12，命运点 +1）。`,
  );
}

export function acceptQuest(save: WorldSave, offer: QuestOffer, pack: EraPack): WorldSave {
  const archetype = pack.questArchetypes.find((a) => a.id === offer.archetypeId);
  if (!archetype) {
    throw new Error(`找不到任务原型：${offer.archetypeId}`);
  }
  const duplicateActive = save.activeQuests.some(
    (q) =>
      q.status === 'active' &&
      ((offer.legendId && q.legendId === offer.legendId) ||
        (q.archetypeId === offer.archetypeId && q.giverNpcId === offer.giverNpcId)),
  );
  if (duplicateActive) {
    throw new Error('你已接下这桩委托，无需重复接取。');
  }

  const alloc = allocateId(save, 'quest');
  let nextSave = alloc.save;

  const quest: ActiveQuest = {
    id: alloc.id,
    archetypeId: archetype.id,
    title: offer.title,
    summary: offer.summary,
    giverNpcId: offer.giverNpcId,
    giverName: offer.giverName,
    hookText: offer.hookText,
    targetLocationId: offer.targetLocationId,
    currentStageId: archetype.stages[0].id,
    stageIndex: 0,
    status: 'active',
    startedYear: nextSave.year,
    rewardMoney: offer.rewardMoney,
    rewardReputation: Math.max(4, Math.round(archetype.rewardReputation * 0.68)),
    rewardSkill: archetype.rewardSkill,
    legendId: offer.legendId,
    isLegacyLegendQuest: offer.isLegacyLegendQuest,
  };

  // Rumor/quest reveals target location on world map
  const updatedMap = {
    ...nextSave.map,
    locations: nextSave.map.locations.map((loc) =>
      loc.id === offer.targetLocationId ? { ...loc, discovered: true } : loc,
    ),
  };

  nextSave = {
    ...nextSave,
    map: updatedMap,
    activeQuests: [...nextSave.activeQuests, quest],
    trackedQuestId: quest.id,
    pinnedQuestOffer: undefined,
    passingYearsPrompt: undefined,
  };

  nextSave = appendEventLog(nextSave, {
    type: 'quest_accepted',
    actorId: nextSave.activeCharacterId,
    locationId: nextSave.characters[nextSave.activeCharacterId]?.locationId,
    summary: `接下委托【${quest.title}】（委托人：${quest.giverName}）`,
    payload: { questId: quest.id, archetypeId: archetype.id },
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `你应下${quest.giverName}的委托【${quest.title}】。${quest.summary}${quest.hookText}`,
  );
  return nextSave;
}

export function trackActiveQuest(save: WorldSave, questId: string): WorldSave {
  const target = save.activeQuests.find((q) => q.id === questId && q.status === 'active');
  if (!target) return save;
  return {
    ...save,
    trackedQuestId: target.id,
  };
}

/**
 * Returns the locationId the player must be at to execute the quest's current stage,
 * or null if the stage can be performed at the player's current location.
 */
export function getRequiredLocationForQuestStage(
  quest: ActiveQuest,
  pack: EraPack,
): string | null {
  const archetype = pack.questArchetypes.find((a) => a.id === quest.archetypeId);
  const stage = archetype?.stages.find((s) => s.id === quest.currentStageId);
  if (!stage || stage.locationHint === 'current') return null;
  return quest.targetLocationId || null;
}

export function startQuestOption(
  save: WorldSave,
  questId: string,
  optionId: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult') {
    throw new Error('当前阶段无法推进任务行动。');
  }
  const pc = save.characters[save.activeCharacterId];
  if (!pc) throw new Error('找不到当前角色。');
  const quest = save.activeQuests.find((q) => q.id === questId && q.status === 'active');
  if (!quest) {
    throw new Error(`找不到进行中的任务：${questId}`);
  }
  const archetype = pack.questArchetypes.find((a) => a.id === quest.archetypeId);
  const stage = archetype?.stages.find((s) => s.id === quest.currentStageId);
  const option = stage?.options.find((o) => o.id === optionId);
  if (!archetype || !stage || !option) {
    throw new Error(`无效的任务阶段或行动选项：${optionId}`);
  }

  const requiredLocId = getRequiredLocationForQuestStage(quest, pack);
  if (requiredLocId && pc.locationId !== requiredLocId) {
    const targetName =
      save.map.locations.find((l) => l.id === requiredLocId)?.name ?? '目标地点';
    throw new Error(`此阶段须先赶赴【${targetName}】方可执行，请点击「直赴委托地」前往。`);
  }

  const stAdj = getStorytellerDcAdjustment(save);
  const effectiveDc = DIFFICULTY_DC[option.difficulty] + stAdj.delta;
  const circ = evaluateRollCircumstances(save, pc, {
    attribute: option.attribute,
    skill: option.skill,
    targetNpcId: quest.giverNpcId,
    locationId: pc.locationId,
  });

  return startSkillCheck(save, {
    purpose: 'quest',
    label: `${quest.title} · ${option.label}`,
    actorId: save.activeCharacterId,
    attribute: option.attribute,
    skill: option.skill,
    difficulty: option.difficulty,
    customDc: effectiveDc,
    dcModifierNotes: stAdj.reason ? [stAdj.reason] : undefined,
    rollMode: circ.mode,
    advantageReasons: circ.advantageReasons,
    disadvantageReasons: circ.disadvantageReasons,
    context: {
      questId,
      stageId: stage.id,
      optionId,
      traitDisadvantage: circ.traitDisadvantage,
    },
    preview: {
      crit_success: '大成功：化险为夷并有额外收获。',
      success: '成功：顺利推进委托进展。',
      failure: '失败：付出代价或另生波折，但故事继续。',
      crit_failure: '大失败：局势急转直下，可能负伤、破财或陷入死斗。',
    },
  });
}

export function checkWishCompletion(save: WorldSave): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || pc.status !== 'alive' || !pc.wish || pc.wish.completed) return save;

  let done = false;
  if (pc.wish.kind === 'wealth' && pc.money >= (pc.wish.targetAmount ?? 350)) done = true;
  if (pc.wish.kind === 'renown' && pc.reputation >= (pc.wish.targetAmount ?? 30)) done = true;
  if (
    pc.wish.kind === 'find_kin' ||
    pc.wish.kind === 'avenge' ||
    pc.wish.kind === 'relic' ||
    pc.wish.kind === 'peace'
  ) {
    let completedByPc = 0;
    for (let i = save.eventLog.length - 1; i >= 0; i--) {
      const e = save.eventLog[i];
      if (e.year < pc.birthYear) break;
      if (e.type === 'quest_completed' && e.actorId === pc.id) {
        completedByPc++;
        if (completedByPc >= 3) break;
      }
    }
    if (completedByPc >= 3) {
      done = true;
    }
  }

  if (!done) return save;

  const updatedPc: Character = {
    ...pc,
    wish: { ...pc.wish, completed: true },
    fatePoints: Math.min(BASELINE.maxFatePoints, pc.fatePoints + 1),
  };
  const updatedPendingRoll =
    save.pendingRoll &&
    save.pendingRoll.actorId === pc.id &&
    !save.pendingRoll.fateForbidden &&
    !save.pendingRoll.fateUsed &&
    save.pendingRoll.tier !== 'crit_success' &&
    updatedPc.fatePoints > 0
      ? { ...save.pendingRoll, canUseFate: true }
      : save.pendingRoll;
  let nextSave: WorldSave = {
    ...save,
    pendingRoll: updatedPendingRoll,
    characters: { ...save.characters, [pc.id]: updatedPc },
  };
  const legAlloc = allocateId(nextSave, 'leg');
  nextSave = legAlloc.save;
  const legend: LegendEntry = {
    id: legAlloc.id,
    year: nextSave.year,
    locationId: pc.locationId,
    subjectCharacterId: pc.id,
    title: `${pc.name}得偿夙愿`,
    originalText: `${nextSave.year}年，${pc.name}历经奔波，终究了却心愿「${pc.wish.title}」，乡邻传为美谈。`,
    tags: ['wish', 'renown'],
  };
  nextSave = {
    ...nextSave,
    legends: [...nextSave.legends, legend],
    passingYearsPrompt:
      nextSave.phase === 'adult'
        ? {
            reason: `夙愿「${pc.wish.title}」已然得偿，不妨顺势度过一段流年，看看岁月更迭与世事变迁。`,
            suggestedYears: 2,
          }
        : nextSave.passingYearsPrompt,
  };
  nextSave = appendEventLog(nextSave, {
    type: 'wish_completed',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `【${pc.name}】达成心愿「${pc.wish.title}」，获得 1 点命运点并记入传说录`,
  });
  nextSave = appendNarrative(
    nextSave,
    'event',
    `【夙愿得偿】你终于完成了此生心愿「${pc.wish.title}」！命运点 +1，此事已载入传说录。`,
  );
  return nextSave;
}

export function commitQuestRoll(
  save: WorldSave,
  rollId: string,
  decision: 'accept' | 'reroll' | 'shift_tier' | 'push',
  pack: EraPack,
): QuestRollCommitResult {
  const { save: afterResolve, resolved } = resolvePendingRoll(save, rollId, decision);
  const questId = String(resolved.context.questId);
  const stageId = String(resolved.context.stageId);
  const optionId = String(resolved.context.optionId);

  const quest = afterResolve.activeQuests.find((q) => q.id === questId);
  const archetype = quest ? pack.questArchetypes.find((a) => a.id === quest.archetypeId) : undefined;
  const stage = archetype?.stages.find((s) => s.id === stageId);
  const option = stage?.options.find((o) => o.id === optionId);
  if (!quest || !archetype || !stage || !option) {
    throw new Error('任务上下文已失效，无法结算掷骰。');
  }

  const outcome = option.outcomes[resolved.tier];
  let nextSave = afterResolve;
  const pc = nextSave.characters[nextSave.activeCharacterId];

  const isCompleting = outcome.nextStageId === 'COMPLETE';
  const awardedMoney = isCompleting && !outcome.suppressBaseRewards ? quest.rewardMoney : 0;
  const awardedRep =
    isCompleting && !outcome.suppressBaseRewards && !outcome.suppressBaseReputation
      ? quest.rewardReputation
      : 0;

  const chaosExtraDmg =
    resolved.tier === 'crit_failure'
      ? save.chaos === 'chaotic'
        ? -5
        : save.chaos === 'unrest'
          ? -3
          : 0
      : resolved.tier === 'failure' && (outcome.hpDelta ?? 0) < 0
        ? save.chaos === 'chaotic'
          ? -2
          : save.chaos === 'unrest'
            ? -1
            : 0
        : 0;
  let totalHpDelta = (outcome.hpDelta ?? 0) + chaosExtraDmg;
  if (resolved.tier === 'crit_failure' && nextSave.companionNpcId) {
    const comp = nextSave.characters[nextSave.companionNpcId];
    if (comp && comp.status === 'alive' && comp.locationId === pc.locationId) {
      const shield = totalHpDelta < 0 ? Math.min(2, Math.abs(totalHpDelta)) : 0;
      totalHpDelta += shield;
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
          [pc.id]: bumpNeg(nextSave.characters[pc.id], comp.id),
          [comp.id]: { ...bumpNeg(comp, pc.id), hp: compNextHp },
        },
      };
      nextSave = appendEventLog(nextSave, {
        type: 'companion_shield',
        actorId: comp.id,
        locationId: pc.locationId,
        summary: `同行伙伴【${comp.name}】在委托大失败险境中替你挡灾负伤（好感 -8${leftToHeal ? '，先行离队养伤' : ''}）`,
      });
      nextSave = appendNarrative(
        nextSave,
        'event',
        `【伙伴挡灾】危急关头，同行伙伴${comp.name}挺身替你分担险情，自身负伤且心生芥蒂（好感 -8${leftToHeal ? '，伤重暂行离队养伤' : ''}）。`,
      );
    }
  }
  const latestPcForDelta = nextSave.characters[pc.id];
  let nextHp = latestPcForDelta.hp + totalHpDelta;
  nextHp = Math.min(latestPcForDelta.maxHp, nextHp);
  const nextMoney = Math.max(0, latestPcForDelta.money + (outcome.moneyDelta ?? 0) + awardedMoney);
  const nextRep = Math.max(
    BASELINE.reputationMin,
    Math.min(
      BASELINE.reputationMax,
      latestPcForDelta.reputation + (outcome.reputationDelta ?? 0) + awardedRep,
    ),
  );

  nextSave = {
    ...nextSave,
    characters: {
      ...nextSave.characters,
      [pc.id]: {
        ...latestPcForDelta,
        hp: nextHp,
        money: nextMoney,
        reputation: nextRep,
      },
    },
  };

  if (outcome.days && outcome.days > 0) {
    nextSave = advanceDays(nextSave, outcome.days, pack);
  }

  if (outcome.grantSkillExp) {
    nextSave = recordSkillExperience(nextSave, pc.id, outcome.grantSkillExp, 1);
  } else if (resolved.tier === 'crit_success' && option.skill) {
    nextSave = recordSkillExperience(nextSave, pc.id, option.skill, 1);
  }

  if (outcome.addFact) {
    const fAlloc = allocateId(nextSave, 'fact');
    nextSave = fAlloc.save;
    const fact: WorldFact = {
      id: fAlloc.id,
      year: nextSave.year,
      season: nextSave.season,
      locationId: nextSave.characters[pc.id].locationId,
      involvedNpcIds: [pc.id, quest.giverNpcId],
      tags: ['quest', archetype.archetype],
      summary: outcome.addFact,
      weight: 2,
    };
    nextSave = { ...nextSave, facts: [...nextSave.facts, fact] };
  }

  nextSave = appendNarrative(nextSave, 'narration', outcome.text);

  let questEnded: 'completed' | 'failed' | undefined;
  let updatedQuests = nextSave.activeQuests;
  let completedIds = nextSave.completedQuestIds;

  if (isCompleting) {
    questEnded = 'completed';
    updatedQuests = nextSave.activeQuests.map((q) =>
      q.id === quest.id ? { ...q, status: 'completed' as const } : q,
    );
    completedIds = [...completedIds, quest.id];

    const latestPc = nextSave.characters[pc.id];
    nextSave = {
      ...nextSave,
      activeQuests: updatedQuests,
      completedQuestIds: completedIds,
      ...(latestPc.hp > 0
        ? {
            passingYearsPrompt: {
              reason: `委托【${quest.title}】已然告一段落，不妨趁此时度过一段流年，看岁月更迭与亲友近况。`,
              suggestedYears: 2,
            },
          }
        : {}),
    };
    nextSave = recordSkillExperience(nextSave, pc.id, quest.rewardSkill, 1);
    const rewardNote =
      awardedMoney > 0 || awardedRep > 0
        ? `，得酬银 ${awardedMoney} 钱、名声 +${awardedRep}`
        : '';
    nextSave = appendEventLog(nextSave, {
      type: 'quest_completed',
      actorId: pc.id,
      locationId: latestPc.locationId,
      summary: `完成委托【${quest.title}】${rewardNote}`,
      payload: { questId: quest.id },
    });
    nextSave = appendNarrative(
      nextSave,
      'event',
      awardedMoney > 0 || awardedRep > 0
        ? `【委托完成】「${quest.title}」告一段落，获得 ${awardedMoney} 钱与 ${awardedRep} 点名声。你可以趁机度过一次「流年」，看看世事流转。`
        : `【委托了结】「${quest.title}」已然收尾。你可以趁机度过一次「流年」，看看世事流转。`,
    );
    nextSave = finalizeLegacyLegendQuest(nextSave, quest, pc.id);
    nextSave = checkWishCompletion(nextSave);
  } else if (outcome.nextStageId === 'FAIL') {
    questEnded = 'failed';
    updatedQuests = nextSave.activeQuests.map((q) =>
      q.id === quest.id ? { ...q, status: 'failed' as const } : q,
    );
    const fAlloc = allocateId(nextSave, 'fact');
    nextSave = fAlloc.save;
    nextSave = {
      ...nextSave,
      activeQuests: updatedQuests,
      passingYearsPrompt: {
        reason: `委托【${quest.title}】虽未能如愿，风波既过，不妨借流年休整再谋后路。`,
        suggestedYears: 2,
      },
      facts: [
        ...nextSave.facts,
        {
          id: fAlloc.id,
          year: nextSave.year,
          season: nextSave.season,
          locationId: nextSave.characters[pc.id].locationId,
          involvedNpcIds: [pc.id, quest.giverNpcId],
          tags: ['quest_failed'],
          summary: `${pc.name}接下的「${quest.title}」最终功败垂成，委托人${quest.giverName}颇感失望。`,
          weight: 2,
        },
      ],
    };
    nextSave = appendEventLog(nextSave, {
      type: 'quest_failed',
      actorId: pc.id,
      summary: `委托【${quest.title}】以失败收场`,
      payload: { questId: quest.id },
    });
  } else {
    const nextIdx = archetype.stages.findIndex((s) => s.id === outcome.nextStageId);
    updatedQuests = nextSave.activeQuests.map((q) =>
      q.id === quest.id
        ? { ...q, currentStageId: outcome.nextStageId, stageIndex: nextIdx >= 0 ? nextIdx : q.stageIndex + 1 }
        : q,
    );
    nextSave = { ...nextSave, activeQuests: updatedQuests };
  }

  nextSave = recordStorytellerOutcome(nextSave, resolved.tier, Boolean(questEnded));

  // Shift location dynamic status tags (世态标签) when a quest reaches a decisive ending
  if (questEnded === 'completed' || questEnded === 'failed') {
    const isShady =
      Boolean(outcome.suppressBaseReputation) || (outcome.reputationDelta ?? 0) < 0;
    nextSave = applyQuestOutcomeLocationStatus(nextSave, quest, questEnded, isShady);
  }

  // Roleplaying through a character-trait disadvantage without spending fate awards +1 fate point (up to cap)
  const traitFlaw = typeof resolved.context.traitDisadvantage === 'string' ? resolved.context.traitDisadvantage : undefined;
  const pcForFlaw = nextSave.characters[pc.id];
  if (
    traitFlaw &&
    !resolved.usedFate &&
    resolved.rollMode === 'disadvantage' &&
    pcForFlaw &&
    pcForFlaw.status === 'alive' &&
    pcForFlaw.fatePoints < BASELINE.maxFatePoints
  ) {
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: { ...pcForFlaw, fatePoints: pcForFlaw.fatePoints + 1 },
      },
    };
    nextSave = appendEventLog(nextSave, {
      type: 'trait_roleplay',
      actorId: pc.id,
      locationId: pcForFlaw.locationId,
      summary: `顺从「${traitFlaw}」本性硬扛劣势检定，获得 1 点命运点`,
      payload: { trait: traitFlaw, via: 'disadvantage_accept' },
    });
    nextSave = appendNarrative(
      nextSave,
      'system',
      `【本性使然】虽因「${traitFlaw}」吃亏，但你坦然承受，获得 1 点命运点。`,
    );
  }

  const latestPcAfter = nextSave.characters[pc.id];
  const needsNearDeathCheck = latestPcAfter.hp <= 0;

  // Trigger combat only if player is still standing
  if (!needsNearDeathCheck && outcome.triggerCombat) {
    const chaosAtkBoost = nextSave.chaos === 'chaotic' ? 2 : nextSave.chaos === 'unrest' ? 1 : 0;
    const chaosHpBoost = nextSave.chaos === 'chaotic' ? 4 : nextSave.chaos === 'unrest' ? 2 : 0;
    nextSave = {
      ...nextSave,
      phase: 'combat',
      combatState: {
        enemyName: outcome.triggerCombat.enemyName,
        enemyHp: outcome.triggerCombat.enemyHp + chaosHpBoost,
        enemyMaxHp: outcome.triggerCombat.enemyHp + chaosHpBoost,
        enemyAttack: outcome.triggerCombat.enemyAttack + chaosAtkBoost,
        enemyDefense: outcome.triggerCombat.enemyDefense,
        round: 1,
        contextLabel: `${quest.title}途中遭遇${outcome.triggerCombat.enemyName}`,
        questContext: { questId: quest.id, stageId },
        log: [outcome.text],
      },
    };
  }

  return {
    save: nextSave,
    resolved,
    outcomeText: outcome.text,
    questEnded,
    needsNearDeathCheck,
  };
}

export function convertQuestsOnDeath(
  save: WorldSave,
  deceasedId: string,
  pack: EraPack,
): { save: WorldSave; createdHooks: LegacyQuestHook[] } {
  const deceased = save.characters[deceasedId];
  const active = save.activeQuests.filter((q) => q.status === 'active');
  if (!deceased || active.length === 0) {
    return { save, createdHooks: [] };
  }

  let nextSave = save;
  const createdHooks: LegacyQuestHook[] = [];
  const newFacts: WorldFact[] = [];

  for (const q of active) {
    const archetype = pack.questArchetypes.find((a) => a.id === q.archetypeId);
    const hookAlloc = allocateId(nextSave, 'lhook');
    nextSave = hookAlloc.save;
    const hook: LegacyQuestHook = {
      id: hookAlloc.id,
      originalQuestId: q.id,
      archetypeId: q.archetypeId,
      deceasedId,
      deceasedName: deceased.name,
      title: archetype?.legacyHookTitle ?? `替${deceased.name}续接：${q.title}`,
      summary:
        archetype?.legacyHookSummary ??
        `${deceased.name}生前未能办完「${q.title}」，委托人${q.giverName}仍在等待下文。`,
      targetLocationId: q.targetLocationId,
      giverNpcId: q.giverNpcId,
      accepted: false,
      dismissed: false,
    };
    createdHooks.push(hook);

    const factAlloc = allocateId(nextSave, 'fact');
    nextSave = factAlloc.save;
    newFacts.push({
      id: factAlloc.id,
      year: nextSave.year,
      season: nextSave.season,
      locationId: deceased.locationId,
      involvedNpcIds: [deceasedId, q.giverNpcId],
      tags: ['unfinished_quest', 'death'],
      summary: `${deceased.name}死于委托「${q.title}」途中，此事悬而未决。`,
      weight: 3,
    });
  }

  nextSave = {
    ...nextSave,
    activeQuests: nextSave.activeQuests.map((q) =>
      q.status === 'active' ? { ...q, status: 'abandoned_by_death' as const } : q,
    ),
    legacyHooks: [...nextSave.legacyHooks, ...createdHooks],
    facts: [...nextSave.facts, ...newFacts],
  };

  nextSave = appendEventLog(nextSave, {
    type: 'quests_converted_to_legacy',
    actorId: deceasedId,
    summary: `${deceased.name}生前未竟的 ${createdHooks.length} 桩委托已转为世界事实与遗愿钩子`,
  });

  return { save: nextSave, createdHooks };
}

export function acceptLegacyHookAsQuest(
  save: WorldSave,
  hookId: string,
  pack: EraPack,
): WorldSave {
  const hook = save.legacyHooks.find((h) => h.id === hookId && !h.accepted && !h.dismissed);
  if (!hook) return save;

  const archetype = pack.questArchetypes.find((a) => a.id === hook.archetypeId) ?? pack.questArchetypes[0];
  const isSelfGiver = hook.giverNpcId === save.activeCharacterId;
  const giver = isSelfGiver ? undefined : save.characters[hook.giverNpcId];
  const offer: QuestOffer = {
    archetypeId: archetype.id,
    title: `【遗愿】${hook.title}`,
    summary: hook.summary,
    giverNpcId: isSelfGiver ? hook.deceasedId : hook.giverNpcId,
    giverName: isSelfGiver ? `${hook.deceasedName}遗托` : (giver?.name ?? '故人委托'),
    hookText: `这是${hook.deceasedName}生前未能办完的托付。`,
    targetLocationId: hook.targetLocationId,
    difficultyLabel: '普通',
    rewardMoney: archetype.rewardMoney,
  };

  let nextSave: WorldSave = {
    ...save,
    legacyHooks: save.legacyHooks.map((h) => (h.id === hookId ? { ...h, accepted: true } : h)),
  };
  nextSave = acceptQuest(nextSave, offer, pack);
  return nextSave;
}

export function pickRandomAdultDomain(save: WorldSave): { domain: 'weather' | 'war' | 'wildlife' | 'health'; save: WorldSave } {
  const [domain, nextRng] = pickOne(save.rngState, ['weather', 'war', 'wildlife', 'health'] as const);
  return { domain, save: { ...save, rngState: nextRng } };
}

/**
 * Dynamically derives the legal nextStageIds for the active stage of a quest directly
 * from the archetype definition (plus staying on the current stage), ensuring free actions
 * never invent invalid transitions or break the Phase 1 quest state machine.
 */
export function getLegalQuestExits(quest: ActiveQuest, pack: EraPack): string[] {
  const archetype = pack.questArchetypes.find((a) => a.id === quest.archetypeId);
  const stage = archetype?.stages.find((s) => s.id === quest.currentStageId);
  if (!stage) return ['COMPLETE', 'FAIL'];

  const exits = new Set<string>([stage.id]);
  for (const opt of stage.options) {
    for (const tier of ['crit_failure', 'failure', 'success', 'crit_success'] as const) {
      exits.add(opt.outcomes[tier].nextStageId);
    }
  }
  return Array.from(exits);
}

/**
 * Shifts the destination location's dynamic status tags (世态标签) when a quest reaches a decisive ending.
 * Shared by standard quest stage commits and free-action quest resolutions.
 */
export function applyQuestOutcomeLocationStatus(
  save: WorldSave,
  quest: ActiveQuest,
  questEnded: 'completed' | 'failed',
  isShady = false,
): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  const targetLocId = quest.targetLocationId || pc?.locationId;
  if (!targetLocId) return save;

  let nextSave = save;
  const archetypeId = quest.archetypeId;
  if (archetypeId === 'q_hunt' || archetypeId === 'q_rescue' || archetypeId === 'q_escort') {
    nextSave = applyLocationStatusTag(
      nextSave,
      targetLocId,
      questEnded === 'completed' ? 'peaceful_order' : 'bandit_plague',
      questEnded === 'completed'
        ? `【${quest.title}】告捷，匪兽之患暂歇`
        : `【${quest.title}】失利，沿途匪患愈炽`,
    );
  } else if (
    archetypeId === 'q_investigate' ||
    archetypeId === 'q_dispute' ||
    archetypeId === 'q_vengeance'
  ) {
    if (questEnded === 'completed' && !isShady) {
      nextSave = applyLocationStatusTag(
        nextSave,
        targetLocId,
        'folk_gratitude',
        `【${quest.title}】公道得伸，乡里义声传扬`,
      );
    } else {
      nextSave = applyLocationStatusTag(
        nextSave,
        targetLocId,
        'corrupt_rule',
        questEnded === 'completed'
          ? `【${quest.title}】暗中纵凶，地头歪风愈甚`
          : `【${quest.title}】未能伸张，恶势趁机坐大`,
      );
    }
  } else if (archetypeId === 'q_delivery' && questEnded === 'completed') {
    nextSave = applyLocationStatusTag(
      nextSave,
      targetLocId,
      'trade_boom',
      `【${quest.title}】如期交割，商路信誉大振`,
    );
  } else if (archetypeId === 'q_heal') {
    nextSave = applyLocationStatusTag(
      nextSave,
      targetLocId,
      questEnded === 'completed' ? 'folk_gratitude' : 'famine_strain',
      questEnded === 'completed'
        ? `【${quest.title}】济世救人，乡民感念`
        : `【${quest.title}】未能止疫，民生吃紧`,
    );
  } else if ((archetypeId === 'q_missing' || archetypeId === 'q_relic') && questEnded === 'completed') {
    nextSave = applyLocationStatusTag(
      nextSave,
      targetLocId,
      'folk_gratitude',
      `【${quest.title}】圆满收场，乡邻传为美谈`,
    );
  }

  // Shift clout of one local group based on decisive quest outcome
  const localGroups = (nextSave.groupCards ?? []).filter((g) => g.locationId === targetLocId);
  if (localGroups.length > 0) {
    const isOrderWin = questEnded === 'completed' && !isShady;
    const outlawGroup = localGroups.find((g) => /[帮漕匪寨盗黑绿林]/.test(g.name));
    const civicGroup = localGroups.find((g) => !/[帮漕匪寨盗黑绿林]/.test(g.name)) ?? localGroups[0];
    if (isOrderWin) {
      nextSave = shiftGroupClout(nextSave, civicGroup.id, 1, `委托【${quest.title}】告捷`);
    } else if (outlawGroup) {
      nextSave = shiftGroupClout(nextSave, outlawGroup.id, 1, `委托【${quest.title}】失利令局势松动`);
    } else {
      nextSave = shiftGroupClout(nextSave, civicGroup.id, -1, `委托【${quest.title}】受挫`);
    }
  }

  return nextSave;
}
