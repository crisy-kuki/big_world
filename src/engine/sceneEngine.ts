import type { TranslatedFreeAction } from '@/types/ai';
import type { Character, Condition } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { SceneAction, SceneView } from '@/types/scene';
import type { WorldFact, WorldSave } from '@/types/world';
import {
  BASELINE,
  computeMaxHp,
  computeNearDeathDc,
  SKILL_DEFAULT_ATTRIBUTE,
} from './constants';
import { resolvePendingRoll, startSkillCheck } from './dice';
import { allocateId, appendEventLog, appendNarrative } from './eventLog';
import { defaultNarrator, type NarratorPort } from './narrator';
import { nextFloat, nextInt } from './prng';
import { generateQuestOffers, getLegalQuestExits, pickRandomAdultDomain } from './questEngine';
import { evaluateStoryteller, recordStorytellerOutcome } from './storyteller';
import { advanceDays, recordSkillExperience } from './timeAndSim';
import { rollAdultWorldDice } from './worldDice';
import { promoteShallowNpc } from './worldGen';

export function triggerNearDeathCheck(save: WorldSave, cause: string): WorldSave {
  const pc = save.characters[save.activeCharacterId];
  if (!pc) return save;
  const scarCount = pc.conditions.filter((c) => c.kind === 'scar' || c.kind === 'chronic').length;
  const dc = computeNearDeathDc(pc.hp, scarCount);
  const diff = dc >= 19 ? 'extreme' : dc >= 16 ? 'hard' : 'normal';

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
  decision: 'accept' | 'reroll' | 'shift_tier',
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
    nextMoney = 0;
    nextHp = Math.max(1, pc.hp - 1);
    costNote = '囊中羞涩只得露宿赶路，耗去些许精力（HP -1）';
  }

  let nextSave: WorldSave = {
    ...save,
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
    },
  };

  nextSave = advanceDays(nextSave, road.days, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'travel',
    actorId: pc.id,
    locationId: destLocationId,
    summary: `耗时 ${road.days} 日赶赴【${dest.name}】（${costNote}）`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `你跋涉 ${road.days} 日抵达【${dest.name}】（${costNote}）。${dest.description}`,
  );

  // Storyteller travel world-dice trigger
  const directive = evaluateStoryteller(nextSave);
  const triggerProb = Math.min(0.75, directive.worldDiceChance + (road.danger - 1) * 0.12);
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

  return nextSave;
}

export function performRest(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法休整。');
  const pc = save.characters[save.activeCharacterId];
  const loc = save.map.locations.find((l) => l.id === pc.locationId);
  const isWild = loc?.kind === 'wilderness';
  const cost = isWild ? 0 : BASELINE.restCost;
  const heal = isWild ? 2 : BASELINE.restHeal;

  if (!isWild && pc.money < cost) {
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
    summary: isWild ? `野外露宿 ${BASELINE.restDays} 日，恢复 ${heal} HP` : `客栈休整 ${BASELINE.restDays} 日，花 ${cost} 钱恢复 ${heal} HP`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    isWild
      ? `你在荒野歇脚亭将就歇了 ${BASELINE.restDays} 日，勉强恢复些气力（HP +${heal}）。`
      : `你在客栈安稳歇息 ${BASELINE.restDays} 日，花费 ${cost} 钱，精神大为好转（HP +${heal}）。`,
  );
  return nextSave;
}

export function performHeal(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法就医。');
  const pc = save.characters[save.activeCharacterId];
  if (pc.money < BASELINE.clinicCost) {
    throw new Error(`医馆疗伤需 ${BASELINE.clinicCost} 钱，手头银两不足。`);
  }
  const medBonus = pc.skills.medicine >= 1 ? 2 : 0;
  const heal = BASELINE.clinicHeal + medBonus;

  let nextSave: WorldSave = {
    ...save,
    characters: {
      ...save.characters,
      [pc.id]: {
        ...pc,
        money: pc.money - BASELINE.clinicCost,
        hp: Math.min(pc.maxHp, pc.hp + heal),
      },
    },
  };
  nextSave = advanceDays(nextSave, BASELINE.clinicDays, pack);
  nextSave = appendEventLog(nextSave, {
    type: 'heal',
    actorId: pc.id,
    locationId: pc.locationId,
    summary: `医馆诊治 ${BASELINE.clinicDays} 日，花 ${BASELINE.clinicCost} 钱恢复 ${heal} HP`,
  });
  nextSave = appendNarrative(
    nextSave,
    'narration',
    `郎中为你敷药煎汤，调理 ${BASELINE.clinicDays} 日（花 ${BASELINE.clinicCost} 钱），伤势大愈（HP +${heal}）。`,
  );
  return nextSave;
}

