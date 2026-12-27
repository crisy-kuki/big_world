import type { AttributeKey, Character, SkillKey } from '@/types/character';
import type {
  ContestedRollInfo,
  DifficultyTier,
  PendingRoll,
  PendingRollPurpose,
  ResolvedRoll,
  RngState,
  RollMode,
  RollTier,
  WorldSave,
} from '@/types/world';
import { DIFFICULTY_DC, ROLL_TIER_LABELS, SKILL_LABELS } from './constants';
import { allocateId, appendEventLog } from './eventLog';
import { getLocationRollEffects } from './locationStatus';
import { nextInt } from './prng';
import { findMutualAcquaintance } from './relationGraph';

export interface StartCheckInput {
  purpose: PendingRollPurpose;
  label: string;
  actorId: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  difficulty: DifficultyTier;
  customDc?: number;
  dcModifierNotes?: string[];
  rollMode?: RollMode;
  advantageReasons?: string[];
  disadvantageReasons?: string[];
  extraModifier?: number;
  allowFate?: boolean;
  context?: Record<string, unknown>;
  preview?: Partial<Record<RollTier, string>>;
}

export interface StartContestedCheckInput {
  purpose: PendingRollPurpose;
  label: string;
  actorId: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  extraModifier?: number;
  allowFate?: boolean;
  rollMode?: RollMode;
  advantageReasons?: string[];
  disadvantageReasons?: string[];
  opponentName: string;
  opponentId?: string;
  opponentAttributeMod: number;
  opponentSkillMod?: number;
  opponentExtraMod?: number;
  opponentReason?: string;
  dcModifierNotes?: string[];
  context?: Record<string, unknown>;
  preview?: Partial<Record<RollTier, string>>;
}

export interface RollCircumstances {
  mode: RollMode;
  advantageReasons: string[];
  disadvantageReasons: string[];
  traitDisadvantage?: string;
}

const TRAIT_ADVANTAGE_MAP: Record<string, Array<SkillKey | AttributeKey>> = {
  沉稳: ['mind', 'perception', 'lore'],
  机警: ['perception', 'stealth', 'survival'],
  隐忍: ['stealth', 'survival', 'mind'],
  狡黠: ['stealth', 'trade', 'persuasion'],
  豪爽: ['persuasion', 'charm'],
  圆滑: ['persuasion', 'trade', 'charm'],
  仁厚: ['persuasion', 'medicine'],
  热心: ['persuasion', 'charm'],
  厚道: ['persuasion', 'trade'],
  重义: ['persuasion', 'combat'],
  冷峻: ['intimidate', 'combat'],
  倔强: ['combat', 'physique', 'survival'],
  执拗: ['combat', 'physique'],
  记仇: ['intimidate', 'perception'],
  护短: ['combat', 'intimidate'],
  精明: ['trade', 'perception', 'lore'],
  嗜利: ['trade'],
  节俭: ['trade', 'survival'],
  多疑: ['perception'],
  实诚: ['craft'],
};

const TRAIT_DISADVANTAGE_MAP: Record<string, Array<SkillKey | AttributeKey>> = {
  急躁: ['stealth', 'persuasion', 'craft'],
  寡言: ['persuasion', 'trade'],
  多疑: ['persuasion'],
  嗜利: ['persuasion'],
  实诚: ['stealth', 'intimidate'],
  执拗: ['persuasion'],
};

/**
 * Unified situational evaluator mapping traits, matching items, scars/conditions,
 * local group attitude, and uncovered NPC secrets onto a single advantage/disadvantage roll mode.
 */
