import type { AttributeKey, Character, SkillKey } from '@/types/character';
import type {
  DifficultyTier,
  PendingRoll,
  PendingRollPurpose,
  ResolvedRoll,
  RngState,
  RollTier,
  WorldSave,
} from '@/types/world';
import { DIFFICULTY_DC, ROLL_TIER_LABELS } from './constants';
import { allocateId, appendEventLog } from './eventLog';
import { nextInt } from './prng';

export interface StartCheckInput {
  purpose: PendingRollPurpose;
  label: string;
  actorId: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  difficulty: DifficultyTier;
  customDc?: number;
  extraModifier?: number;
  context?: Record<string, unknown>;
  preview?: Partial<Record<RollTier, string>>;
}

export interface ContestedActor {
  attributeMod: number;
  skillMod?: number;
  extraMod?: number;
}

const TIER_ORDER: RollTier[] = ['crit_failure', 'failure', 'success', 'crit_success'];

export function evaluateD20Tier(rawD20: number, total: number, dc: number): RollTier {
  if (rawD20 === 20) return 'crit_success';
  if (rawD20 === 1) return 'crit_failure';
  return total >= dc ? 'success' : 'failure';
}

export function shiftTierUp(tier: RollTier): RollTier {
  const idx = TIER_ORDER.indexOf(tier);
  if (idx < 0 || idx >= TIER_ORDER.length - 1) return tier;
  return TIER_ORDER[idx + 1];
}

export function getCharacterModifier(
  character: Character,
  attribute: AttributeKey,
  skill?: SkillKey,
  extraModifier = 0,
): number {
  const attrPenalty = character.conditions.reduce(
    (sum, c) => sum + (c.attributePenalty?.[attribute] ?? 0),
    0,
  );
  const attrMod = character.attributes[attribute] + attrPenalty;
  const skillMod = skill ? character.skills[skill] : 0;
  return attrMod + skillMod + extraModifier;
}

export function startSkillCheck(save: WorldSave, input: StartCheckInput): WorldSave {
  if (save.pendingRoll !== null) {
    throw new Error(`已有待确认的掷骰 (${save.pendingRoll.rollId})，请先确认或动用命运点。`);
  }
  const actor = save.characters[input.actorId];
  if (!actor) {
    throw new Error(`找不到检定角色：${input.actorId}`);
  }

  const dc = input.customDc ?? DIFFICULTY_DC[input.difficulty];
  const modifier = getCharacterModifier(actor, input.attribute, input.skill, input.extraModifier ?? 0);
  const [rawD20, nextRng] = nextInt(save.rngState, 1, 20);
  const total = rawD20 + modifier;
  const tier = evaluateD20Tier(rawD20, total, dc);

  const alloc = allocateId({ ...save, rngState: nextRng }, 'roll');
  const pendingRoll: PendingRoll = {
    rollId: alloc.id,
    purpose: input.purpose,
    label: input.label,
    actorId: input.actorId,
    attribute: input.attribute,
    skill: input.skill,
    difficulty: input.difficulty,
    dc,
    rawD20,
    modifier,
    total,
    tier,
    canUseFate: actor.fatePoints > 0 && tier !== 'crit_success',
    fateUsed: false,
    context: input.context ?? {},
    preview: {
      crit_success: input.preview?.crit_success ?? '大成功：事半功倍，并有额外收获。',
      success: input.preview?.success ?? '成功：顺利达成所图。',
      failure: input.preview?.failure ?? '失败：付出代价后局势继续推进。',
      crit_failure: input.preview?.crit_failure ?? '大失败：事态明显恶化，后果沉重。',
    },
  };

  const withRoll: WorldSave = {
    ...alloc.save,
    pendingRoll,
  };

  return appendEventLog(withRoll, {
    type: 'roll_started',
    actorId: input.actorId,
    locationId: actor.locationId,
    summary: `【${input.label}】掷出 d20(${rawD20}) + ${modifier} = ${total}（难度 ${dc}）→ ${ROLL_TIER_LABELS[tier]}`,
    payload: {
      rollId: pendingRoll.rollId,
      purpose: input.purpose,
      rawD20,
      modifier,
      total,
      dc,
      tier,
    },
  });
}

