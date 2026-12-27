import { loadAncientEraPack } from '@/data/ancient';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import type { SceneAction } from '@/types/scene';
import type { ChaosLevel, WorldDomain, WorldSave } from '@/types/world';

export interface LifeRecord {
  generation: number;
  name: string;
  route: 'initial' | 'takeover' | 'reincarnate';
  startAge: number;
  deathAge: number;
  cause: string;
  moneyAtDeath: number;
  reputationAtDeath: number;
  hadWish: boolean;
  wishCompleted: boolean;
  encounteredPredecessorTrace: boolean;
  questsCompletedThisLife: number;
}

export interface BalanceSimulationReport {
  seed: string;
  chaos: ChaosLevel;
  generationsCompleted: number;
  totalYearsElapsed: number;
  takeoverCount: number;
  reincarnateCount: number;
  avgLifespan: number;
  avgReincarnateLifespan: number;
  avgTakeoverLifespan: number;
  causeDistribution: Record<string, number>;
  oldAgeDeathRatio: number;
  earlyDeathUnder35Ratio: number;
  medianMoney: number;
  p90Money: number;
  medianReputation: number;
  wishCompletionRate: number;
  predecessorTraceEncounterRate: number;
  populationMin: number;
  populationMax: number;
  populationAvg: number;
  totalTraces: number;
  totalLegends: number;
  lives: LifeRecord[];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function categorizeCause(cause: string): string {
  if (cause.includes('寿终') || cause.includes('年迈')) return '寿终正寝';
  if (cause.includes('交锋') || cause.includes('围殴') || cause.includes('战')) return '交锋战死';
  if (cause.includes('委托')) return '委托遇险';
  if (cause.includes('隐患')) return '隐患发作';
  return '世道天灾/其他';
}

function countLivingCoreNpcs(save: WorldSave): number {
  return Object.values(save.characters).filter(
    (c) => c.status === 'alive' && c.depth === 'full' && !c.isPlayerControlled,
  ).length;
}

function scoreCheckAction(act: SceneAction): number {
  const mod = act.modifier ?? 0;
  const dc = act.dc ?? 13;
  const modeBonus = act.rollMode === 'advantage' ? 3.5 : act.rollMode === 'disadvantage' ? -3.5 : 0;
  return mod - dc + modeBonus;
}

export function runBalanceSimulation(options?: {
  seed?: string;
  chaos?: ChaosLevel;
  generations?: number;
  presetId?: string;
  useFateOnLongevity?: boolean;
}): BalanceSimulationReport {
  const seed = options?.seed ?? 'balance-100gen-v1';
  const chaos = options?.chaos ?? 'unrest';
  const targetGenerations = options?.generations ?? 100;
  const useFateOnLongevity = options?.useFateOnLongevity ?? true;
  const pack = loadAncientEraPack();

  let save = createWorld(
    {
      seed,
      eraId: 'ancient',
      presetId: options?.presetId ?? pack.presets[0].id,
      chaos,
    },
    pack,
  );
  const startYear = save.year;
  save = spawnNewborn(save, pack);

  const lives: LifeRecord[] = [];
  const popSamples: number[] = [countLivingCoreNpcs(save)];
  const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];

  let currentRoute: 'initial' | 'takeover' | 'reincarnate' = 'initial';
  let currentStartAge = 0;
  let currentEncounteredTrace = false;
  let completedQuestsAtLifeStart = save.completedQuestIds.length;
  let stepsSincePassingYears = 0;
  let totalSteps = 0;
  const maxTotalSteps = targetGenerations * 240;