export function evaluateRollCircumstances(
  save: WorldSave,
  actor: Character,
  input: {
    attribute: AttributeKey;
    skill?: SkillKey;
    targetNpcId?: string;
    locationId?: string;
  },
): RollCircumstances {
  const advantageReasons: string[] = [];
  const disadvantageReasons: string[] = [];
  let traitDisadvantage: string | undefined;

  const keys: Array<SkillKey | AttributeKey> = input.skill
    ? [input.skill, input.attribute]
    : [input.attribute];
  const isPhysical =
    input.attribute === 'physique' ||
    input.attribute === 'agility' ||
    input.skill === 'combat' ||
    input.skill === 'survival' ||
    input.skill === 'stealth';
  const isSocial =
    input.attribute === 'charm' ||
    input.skill === 'persuasion' ||
    input.skill === 'trade' ||
    input.skill === 'intimidate';

  // 1. Character traits (at most 1 adv + 1 disadv from traits)
  for (const tr of actor.traits) {
    const advTargets = TRAIT_ADVANTAGE_MAP[tr];
    if (advTargets && keys.some((k) => advTargets.includes(k))) {
      advantageReasons.push(`性格「${tr}」契合`);
      break;
    }
  }
  for (const tr of actor.traits) {
    const disTargets = TRAIT_DISADVANTAGE_MAP[tr];
    if (disTargets && keys.some((k) => disTargets.includes(k))) {
      disadvantageReasons.push(`性格「${tr}」掣肘`);
      traitDisadvantage = tr;
      break;
    }
  }

  // 2. Matching inventory items
  const toolMatch =
    (input.skill === 'craft' || input.skill === 'survival' || input.skill === 'stealth' || input.skill === 'perception') &&
    actor.inventory.find((i) => i.category === 'tool');
  const socialItemMatch =
    isSocial && actor.inventory.find((i) => i.category === 'heirloom' || i.category === 'valuables');
  const medItemMatch =
    input.skill === 'medicine' && actor.inventory.find((i) => i.category === 'medicine');
  if (toolMatch) {
    advantageReasons.push(`携有器物「${toolMatch.name}」`);
  } else if (socialItemMatch) {
    advantageReasons.push(`亮出旧物「${socialItemMatch.name}」增势`);
  } else if (medItemMatch) {
    advantageReasons.push(`备有伤药「${medItemMatch.name}」`);
  }

  // 3. Scars / chronic conditions / severe wound
  if (isPhysical) {
    if (actor.conditions.length > 0) {
      disadvantageReasons.push(`旧伤病根「${actor.conditions[0].name}」掣肘`);
    } else if (actor.hp <= Math.max(2, Math.floor(actor.maxHp * 0.3))) {
      disadvantageReasons.push('重伤气虚');
    }
  }

  // 4. Local group standing & reputation
  const locId = input.locationId ?? actor.locationId;
  const localGroups = (save.groupCards ?? []).filter((g) => g.locationId === locId);
  const memberGroup = localGroups.find((g) => actor.groupIds?.includes(g.id));
  if (actor.career && actor.career.baseId === locId && actor.career.trade === input.skill) {
    advantageReasons.push(`在本地以「${actor.occupation}」立业`);
  }
  if (memberGroup) {
    advantageReasons.push(`身在所属「${memberGroup.name}」地盘`);
  } else if (actor.reputation <= -20 && input.skill === 'intimidate') {
    advantageReasons.push('恶名远扬，震慑四方');
  } else if (isSocial && actor.reputation >= 25) {
    advantageReasons.push('本地声望颇佳');
  } else if (isSocial && actor.reputation <= -20 && input.skill !== 'intimidate') {
    const hostileGroup = localGroups[0];
    disadvantageReasons.push(
      hostileGroup ? `本地「${hostileGroup.name}」心存戒备` : '坊间恶名招致戒备',
    );
  }

  // 5. Uncovered NPC secret leverage (knownSecretNpcIds or active clue ledger)
  if (input.targetNpcId) {
    const hasKnownSecret = save.knownSecretNpcIds?.includes(input.targetNpcId);
    const hasClue = (save.clues ?? []).some(
      (c) => !c.consumed && c.targetNpcId === input.targetNpcId,
    );
    if (hasKnownSecret || hasClue) {
      const targetNpc = save.characters[input.targetNpcId];
      advantageReasons.push(`握有${targetNpc?.name ?? '对方'}隐秘把柄`);
    }
  }

  // 5b. Mutual strong-bond acquaintance introduction ("故人引荐") on friendly social checks
  if (
    input.targetNpcId &&
    isSocial &&
    input.skill !== 'intimidate'
  ) {
    const mutual = findMutualAcquaintance(save, actor.id, input.targetNpcId);
    if (mutual) {
      advantageReasons.push(`故人「${mutual.bridgeName}」引荐`);
    }
  }

  // 5c. Travelling companion assistance when partner excels at this skill
  if (input.skill && actor.id === save.activeCharacterId && save.companionNpcId) {
    const companion = save.characters[save.companionNpcId];
    if (
      companion &&
      companion.status === 'alive' &&
      companion.locationId === actor.locationId &&
      companion.skills[input.skill] > actor.skills[input.skill]
    ) {
      advantageReasons.push(
        `同行伙伴「${companion.name}」襄助（${SKILL_LABELS[input.skill]} +${companion.skills[input.skill]}）`,
      );
    }
  }

  // 6. Location dynamic status tags (世态标签)
  const locObj = save.map.locations.find((l) => l.id === locId);
  const locFx = getLocationRollEffects(locObj, input.skill);
  advantageReasons.push(...locFx.advantageReasons);
  disadvantageReasons.push(...locFx.disadvantageReasons);

  let mode: RollMode = 'normal';
  if (advantageReasons.length > 0 && disadvantageReasons.length === 0) {
    mode = 'advantage';
  } else if (disadvantageReasons.length > 0 && advantageReasons.length === 0) {
    mode = 'disadvantage';
  }

  return { mode, advantageReasons, disadvantageReasons, traitDisadvantage };
}