export function performOddJob(save: WorldSave, pack: EraPack): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法做短工。');
  const pc = save.characters[save.activeCharacterId];
  const [reward, r1] = nextInt(save.rngState, BASELINE.oddJobMinReward, BASELINE.oddJobMaxReward);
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
  return nextSave;
}

export function talkToNpc(
  save: WorldSave,
  npcId: string,
  intent: 'ask' | 'rumor' | 'gift' | 'trade' | 'quest' | 'intimidate',
  pack: EraPack,
): WorldSave {
  if (save.phase !== 'adult' || save.pendingRoll) throw new Error('当前无法与人交谈。');
  let nextSave = save;
  if (nextSave.characters[npcId]?.depth === 'shallow') {
    nextSave = promoteShallowNpc(nextSave, npcId, pack);
  }
  const pc = nextSave.characters[nextSave.activeCharacterId];
  const npc = nextSave.characters[npcId];
  if (!npc || npc.status !== 'alive') throw new Error('对方已不在此世。');

  const upsertAffinity = (ch: Character, targetId: string, delta: number): Character => {
    const existing = ch.relationships.find((r) => r.targetId === targetId);
    if (existing) {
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
      relationships: [...ch.relationships, { targetId, type: 'acquaintance', affinity: delta }],
    };
  };

  if (intent === 'ask') {
    const msg = `你与${npc.name}（${npc.occupation}，性格：${npc.traits.join('、')}）攀谈片刻。对方言谈间流露出近来心愿是「${npc.goal}」。`;
    nextSave = {
      ...nextSave,
      characters: {
        ...nextSave.characters,
        [pc.id]: upsertAffinity(pc, npc.id, 3),
        [npc.id]: upsertAffinity(npc, pc.id, 3),
      },
    };
    nextSave = appendNarrative(nextSave, 'dialogue', msg);
    return appendEventLog(nextSave, { type: 'talk_npc', actorId: pc.id, summary: `与${npc.name}寒暄交谈` });
  }

  if (intent === 'rumor') {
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
      const latestFact = nextSave.facts[nextSave.facts.length - 1];
      nextSave = appendNarrative(
        nextSave,
        'dialogue',
        `${npc.name}摇头叹道：“近日坊间都在传：${latestFact?.summary ?? '世道虽平，暗流未歇。'}”`,
      );
    }
    return appendEventLog(nextSave, { type: 'rumor_npc', actorId: pc.id, summary: `向${npc.name}打听消息` });
  }

  if (intent === 'gift') {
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
    return appendEventLog(nextSave, { type: 'gift_npc', actorId: pc.id, summary: `赠礼予${npc.name}` });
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
          hp: med.category === 'medicine' ? Math.min(pc.maxHp, pc.hp + 5) : pc.hp,
          inventory: [...pc.inventory, { id: alloc.id, ...med }],
        },
      },
    };
    nextSave = appendNarrative(
      nextSave,
      'dialogue',
      `你花 ${med.value} 钱向${npc.name}买下「${med.name}」${med.category === 'medicine' ? '并顺手敷上伤药（HP +5）' : ''}。`,
    );
    return appendEventLog(nextSave, { type: 'trade_npc', actorId: pc.id, summary: `向${npc.name}购入${med.name}` });
  }

  if (intent === 'intimidate') {
    return startSkillCheck(nextSave, {
      purpose: 'adult_action',
      label: `威慑${npc.name}套问隐秘`,
      actorId: pc.id,
      attribute: 'charm',
      skill: 'intimidate',
      difficulty: 'normal',
      context: { action: 'intimidate_npc', npcId: npc.id },
      preview: {
        crit_success: '大成功：对方慑于你的气势，和盘托出隐秘并献上钱财。',
        success: '成功：套出对方的隐秘，但结下怨隙。',
        failure: '失败：对方毫不买账，你名声受损。',
        crit_failure: '大失败：激怒对方，招来纠缠与斥骂。',
      },
    });
  }

  // intent === 'quest'
  const offers = generateQuestOffers(nextSave, pack, npc.id, 1);
  if (offers.length === 0) {
    return appendNarrative(nextSave, 'dialogue', `${npc.name}摆手道：“眼下倒无急事相托，日后再来吧。”`);
  }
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

  return startSkillCheck(save, {
    purpose: 'adult_action',
    label: `自由行动 · ${translated.label}`,
    actorId: pc.id,
    attribute: translated.attribute,
    skill: translated.skill,
    difficulty: translated.difficulty,
    context: {
      action: 'free_action',
      isFreeAction: true,
      translated: translated as unknown as Record<string, unknown>,
    },
    preview: translated.outcomePreview,
  });
}