  while (lives.length < targetGenerations && totalSteps < maxTotalSteps) {
    totalSteps++;

    // Track whether active PC visits any predecessor trace
    const pc = save.characters[save.activeCharacterId];
    if (
      pc &&
      save.phase !== 'infancy' &&
      save.phase !== 'death_settlement' &&
      save.traces.some((t) => t.locationId === pc.locationId && t.ownerCharacterId !== pc.id)
    ) {
      currentEncounteredTrace = true;
    }

    // 1. Resolve pending rolls
    if (save.pendingRoll) {
      const pr = save.pendingRoll;
      let decision: 'accept' | 'reroll' | 'shift_tier' = 'accept';
      if (pr.canUseFate && pc && pc.fatePoints > 0) {
        if (
          (pr.purpose === 'near_death' || (useFateOnLongevity && pr.purpose === 'longevity')) &&
          (pr.tier === 'failure' || pr.tier === 'crit_failure')
        ) {
          decision = 'shift_tier';
        } else if (
          (pr.purpose === 'combat' || pr.purpose === 'quest') &&
          (pr.tier === 'crit_failure' || (pr.tier === 'failure' && pc.fatePoints >= 2))
        ) {
          decision = 'shift_tier';
        }
      }
      save = dispatchGameCommand(
        save,
        { type: 'RESOLVE_PENDING_ROLL', rollId: pr.rollId, decision },
        pack,
      ).save;
      continue;
    }

    // 2. Infancy
    if (save.phase === 'infancy' && save.infancyState) {
      const inf = save.infancyState;
      if (save.generation >= 2 && inf.round === 1 && !inf.quickEchoUsed && save.generation % 2 === 0) {
        save = dispatchGameCommand(save, { type: 'INFANCY_QUICK_ECHO' }, pack).save;
        continue;
      }
      const opt = inf.pendingChoiceOptions?.[0];
      const domain = opt?.domain ?? domains[(inf.round + save.generation) % domains.length];
      save = dispatchGameCommand(
        save,
        { type: 'INFANCY_CHOOSE_DOMAIN', domain, choiceId: opt?.id },
        pack,
      ).save;
      continue;
    }

    // 3. Passing years confirmation
    if (save.phase === 'passing_years') {
      popSamples.push(countLivingCoreNpcs(save));
      stepsSincePassingYears = 0;
      save = dispatchGameCommand(save, { type: 'CONFIRM_PASSING_YEARS' }, pack).save;
      continue;
    }

    // 4. Death settlement: record life & alternate takeover / reincarnate
    if (save.phase === 'death_settlement' && save.deathSettlementState) {
      const ds = save.deathSettlementState;
      const deceased = save.characters[ds.deceasedId];
      const bio = save.biographies.find((b) => b.id === ds.biographyId);
      const deathAge = bio ? bio.deathYear - bio.birthYear : save.year - deceased.birthYear;

      lives.push({
        generation: save.generation,
        name: deceased.name,
        route: currentRoute,
        startAge: currentStartAge,
        deathAge,
        cause: ds.cause,
        moneyAtDeath: deceased.money,
        reputationAtDeath: deceased.reputation,
        hadWish: Boolean(deceased.wish),
        wishCompleted: Boolean(bio?.wishCompleted),
        encounteredPredecessorTrace: currentEncounteredTrace,
        questsCompletedThisLife: save.completedQuestIds.length - completedQuestsAtLifeStart,
      });
      popSamples.push(countLivingCoreNpcs(save));

      if (lives.length >= targetGenerations) break;

      const useTakeover = lives.length % 2 === 1 && ds.candidates.length > 0;
      if (useTakeover) {
        const cand = ds.candidates[0];
        save = dispatchGameCommand(
          save,
          { type: 'CHOOSE_TAKEOVER', candidateId: cand.characterId },
          pack,
        ).save;
        currentRoute = 'takeover';
        const nextPc = save.characters[save.activeCharacterId];
        currentStartAge = save.year - nextPc.birthYear;
      } else {
        save = dispatchGameCommand(save, { type: 'CHOOSE_REINCARNATE' }, pack).save;
        currentRoute = 'reincarnate';
        currentStartAge = 0;
      }
      currentEncounteredTrace = false;
      completedQuestsAtLifeStart = save.completedQuestIds.length;
      stepsSincePassingYears = 0;
      continue;
    }

    // 5. Aftermath
    if (save.phase === 'aftermath') {
      const scene = buildCurrentScene(save, pack);
      const bury = scene.actions.find((a) => a.id === 'af_bury');
      const loot = scene.actions.find((a) => a.id === 'af_loot');
      const legacy = scene.actions.find((a) => a.payload.verb === 'accept_legacy' && !a.disabled);
      const chosen = bury ?? loot ?? legacy;
      if (chosen) {
        save = dispatchGameCommand(
          save,
          {
            type: 'AFTERMATH_ACTION', verb: chosen.payload.verb as 'bury' | 'loot' | 'accept_legacy',
            hookId: typeof chosen.payload.hookId === 'string' ? chosen.payload.hookId : undefined,
          },
          pack,
        ).save;
      } else {
        save = dispatchGameCommand(save, { type: 'AFTERMATH_ACTION', verb: 'leave' }, pack).save;
      }
      continue;
    }

    // 6. Combat
    if (save.phase === 'combat') {
      const stance = pc && pc.hp <= Math.max(3, Math.floor(pc.maxHp * 0.25)) ? 'flee' : 'attack';
      save = dispatchGameCommand(save, { type: 'COMBAT_ACTION', stance }, pack).save;
      continue;
    }

    // 7. Adult phase
    const scene = buildCurrentScene(save, pack);
    stepsSincePassingYears++;

    // Handle active trouble crisis first
    if (save.activeTroubleCrisis) {
      const troubleActs = scene.actions.filter((a) => a.kind === 'trouble' && !a.disabled);
      const payAct = troubleActs.find((a) => !a.attribute && !a.skill);
      const chosen =
        payAct ?? [...troubleActs].sort((a, b) => scoreCheckAction(b) - scoreCheckAction(a))[0];
      if (chosen) {
        save = dispatchGameCommand(
          save,
          { type: 'TROUBLE_ACTION', optionId: String(chosen.payload.optionId) },
          pack,
        ).save;
        continue;
      }
    }

    // Heal / rest if genuinely wounded (below 35% HP, never spam when already at full HP)
    if (pc && pc.hp < pc.maxHp && pc.hp <= Math.max(3, Math.floor(pc.maxHp * 0.35))) {
      const med = pc.inventory.find((i) => i.category === 'medicine');
      if (med) {
        save = dispatchGameCommand(save, { type: 'USE_ITEM', itemId: med.id }, pack).save;
        continue;
      }
      const healAct = scene.actions.find((a) => a.kind === 'heal' && !a.disabled);
      if (healAct) {
        save = dispatchGameCommand(save, { type: 'HEAL' }, pack).save;
        continue;
      }
      const restAct = scene.actions.find((a) => a.kind === 'rest' && !a.disabled);
      if (restAct) {
        save = dispatchGameCommand(save, { type: 'REST' }, pack).save;
        continue;
      }
    }

    // Interact with predecessor traces when present
    const traceAct = scene.actions.find((a) => a.kind === 'trace' && !a.disabled);
    if (traceAct) {
      save = dispatchGameCommand(
        save,
        {
          type: 'INTERACT_TRACE',
          traceId: String(traceAct.payload.traceId),
          verb: traceAct.payload.verb as never,
        },
        pack,
      ).save;
      continue;
    }

    // Natural passing-years prompt after quest/trouble completion
    if (save.passingYearsPrompt && !save.activeQuests.some((q) => q.status === 'active')) {
      save = dispatchGameCommand(
        save,
        { type: 'START_PASSING_YEARS', years: save.passingYearsPrompt.suggestedYears },
        pack,
      ).save;
      continue;
    }

    // Periodically advance years so characters naturally experience aging & longevity
    if (stepsSincePassingYears >= 10 && !save.activeQuests.some((q) => q.status === 'active')) {
      save = dispatchGameCommand(save, { type: 'START_PASSING_YEARS', years: 2 }, pack).save;
      continue;
    }

    // Active quest progression (including one-click direct travel)
    const travelTargetAct = scene.actions.find((a) => a.kind === 'travel' && !a.disabled);
    if (travelTargetAct) {
      save = dispatchGameCommand(
        save,
        {
          type: 'TRAVEL',
          destLocationId: String(travelTargetAct.payload.destLocationId),
          multiHop: Boolean(travelTargetAct.payload.multiHop),
        },
        pack,
      ).save;
      continue;
    }

    const questActs = scene.actions.filter((a) => a.kind === 'quest' && !a.disabled);
    if (questActs.length > 0) {
      const best = [...questActs].sort((a, b) => scoreCheckAction(b) - scoreCheckAction(a))[0];
      save = dispatchGameCommand(
        save,
        {
          type: 'QUEST_OPTION',
          questId: String(best.payload.questId),
          optionId: String(best.payload.optionId),
        },
        pack,
      ).save;
      continue;
    }

    // Trait roleplay occasionally if low on fate
    const rpAct = scene.actions.find((a) => a.kind === 'roleplay_trait' && !a.disabled);
    if (rpAct && pc && pc.fatePoints < 2) {
      save = dispatchGameCommand(
        save,
        { type: 'ROLEPLAY_TRAIT', traitName: String(rpAct.payload.traitName) },
        pack,
      ).save;
      continue;
    }

    // Odd job if broke
    const oddJob = scene.actions.find((a) => a.kind === 'odd_job' && !a.disabled);
    if (oddJob && pc && pc.money < 30) {
      save = dispatchGameCommand(save, { type: 'ODD_JOB' }, pack).save;
      continue;
    }

    // Accept an available quest
    const acceptAct = scene.actions.find((a) => a.kind === 'accept_quest' && !a.disabled);
    if (acceptAct) {
      save = dispatchGameCommand(
        save,
        { type: 'ACCEPT_QUEST', offer: acceptAct.payload.offer as never },
        pack,
      ).save;
      continue;
    }

    // Otherwise travel to a neighbor settlement or pass years
    if (pc) {
      const neighborRoads = save.map.roads.filter(
        (r) => r.fromId === pc.locationId || r.toId === pc.locationId,
      );
      if (neighborRoads.length > 0 && stepsSincePassingYears < 6) {
        const pickedRoad = neighborRoads[(totalSteps + save.generation) % neighborRoads.length];
        const destId = pickedRoad.fromId === pc.locationId ? pickedRoad.toId : pickedRoad.fromId;
        save = dispatchGameCommand(save, { type: 'TRAVEL', destLocationId: destId }, pack).save;
        continue;
      }
    }

    save = dispatchGameCommand(save, { type: 'START_PASSING_YEARS', years: 2 }, pack).save;
  }