function resolveRollMode(
  explicitMode: RollMode | undefined,
  advantageReasons?: string[],
  disadvantageReasons?: string[],
): RollMode {
  if (explicitMode) return explicitMode;
  const hasAdv = (advantageReasons?.length ?? 0) > 0;
  const hasDis = (disadvantageReasons?.length ?? 0) > 0;
  if (hasAdv && !hasDis) return 'advantage';
  if (hasDis && !hasAdv) return 'disadvantage';
  return 'normal';
}

function rollD20WithMode(
  rng: RngState,
  mode: RollMode,
): { rawD20: number; d20Rolls?: [number, number]; nextRng: RngState } {
  if (mode === 'normal') {
    const [rawD20, nextRng] = nextInt(rng, 1, 20);
    return { rawD20, nextRng };
  }
  const [d1, r1] = nextInt(rng, 1, 20);
  const [d2, r2] = nextInt(r1, 1, 20);
  const rawD20 = mode === 'advantage' ? Math.max(d1, d2) : Math.min(d1, d2);
  return { rawD20, d20Rolls: [d1, d2], nextRng: r2 };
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
  const attrMod = character.attributes[attribute] - attrPenalty;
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
  const dcModifierNotes = input.dcModifierNotes?.filter(Boolean);
  const advantageReasons = input.advantageReasons?.filter(Boolean);
  const disadvantageReasons = input.disadvantageReasons?.filter(Boolean);
  const rollMode = resolveRollMode(input.rollMode, advantageReasons, disadvantageReasons);

  const modifier = getCharacterModifier(actor, input.attribute, input.skill, input.extraModifier ?? 0);
  const { rawD20, d20Rolls, nextRng } = rollD20WithMode(save.rngState, rollMode);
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
    dcModifierNotes: dcModifierNotes && dcModifierNotes.length > 0 ? dcModifierNotes : undefined,
    rollMode: rollMode !== 'normal' ? rollMode : undefined,
    d20Rolls,
    advantageReasons: advantageReasons && advantageReasons.length > 0 ? advantageReasons : undefined,
    disadvantageReasons:
      disadvantageReasons && disadvantageReasons.length > 0 ? disadvantageReasons : undefined,
    rawD20,
    modifier,
    total,
    tier,
    canUseFate: input.allowFate !== false && actor.fatePoints > 0 && tier !== 'crit_success',
    fateForbidden: input.allowFate === false ? true : undefined,
    fateUsed: false,
    canPush:
      tier === 'failure' &&
      input.purpose !== 'longevity' &&
      input.purpose !== 'near_death' &&
      input.purpose !== 'infancy',
    pushed: false,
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

  const modText = modifier >= 0 ? `+${modifier}` : `${modifier}`;
  const modeText =
    d20Rolls && rollMode === 'advantage'
      ? `优势 2d20(${d20Rolls[0]}, ${d20Rolls[1]} → 取 ${rawD20})`
      : d20Rolls && rollMode === 'disadvantage'
        ? `劣势 2d20(${d20Rolls[0]}, ${d20Rolls[1]} → 取 ${rawD20})`
        : `d20(${rawD20})`;
  const noteSuffix =
    pendingRoll.dcModifierNotes && pendingRoll.dcModifierNotes.length > 0
      ? `（${pendingRoll.dcModifierNotes.join('，')}）`
      : '';

  return appendEventLog(withRoll, {
    type: 'roll_started',
    actorId: input.actorId,
    locationId: actor.locationId,
    summary: `【${input.label}】掷出 ${modeText} ${modText} = ${total}（难度 ${dc}${noteSuffix}）→ ${ROLL_TIER_LABELS[tier]}`,
    payload: {
      rollId: pendingRoll.rollId,
      purpose: input.purpose,
      rollMode,
      d20Rolls,
      advantageReasons: pendingRoll.advantageReasons,
      disadvantageReasons: pendingRoll.disadvantageReasons,
      rawD20,
      modifier,
      total,
      dc,
      dcModifierNotes: pendingRoll.dcModifierNotes,
      tier,
    },
  });
}

