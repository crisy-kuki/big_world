import type { AttributeKey, SkillKey, SocialClass } from '@/types/character';
import type { DifficultyTier, RollTier, Season, WorldDomain } from '@/types/world';

export const CURRENT_SCHEMA_VERSION = 1;

export const DIFFICULTY_DC: Record<DifficultyTier, number> = {
  easy: 10,
  normal: 13,
  hard: 16,
  extreme: 19,
};

export const DIFFICULTY_LABELS: Record<DifficultyTier, string> = {
  easy: '容易',
  normal: '普通',
  hard: '困难',
  extreme: '极难',
};

export const ROLL_TIER_LABELS: Record<RollTier, string> = {
  crit_failure: '大失败',
  failure: '失败',
  success: '成功',
  crit_success: '大成功',
};

export const ATTRIBUTE_LABELS: Record<AttributeKey, string> = {
  physique: '体魄',
  agility: '灵巧',
  mind: '心智',
  charm: '人缘',
};

export const SKILL_LABELS: Record<SkillKey, string> = {
  combat: '武艺',
  stealth: '潜行',
  perception: '察觉',
  persuasion: '交涉',
  medicine: '医术',
  survival: '求生',
  lore: '学识',
  craft: '手艺',
  trade: '商贸',
  intimidate: '威慑',
};

export const SKILL_DEFAULT_ATTRIBUTE: Record<SkillKey, AttributeKey> = {
  combat: 'physique',
  stealth: 'agility',
  perception: 'mind',
  persuasion: 'charm',
  medicine: 'mind',
  survival: 'physique',
  lore: 'mind',
  craft: 'agility',
  trade: 'charm',
  intimidate: 'charm',
};

export const DOMAIN_LABELS: Record<WorldDomain, string> = {
  weather: '天时气候',
  war: '兵戈世道',
  wildlife: '草木生灵',
  health: '身骨康健',
};

export const SEASON_LABELS: Record<Season, string> = {
  spring: '春',
  summer: '夏',
  autumn: '秋',
  winter: '冬',
};

export const SOCIAL_CLASS_LABELS: Record<SocialClass, string> = {
  destitute: '寒门',
  peasant: '农家',
  artisan: '匠户',
  scholar: '书香',
  merchant: '商贾',
  gentry: '士绅',
};

export const SOCIAL_CLASS_POWER: Record<SocialClass, number> = {
  destitute: 1,
  peasant: 2,
  artisan: 3,
  scholar: 4,
  merchant: 4,
  gentry: 6,
};

export const STARTING_MONEY_BY_CLASS: Record<SocialClass, number> = {
  destitute: 30,
  peasant: 60,
  artisan: 100,
  scholar: 120,
  merchant: 220,
  gentry: 320,
};

export const BASELINE = {
  // Attributes & skills
  attrMin: -2,
  attrMax: 4,
  skillMin: 0,
  skillMax: 3,
  skillExpPerRank: 2,

  // Fate points
  startingFatePoints: 2,
  maxFatePoints: 3,
  takeoverFateCap: 1,
  reincarnateFateCap: 2,

  // Health & recovery
  baseMaxHp: 12,
  hpPerPhysique: 2,
  minMaxHp: 4,
  scarMaxHpPenalty: 2,
  restDays: 3,
  restCost: 20,
  restHeal: 4,
  clinicDays: 5,
  clinicCost: 40,
  clinicHeal: 7,

  // Money & economy
  travelCostPerDay: 10,
  giftCost: 30,
  oddJobMinReward: 40,
  oddJobMaxReward: 70,
  oddJobDays: 4,

  // Near-death check
  nearDeathBaseDc: 13,
  nearDeathDcPerScar: 2,
  nearDeathOverkillThreshold: -6,
  nearDeathOverkillDcPenalty: 3,

  // Time & aging (Phase 1 paced for 15-30 min per life)
  daysPerSeason: 90,
  daysPerYear: 360,
  infancyRounds: 4,
  yearsPerInfancyRound: 4,
  adulthoodAge: 16,
  elderlyAge: 50,
  elderlyDecayInterval: 5,
  longevityBaseDc: 8,
  longevityDcPerYear: 0.8,
  passingYearsMin: 1,
  passingYearsMax: 3,
  reincarnateJumpMin: 3,
  reincarnateJumpMax: 8,

  // Population homeostasis
  initialCoreNpcCount: 36,
  minLivingCoreNpcs: 28,
  maxLivingCoreNpcs: 55,

  // Reputation
  reputationMin: -100,
  reputationMax: 100,

  // Disabled free input reason in Phase 1
  freeInputDisabledReason: '阶段一（无 AI 离线版）暂未开放自由行动输入，将在阶段二接入大模型后启用。',
} as const;

export function computeMaxHp(physique: number, conditions: Array<{ maxHpPenalty: number }>): number {
  const penalty = conditions.reduce((sum, c) => sum + c.maxHpPenalty, 0);
  return Math.max(BASELINE.minMaxHp, BASELINE.baseMaxHp + physique * BASELINE.hpPerPhysique - penalty);
}

export function computeNearDeathDc(hpAfterHit: number, scarCount: number): number {
  const overkill = hpAfterHit <= BASELINE.nearDeathOverkillThreshold ? BASELINE.nearDeathOverkillDcPenalty : 0;
  return BASELINE.nearDeathBaseDc + scarCount * BASELINE.nearDeathDcPerScar + overkill;
}

export function computeLongevityDc(age: number): number {
  if (age < BASELINE.elderlyAge) return 0;
  return BASELINE.longevityBaseDc + Math.floor((age - BASELINE.elderlyAge) * BASELINE.longevityDcPerYear);
}
