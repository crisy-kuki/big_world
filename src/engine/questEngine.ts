import type { Character } from '@/types/character';
import type { EraPack, QuestArchetype } from '@/types/era';
import type { ActiveQuest, LegacyQuestHook, QuestOffer } from '@/types/scene';
import type { LegendEntry, ResolvedRoll, WorldFact, WorldSave } from '@/types/world';
import { BASELINE, DIFFICULTY_LABELS } from './constants';
import { resolvePendingRoll, startSkillCheck } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { pickOne } from './prng';
import { evaluateStoryteller, recordStorytellerOutcome } from './storyteller';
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

  const localFullNpcs = Object.values(save.characters).filter(
    (c) =>
      c.status === 'alive' &&
      c.depth === 'full' &&
      !c.isPlayerControlled &&
      c.locationId === pc.locationId,
  );
  const allFullNpcs =
    localFullNpcs.length > 0
      ? localFullNpcs
      : Object.values(save.characters).filter(
          (c) => c.status === 'alive' && c.depth === 'full' && !c.isPlayerControlled,
        );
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
    const giver = specificGiverId
      ? save.characters[specificGiverId] ?? allFullNpcs[0]
      : allFullNpcs[(offset + i) % allFullNpcs.length];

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

    offers.push({
      archetypeId: archetype.id,
      title: fillTemplate(archetype.titleTemplate, vars),
      summary: fillTemplate(archetype.summaryTemplate, vars),
      giverNpcId: giver.id,
      giverName: giver.name,
      hookText: buildPersonalHook(save, archetype, pc, giver),
      targetLocationId: targetLoc.id,
      difficultyLabel: DIFFICULTY_LABELS[directive.preferredDifficulty],
      rewardMoney: archetype.rewardMoney,
    });
  }

  return offers;
}

export function acceptQuest(save: WorldSave, offer: QuestOffer, pack: EraPack): WorldSave {
  const archetype = pack.questArchetypes.find((a) => a.id === offer.archetypeId);
  if (!archetype) {
    throw new Error(`找不到任务原型：${offer.archetypeId}`);
  }
  if (save.activeQuests.some((q) => q.status === 'active' && q.archetypeId === offer.archetypeId)) {
    throw new Error('已在执行同类委托，请先了结当前事务。');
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
    rewardMoney: archetype.rewardMoney,
    rewardReputation: archetype.rewardReputation,
    rewardSkill: archetype.rewardSkill,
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

export function startQuestOption(
  save: WorldSave,
  questId: string,
  optionId: string,
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult') {
    throw new Error('当前阶段无法推进任务行动。');
  }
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

  return startSkillCheck(save, {
    purpose: 'quest',
    label: `${quest.title} · ${option.label}`,
    actorId: save.activeCharacterId,
    attribute: option.attribute,
    skill: option.skill,
    difficulty: option.difficulty,
    context: { questId, stageId: stage.id, optionId },
    preview: {
      crit_success: '大成功：化险为夷并有额外收获。',
      success: '成功：顺利推进委托进展。',
      failure: '失败：付出代价或另生波折，但故事继续。',
      crit_failure: '大失败：局势急转直下，可能负伤、破财或陷入死斗。',
    },
  });
}

function checkWishCompletion(save: WorldSave): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc || !pc.wish || pc.wish.completed) return save;

  let done = false;
  if (pc.wish.kind === 'wealth' && pc.money >= (pc.wish.targetAmount ?? 350)) done = true;
  if (pc.wish.kind === 'renown' && pc.reputation >= (pc.wish.targetAmount ?? 30)) done = true;
  if (
    (pc.wish.kind === 'find_kin' || pc.wish.kind === 'avenge' || pc.wish.kind === 'relic' || pc.wish.kind === 'peace') &&
    save.completedQuestIds.length >= 2
  ) {
    done = true;
  }

  if (!done) return save;

  const updatedPc: Character = {
    ...pc,
    wish: { ...pc.wish, completed: true },
    fatePoints: Math.min(BASELINE.maxFatePoints, pc.fatePoints + 1),
  };
  let nextSave: WorldSave = {
    ...save,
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
  nextSave = { ...nextSave, legends: [...nextSave.legends, legend] };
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
  decision: 'accept' | 'reroll' | 'shift_tier',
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

  let nextHp = pc.hp + (outcome.hpDelta ?? 0);
  nextHp = Math.min(pc.maxHp, nextHp);
  const nextMoney = Math.max(0, pc.money + (outcome.moneyDelta ?? 0));
  const nextRep = Math.max(
    BASELINE.reputationMin,
    Math.min(BASELINE.reputationMax, pc.reputation + (outcome.reputationDelta ?? 0)),
  );

  nextSave = {
    ...nextSave,
    characters: {
      ...nextSave.characters,
      [pc.id]: {
        ...pc,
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

  if (outcome.nextStageId === 'COMPLETE') {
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
      summary: `完成委托【${quest.title}】，得酬银 ${quest.rewardMoney} 钱、名声 +${quest.rewardReputation}`,
      payload: { questId: quest.id },
    });
    nextSave = appendNarrative(
      nextSave,
      'event',
      `【委托完成】「${quest.title}」告一段落，获得 ${quest.rewardMoney} 钱与 ${quest.rewardReputation} 点名声。你可以趁机度过一次「流年」，看看世事流转。`,
    );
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

  const latestPcAfter = nextSave.characters[pc.id];
  const needsNearDeathCheck = latestPcAfter.hp <= 0;

  // Trigger combat only if player is still standing
  if (!needsNearDeathCheck && outcome.triggerCombat) {
    nextSave = {
      ...nextSave,
      phase: 'combat',
      combatState: {
        enemyName: outcome.triggerCombat.enemyName,
        enemyHp: outcome.triggerCombat.enemyHp,
        enemyMaxHp: outcome.triggerCombat.enemyHp,
        enemyAttack: outcome.triggerCombat.enemyAttack,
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
  const giver = save.characters[hook.giverNpcId];
  const offer: QuestOffer = {
    archetypeId: archetype.id,
    title: `【遗愿】${hook.title}`,
    summary: hook.summary,
    giverNpcId: hook.giverNpcId,
    giverName: giver?.name ?? '故人委托',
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