/**
 * Starts an interactive contested check powered by `rollContestedCheck`, preserving the full
 * pendingRoll / advantage-disadvantage / fate-point / eventLog lifecycle.
 */
export function startContestedSkillCheck(save: WorldSave, input: StartContestedCheckInput): WorldSave {
  if (save.pendingRoll !== null) {
    throw new Error(`已有待确认的掷骰 (${save.pendingRoll.rollId})，请先确认或动用命运点。`);
  }
  const actor = save.characters[input.actorId];
  if (!actor) {
    throw new Error(`找不到检定角色：${input.actorId}`);
  }

  const advantageReasons = input.advantageReasons?.filter(Boolean);
  const disadvantageReasons = input.disadvantageReasons?.filter(Boolean);
  const rollMode = resolveRollMode(input.rollMode, advantageReasons, disadvantageReasons);

  const attackerMod = getCharacterModifier(actor, input.attribute, input.skill, input.extraModifier ?? 0);
  const opponentMod =
    input.opponentAttributeMod + (input.opponentSkillMod ?? 0) + (input.opponentExtraMod ?? 0);

  const contestedRes = rollContestedCheck(
    { attributeMod: attackerMod },
    { attributeMod: opponentMod },
    save.rngState,
  );

  let finalAttackerRaw = contestedRes.attackerRaw;
  let d20Rolls: [number, number] | undefined;
  let nextRng = contestedRes.nextRng;
  if (rollMode !== 'normal') {
    const [secondD20, r2] = nextInt(nextRng, 1, 20);
    nextRng = r2;
    d20Rolls = [contestedRes.attackerRaw, secondD20];
    finalAttackerRaw =
      rollMode === 'advantage'
        ? Math.max(contestedRes.attackerRaw, secondD20)
        : Math.min(contestedRes.attackerRaw, secondD20);
  }
  const finalAttackerTotal = finalAttackerRaw + attackerMod;

  // Ties favor defender, so attacker needs total >= opponentTotal + 1 to win
  const dc = contestedRes.defenderTotal + 1;
  const tier = evaluateD20Tier(finalAttackerRaw, finalAttackerTotal, dc);
  const difficulty: DifficultyTier = dc >= 19 ? 'extreme' : dc >= 16 ? 'hard' : dc >= 13 ? 'normal' : 'easy';

  const contested: ContestedRollInfo = {
    opponentName: input.opponentName,
    opponentId: input.opponentId,
    opponentRawD20: contestedRes.defenderRaw,
    opponentModifier: opponentMod,
    opponentTotal: contestedRes.defenderTotal,
    opponentReason: input.opponentReason,
  };

  const dcModifierNotes = [
    ...(input.dcModifierNotes ?? []),
    ...(input.opponentReason ? [input.opponentReason] : []),
  ].filter(Boolean);

  const alloc = allocateId({ ...save, rngState: nextRng }, 'roll');
  const pendingRoll: PendingRoll = {
    rollId: alloc.id,
    purpose: input.purpose,
    label: input.label,
    actorId: input.actorId,
    attribute: input.attribute,
    skill: input.skill,
    difficulty,
    dc,
    dcModifierNotes: dcModifierNotes.length > 0 ? dcModifierNotes : undefined,
    contested,
    rollMode: rollMode !== 'normal' ? rollMode : undefined,
    d20Rolls,
    advantageReasons: advantageReasons && advantageReasons.length > 0 ? advantageReasons : undefined,
    disadvantageReasons:
      disadvantageReasons && disadvantageReasons.length > 0 ? disadvantageReasons : undefined,
    rawD20: finalAttackerRaw,
    modifier: attackerMod,
    total: finalAttackerTotal,
    tier,
    canUseFate: input.allowFate !== false && actor.fatePoints > 0 && tier !== 'crit_success',
    fateForbidden: input.allowFate === false ? true : undefined,
    fateUsed: false,
    canPush:
      tier === 'failure' &&
      input.purpose !== 'longevity' &&
      input.purpose !== 'near_death' &&
      input.purpose !== 'infancy',
    pushed: false,
    context: input.context ?? {},
    preview: {
      crit_success: input.preview?.crit_success ?? '大成功：压过对手一头，大获全胜。',
      success: input.preview?.success ?? '成功：在交锋中占得上风。',
      failure: input.preview?.failure ?? '失败：未能压过对手，局势不利。',
      crit_failure: input.preview?.crit_failure ?? '大失败：弄巧成拙，反被对手拿捏。',
    },
  };

  const withRoll: WorldSave = {
    ...alloc.save,
    pendingRoll,
  };

  const atkModText = attackerMod >= 0 ? `+${attackerMod}` : `${attackerMod}`;
  const defModText = opponentMod >= 0 ? `+${opponentMod}` : `${opponentMod}`;
  const modeText =
    d20Rolls && rollMode === 'advantage'
      ? `优势 2d20(${d20Rolls[0]}, ${d20Rolls[1]} → 取 ${finalAttackerRaw})`
      : d20Rolls && rollMode === 'disadvantage'
        ? `劣势 2d20(${d20Rolls[0]}, ${d20Rolls[1]} → 取 ${finalAttackerRaw})`
        : `d20(${finalAttackerRaw})`;
  return appendEventLog(withRoll, {
    type: 'roll_started',
    actorId: input.actorId,
    locationId: actor.locationId,
    summary: `【对抗 · ${input.label}】你掷 ${modeText} ${atkModText} = ${finalAttackerTotal} vs ${input.opponentName} d20(${contestedRes.defenderRaw}) ${defModText} = ${contestedRes.defenderTotal}（需 ≥${dc}）→ ${ROLL_TIER_LABELS[tier]}`,
    payload: {
      rollId: pendingRoll.rollId,
      purpose: input.purpose,
      rollMode,
      d20Rolls,
      rawD20: finalAttackerRaw,
      modifier: attackerMod,
      total: finalAttackerTotal,
      dc,
      contested,
      tier,
    },
  });
}