  const causeDistribution: Record<string, number> = {};
  for (const life of lives) {
    const cat = categorizeCause(life.cause);
    causeDistribution[cat] = (causeDistribution[cat] ?? 0) + 1;
  }

  const totalLives = lives.length;
  const avgLifespan =
    totalLives > 0 ? lives.reduce((sum, l) => sum + l.deathAge, 0) / totalLives : 0;
  const reincLives = lives.filter((l) => l.route === 'reincarnate' || l.route === 'initial');
  const takeLives = lives.filter((l) => l.route === 'takeover');
  const avgReincarnateLifespan =
    reincLives.length > 0
      ? reincLives.reduce((sum, l) => sum + l.deathAge, 0) / reincLives.length
      : 0;
  const avgTakeoverLifespan =
    takeLives.length > 0
      ? takeLives.reduce((sum, l) => sum + l.deathAge, 0) / takeLives.length
      : 0;

  const wishCandidates = lives.filter((l) => l.hadWish);
  const wishCompletionRate =
    wishCandidates.length > 0
      ? wishCandidates.filter((l) => l.wishCompleted).length / wishCandidates.length
      : 0;
  const postGen1Lives = lives.filter((l) => l.generation >= 2);
  const predecessorTraceEncounterRate =
    postGen1Lives.length > 0
      ? postGen1Lives.filter((l) => l.encounteredPredecessorTrace).length / postGen1Lives.length
      : 0;