export function commitAdultActionRoll(
  save: WorldSave,
  rollId: string,
  decision: 'accept' | 'reroll' | 'shift_tier',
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

    // Apply clamped whitelist side effects (max 2)
    for (const se of (translated.sideEffects ?? []).slice(0, 2)) {
      if (se.kind === 'moneyDelta') {
        const clamped = Math.max(-80, Math.min(80, se.amount));
        if (isSuccess || clamped < 0) {
          nextMoney = Math.max(0, nextMoney + clamped);
        }
      } else if (se.kind === 'hpDelta') {
        const clamped = Math.max(-5, Math.min(3, se.amount));
        if (!isSuccess || clamped > 0) {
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
          const delta = isSuccess ? clamped : -Math.abs(Math.min(10, clamped));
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
    if (tier === 'crit_failure' && nextHp === pc.hp && nextMoney === pc.money) {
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

    // Advance active quest via dynamically validated legal nextStageId
    if (translated.questId && translated.questExitMapping && pack) {
      const quest = nextSave.activeQuests.find((q) => q.id === translated.questId && q.status === 'active');
      if (quest) {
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
            });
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
    let nextRep = pc.reputation;
    let text = '';
    if (resolved.tier === 'crit_success') {
      nextMoney += 40;
      nextRep -= 4;
      text = `${npc.name}脸色发白，颤声道出隐秘「${npc.secret}」，还塞给你 40 钱求你闭口。`;
    } else if (resolved.tier === 'success') {
      nextRep -= 6;
      text = `${npc.name}迫于压力吐露了隐秘「${npc.secret}」，望你的眼神满是忌惮。`;
    } else if (resolved.tier === 'failure') {
      nextRep -= 8;
      text = `${npc.name}冷笑一声转身离去，周遭路人对你指指点点（名声 -8）。`;
    } else {
      nextRep -= 12;
      text = `${npc.name}高声叫嚷引来乡邻围观，你只得灰头土脸退开（名声 -12）。`;
    }

    let nextSave: WorldSave = {
      ...afterResolve,
      characters: {
        ...afterResolve.characters,
        [pc.id]: {
          ...pc,
          money: nextMoney,
          reputation: Math.max(BASELINE.reputationMin, nextRep),
        },
      },
    };
    nextSave = appendNarrative(nextSave, 'dialogue', text);
    return { save: nextSave, needsNearDeathCheck: false, cause: '' };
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
    flee: { label: '抽身撤离战团', attr: 'agility' as const, skill: 'survival' as const, dc: 12 },
    parley: { label: '喝止劝说停手', attr: 'charm' as const, skill: 'persuasion' as const, dc: 14 },
  };
  const spec = skillMap[stance];
  return startSkillCheck(save, {
    purpose: 'combat',
    label: spec.label,
    actorId: save.activeCharacterId,
    attribute: spec.attr,
    skill: spec.skill,
    difficulty: spec.dc >= 16 ? 'hard' : spec.dc >= 13 ? 'normal' : 'easy',
    customDc: spec.dc,
    context: { stance },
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
  decision: 'accept' | 'reroll' | 'shift_tier',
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
      const dmg = resolved.tier === 'crit_failure' ? combat.enemyAttack + 3 : combat.enemyAttack + 1;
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
      const taken = stance === 'defend' ? Math.max(1, combat.enemyAttack) : combat.enemyAttack + 2;
      playerHp -= taken;
      logLine = `招式落空，反被${combat.enemyName}所伤（HP -${taken}）。`;
    } else {
      const taken = combat.enemyAttack + 4;
      playerHp -= taken;
      logLine = `脚下一滑露出大破绽，遭${combat.enemyName}狠狠一击（HP -${taken}）！`;
    }
  }

  let nextSave: WorldSave = {
    ...afterResolve,
    characters: {
      ...afterResolve.characters,
      [pc.id]: { ...pc, hp: playerHp },
    },
  };
  nextSave = appendNarrative(nextSave, 'narration', logLine);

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

  if (b.kind === 'notice') {
    const offers = generateQuestOffers(save, pack, undefined, 2);
    const text =
      offers.length > 0
        ? `你在「${b.name}」前驻足细看，上面贴着 ${offers.length} 份委托：${offers.map((o) => `【${o.title}】（${o.rewardMoney}钱）`).join('、')}。`
        : `「${b.name}」上只剩几张褪色的旧榜文，暂未见新委托。`;
    return appendNarrative(save, 'narration', text);
  }

  const latestFact = save.facts[save.facts.length - 1];
  return appendNarrative(
    save,
    'narration',
    `你步入「${b.name}」小坐打探，听见有人议论：${latestFact?.summary ?? '近日城中一切如常。'}`,
  );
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
  const activeQuest = save.activeQuests.find((q) => q.status === 'active');
  const availableQuestOffers =
    save.phase === 'adult' && !activeQuest ? generateQuestOffers(save, pack, undefined, 2) : [];

  const actions: SceneAction[] = [];
  let activeQuestHeading: string | undefined;
  let activeQuestDescription: string | undefined;

  if (save.phase === 'combat' && save.combatState) {
    actions.push(
      { id: 'c_attack', label: '挥击压制', kind: 'combat', attribute: 'physique', skill: 'combat', difficulty: 'normal', payload: { stance: 'attack' } },
      { id: 'c_defend', label: '守势周旋', kind: 'combat', attribute: 'physique', skill: 'combat', difficulty: 'easy', payload: { stance: 'defend' } },
      { id: 'c_flee', label: '抽身脱逃', kind: 'combat', attribute: 'agility', skill: 'survival', difficulty: 'normal', payload: { stance: 'flee' } },
      { id: 'c_parley', label: '喝止劝说', kind: 'combat', attribute: 'charm', skill: 'persuasion', difficulty: 'normal', payload: { stance: 'parley' } },
    );
  } else if (save.phase === 'aftermath' && save.aftermathState) {
    const af = save.aftermathState;
    actions.push(
      { id: 'af_bury', label: `收敛安葬${af.deceasedName}并立坟`, kind: 'aftermath', payload: { verb: 'bury' } },
      { id: 'af_loot', label: '检视并取走遗物', kind: 'aftermath', payload: { verb: 'loot' } },
      { id: 'af_report', label: '报知官府或乡邻', kind: 'aftermath', payload: { verb: 'report' } },
    );
    if (af.legacyHook) {
      actions.push({
        id: 'af_legacy',
        label: `接下遗愿：${af.legacyHook.title}`,
        kind: 'aftermath',
        payload: { verb: 'accept_legacy' },
      });
    }
    actions.push({ id: 'af_leave', label: '置之不理，转身离去', kind: 'aftermath', payload: { verb: 'leave' } });
  } else if (save.phase === 'adult') {
    if (activeQuest) {
      const archetype = pack.questArchetypes.find((a) => a.id === activeQuest.archetypeId);
      const stage = archetype?.stages.find((s) => s.id === activeQuest.currentStageId);
      if (stage) {
        const targetName =
          save.map.locations.find((l) => l.id === activeQuest.targetLocationId)?.name ?? '目的地';
        activeQuestHeading = `委托 · ${activeQuest.title}（${stage.title}）`;
        activeQuestDescription = stage.description.replace(/\{target\}/g, targetName);
        for (const opt of stage.options) {
          actions.push({
            id: `q_${activeQuest.id}_${opt.id}`,
            label: opt.label,
            kind: 'quest',
            attribute: opt.attribute ?? (opt.skill ? SKILL_DEFAULT_ATTRIBUTE[opt.skill] : 'mind'),
            skill: opt.skill,
            difficulty: opt.difficulty,
            payload: { questId: activeQuest.id, optionId: opt.id },
          });
        }
      }
    } else {
      // Offer quests directly if present
      for (const offer of availableQuestOffers.slice(0, 2)) {
        actions.push({
          id: `accept_${offer.archetypeId}`,
          label: `接下委托：${offer.title}（${offer.rewardMoney}钱）`,
          kind: 'accept_quest',
          payload: { offer },
        });
      }
    }

    // Trace interactions at current location
    for (const tr of localTraces.slice(0, 2)) {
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

    // Generic survival / pacing actions
    const isWild = loc.kind === 'wilderness';
    actions.push({
      id: 'act_rest',
      label: isWild ? '荒野露宿歇息' : '客栈休整',
      kind: 'rest',
      costMoney: isWild ? 0 : BASELINE.restCost,
      costDays: BASELINE.restDays,
      disabled: !isWild && pc.money < BASELINE.restCost,
      disabledReason: '银两不足',
      payload: {},
    });
    if (!isWild) {
      actions.push({
        id: 'act_heal',
        label: '医馆疗伤',
        kind: 'heal',
        costMoney: BASELINE.clinicCost,
        costDays: BASELINE.clinicDays,
        disabled: pc.money < BASELINE.clinicCost,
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

  return {
    phase: save.phase,
    locationId: loc.id,
    locationName: loc.name,
    heading: bundle.heading,
    narration: bundle.narration,
    presentNpcIds: presentNpcs.map((n) => n.id),
    actions: bundle.actions,
    pendingRoll: save.pendingRoll,
    lastResolvedRoll: save.lastResolvedRoll,
    freeInputDisabledReason: BASELINE.freeInputDisabledReason,
    availableQuestOffers,
  };
}