export type RollDecision = 'accept' | 'reroll' | 'shift_tier' | 'push';

export function resolvePendingRoll(
  save: WorldSave,
  rollId: string,
  decision: RollDecision,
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
  let finalD20Rolls = pending.d20Rolls;
  let finalTotal = pending.total;
  let finalTier = pending.tier;
  let usedFate: 'reroll' | 'shift_tier' | undefined;
  let pushed = false;
  let pushedBackfired = false;
  let originalTier: RollTier | undefined;

  if (decision === 'push') {
    if (pending.pushed || pending.fateUsed || !pending.canPush || pending.tier !== 'failure') {
      throw new Error('当前检定无法孤注一掷（仅限未改判的普通失败，且单次检定最多孤注一掷一次）。');
    }
    originalTier = pending.tier;
    pushed = true;
    const rerolled = rollD20WithMode(nextSave.rngState, pending.rollMode ?? 'normal');
    finalRaw = rerolled.rawD20;
    finalD20Rolls = rerolled.d20Rolls;
    finalTotal = rerolled.rawD20 + pending.modifier;
    const rawTier = evaluateD20Tier(rerolled.rawD20, finalTotal, pending.dc);
    nextSave = { ...nextSave, rngState: rerolled.nextRng };

    if (rawTier === 'failure' || rawTier === 'crit_failure') {
      // CoC Push the Roll failure escalates directly to crit_failure + extra backfire toll
      finalTier = 'crit_failure';
      pushedBackfired = true;
      const latestActor = nextSave.characters[actor.id];
      const nextHp = Math.max(0, latestActor.hp - 2);
      const updatedChars: Record<string, Character> = {
        ...nextSave.characters,
        [actor.id]: { ...latestActor, hp: nextHp },
      };
      if (pending.contested?.opponentId && updatedChars[pending.contested.opponentId]) {
        const oppId = pending.contested.opponentId;
        const opp = updatedChars[oppId];
        const bumpNeg = (ch: Character, targetId: string): Character => {
          const exists = ch.relationships.some((r) => r.targetId === targetId);
          return exists
            ? {
                ...ch,
                relationships: ch.relationships.map((r) =>
                  r.targetId === targetId
                    ? { ...r, affinity: Math.max(-100, r.affinity - 10) }
                    : r,
                ),
              }
            : {
                ...ch,
                relationships: [...ch.relationships, { targetId, type: 'rival', affinity: -15 }],
              };
        };
        updatedChars[actor.id] = bumpNeg(updatedChars[actor.id], oppId);
        updatedChars[oppId] = bumpNeg(opp, actor.id);
      }
      nextSave = { ...nextSave, characters: updatedChars };
    } else {
      finalTier = rawTier;
    }
  } else if (decision === 'reroll' || decision === 'shift_tier') {
    if (pending.fateUsed || pending.pushed) {
      throw new Error('同一次检定最多只能动用 1 点命运点或孤注一掷一次。');
    }
    if (!pending.canUseFate) {
      throw new Error('当前检定结果不可动用命运点。');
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
      const rerolled = rollD20WithMode(nextSave.rngState, pending.rollMode ?? 'normal');
      finalRaw = rerolled.rawD20;
      finalD20Rolls = rerolled.d20Rolls;
      finalTotal = rerolled.rawD20 + pending.modifier;
      finalTier = evaluateD20Tier(rerolled.rawD20, finalTotal, pending.dc);
      nextSave = {
        ...nextSave,
        rngState: rerolled.nextRng,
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
    rollMode: pending.rollMode,
    d20Rolls: finalD20Rolls,
    advantageReasons: pending.advantageReasons,
    disadvantageReasons: pending.disadvantageReasons,
    modifier: pending.modifier,
    total: finalTotal,
    dc: pending.dc,
    dcModifierNotes: pending.dcModifierNotes,
    contested: pending.contested,
    tier: finalTier,
    usedFate,
    pushed: pushed || undefined,
    pushedBackfired: pushedBackfired || undefined,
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
    summary: pushed
      ? pushedBackfired
        ? `【${pending.label}】孤注一掷失手反噬（额外 HP -2）：${ROLL_TIER_LABELS[originalTier!]} → ${ROLL_TIER_LABELS[finalTier]}（${finalTotal}/${pending.dc}）`
        : `【${pending.label}】孤注一掷险中翻盘：${ROLL_TIER_LABELS[originalTier!]} → ${ROLL_TIER_LABELS[finalTier]}（${finalTotal}/${pending.dc}）`
      : usedFate
        ? `【${pending.label}】动用命运点（${usedFate === 'reroll' ? '重掷' : '升档'}）：${ROLL_TIER_LABELS[originalTier!]} → ${ROLL_TIER_LABELS[finalTier]}`
        : `【${pending.label}】确认结果：${ROLL_TIER_LABELS[finalTier]}（${finalTotal}/${pending.dc}）`,
    payload: {
      rollId: resolved.rollId,
      purpose: pending.purpose,
      decision,
      finalRaw,
      finalTotal,
      dc: resolved.dc,
      finalTier,
      usedFate,
      pushed: pushed || undefined,
      pushedBackfired: pushedBackfired || undefined,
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