export function resolvePendingRoll(
  save: WorldSave,
  rollId: string,
  decision: 'accept' | 'reroll' | 'shift_tier',
): { save: WorldSave; resolved: ResolvedRoll } {
  const pending = save.pendingRoll;
  if (!pending) {
    throw new Error('当前没有待确认的掷骰，不可重复结算。');
  }
  if (pending.rollId !== rollId) {
    throw new Error(`待确认掷骰 ID 不匹配：期望 ${pending.rollId}，收到 ${rollId}`);
  }

  const actor = save.characters[pending.actorId];
  if (!actor) {
    throw new Error(`找不到检定角色：${pending.actorId}`);
  }

  let nextSave = save;
  let finalRaw = pending.rawD20;
  let finalTotal = pending.total;
  let finalTier = pending.tier;
  let usedFate: 'reroll' | 'shift_tier' | undefined;
  let originalTier: RollTier | undefined;

  if (decision === 'reroll' || decision === 'shift_tier') {
    if (pending.fateUsed) {
      throw new Error('同一次检定最多只能动用 1 点命运点。');
    }
    if (actor.fatePoints <= 0) {
      throw new Error('命运点不足，无法改判。');
    }
    originalTier = pending.tier;
    usedFate = decision;

    const updatedActor: Character = {
      ...actor,
      fatePoints: actor.fatePoints - 1,
    };

    if (decision === 'reroll') {
      const [rerolledD20, nextRng] = nextInt(nextSave.rngState, 1, 20);
      finalRaw = rerolledD20;
      finalTotal = rerolledD20 + pending.modifier;
      finalTier = evaluateD20Tier(rerolledD20, finalTotal, pending.dc);
      nextSave = {
        ...nextSave,
        rngState: nextRng,
        characters: {
          ...nextSave.characters,
          [actor.id]: updatedActor,
        },
      };
    } else {
      finalTier = shiftTierUp(pending.tier);
      nextSave = {
        ...nextSave,
        characters: {
          ...nextSave.characters,
          [actor.id]: updatedActor,
        },
      };
    }
  }

  const resolved: ResolvedRoll = {
    rollId: pending.rollId,
    purpose: pending.purpose,
    label: pending.label,
    actorId: pending.actorId,
    attribute: pending.attribute,
    skill: pending.skill,
    difficulty: pending.difficulty,
    rawD20: finalRaw,
    modifier: pending.modifier,
    total: finalTotal,
    dc: pending.dc,
    tier: finalTier,
    usedFate,
    originalTier,
    context: pending.context,
  };

  nextSave = {
    ...nextSave,
    pendingRoll: null,
    lastResolvedRoll: resolved,
  };

  nextSave = appendEventLog(nextSave, {
    type: 'roll_resolved',
    actorId: pending.actorId,
    locationId: actor.locationId,
    summary: usedFate
      ? `【${pending.label}】动用命运点（${usedFate === 'reroll' ? '重掷' : '升档'}）：${ROLL_TIER_LABELS[originalTier!]} → ${ROLL_TIER_LABELS[finalTier]}`
      : `【${pending.label}】确认结果：${ROLL_TIER_LABELS[finalTier]}（${finalTotal}/${pending.dc}）`,
    payload: {
      rollId: resolved.rollId,
      decision,
      finalRaw,
      finalTotal,
      dc: resolved.dc,
      finalTier,
      usedFate,
    },
  });

  return { save: nextSave, resolved };
}

export function rollContestedCheck(
  attacker: ContestedActor,
  defender: ContestedActor,
  rng: RngState,
): {
  winner: 'attacker' | 'defender';
  attackerTotal: number;
  defenderTotal: number;
  attackerRaw: number;
  defenderRaw: number;
  nextRng: RngState;
} {
  const [attackerRaw, rng1] = nextInt(rng, 1, 20);
  const [defenderRaw, rng2] = nextInt(rng1, 1, 20);
  const attackerTotal =
    attackerRaw + attacker.attributeMod + (attacker.skillMod ?? 0) + (attacker.extraMod ?? 0);
  const defenderTotal =
    defenderRaw + defender.attributeMod + (defender.skillMod ?? 0) + (defender.extraMod ?? 0);
  // Ties favor defender
  const winner = attackerTotal > defenderTotal ? 'attacker' : 'defender';
  return {
    winner,
    attackerTotal,
    defenderTotal,
    attackerRaw,
    defenderRaw,
    nextRng: rng2,
  };
}