  return {
    seed,
    chaos,
    generationsCompleted: totalLives,
    totalYearsElapsed: save.year - startYear,
    takeoverCount: takeLives.length,
    reincarnateCount: lives.filter((l) => l.route === 'reincarnate').length,
    avgLifespan: Number(avgLifespan.toFixed(1)),
    avgReincarnateLifespan: Number(avgReincarnateLifespan.toFixed(1)),
    avgTakeoverLifespan: Number(avgTakeoverLifespan.toFixed(1)),
    causeDistribution,
    oldAgeDeathRatio:
      totalLives > 0 ? Number(((causeDistribution['寿终正寝'] ?? 0) / totalLives).toFixed(3)) : 0,
    earlyDeathUnder35Ratio:
      totalLives > 0
        ? Number((lives.filter((l) => l.deathAge < 35).length / totalLives).toFixed(3))
        : 0,
    medianMoney: median(lives.map((l) => l.moneyAtDeath)),
    p90Money: percentile(lives.map((l) => l.moneyAtDeath), 0.9),
    medianReputation: median(lives.map((l) => l.reputationAtDeath)),
    wishCompletionRate: Number(wishCompletionRate.toFixed(3)),
    predecessorTraceEncounterRate: Number(predecessorTraceEncounterRate.toFixed(3)),
    populationMin: Math.min(...popSamples),
    populationMax: Math.max(...popSamples),
    populationAvg: Number(
      (popSamples.reduce((a, b) => a + b, 0) / Math.max(1, popSamples.length)).toFixed(1),
    ),
    totalTraces: save.traces.length,
    totalLegends: save.legends.length,
    lives,
  };
}

export function formatBalanceReport(r: BalanceSimulationReport): string {
  const causes = Object.entries(r.causeDistribution)
    .map(([k, v]) => `${k}: ${v} (${Math.round((v / Math.max(1, r.generationsCompleted)) * 100)}%)`)
    .join(' | ');
  return [
    `=== 《大世书》${r.generationsCompleted} 世自动化平衡模拟 (seed=${r.seed}, chaos=${r.chaos}) ===`,
    `历经年数: ${r.totalYearsElapsed} 年 (接替 ${r.takeoverCount} 世 / 投胎 ${r.reincarnateCount} 世)`,
    `平均寿元: ${r.avgLifespan} 岁 (投胎线 ${r.avgReincarnateLifespan} 岁 / 接替线 ${r.avgTakeoverLifespan} 岁)`,
    `35 岁前早逝率: ${(r.earlyDeathUnder35Ratio * 100).toFixed(1)}% | 寿终占比: ${(r.oldAgeDeathRatio * 100).toFixed(1)}%`,
    `死因分布: ${causes}`,
    `终老银钱: 中位数 ${r.medianMoney} 钱 (P90: ${r.p90Money} 钱) | 名声中位数: ${r.medianReputation}`,
    `心愿达成率: ${(r.wishCompletionRate * 100).toFixed(1)}% | 前世留痕遭遇率: ${(r.predecessorTraceEncounterRate * 100).toFixed(1)}%`,
    `核心人口稳态区间: ${r.populationMin} ~ ${r.populationMax} 人 (均值 ${r.populationAvg}) | 留痕 ${r.totalTraces} / 传说 ${r.totalLegends}`,
  ].join('\n');
}
