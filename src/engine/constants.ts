import type { AttributeKey, SkillKey, SocialClass } from '@/types/character';
import type {
  DifficultyTier,
  GroupClout,
  LocationStatusTag,
  NarrativeScale,
  RollTier,
  Season,
  WorldDomain,
} from '@/types/world';

export const CURRENT_SCHEMA_VERSION = 1;

/** Latest setting-template (blueprint) JSON layout; older files still import */
export const CURRENT_BLUEPRINT_VERSION = 2;

/**
 * Length caps for codex cards and story directives. The editors, the blueprint import schema and the
 * AI context builder all read these so that whatever a player writes is neither rejected later nor silently cut.
 */
export const CODEX_LIMITS = {
  groupName: 24,
  groupTraitLength: 16,
  groupTraitCount: 6,
  groupDescription: 240,
  groupAttitudeNote: 120,
  traitName: 16,
  traitSummary: 60,
  traitGuide: 120,
  longBackground: 1200,
  collectiveEthos: 160,
  toneOverride: 80,
  centralConflict: 200,
  narrativeTaboos: 240,
  freeActionInput: 160,
  // Sanity bounds for an imported template, far above what normal play produces
  blueprintGroups: 100,
  blueprintTraitCards: 100,
  blueprintKeyNpcs: 6,
} as const;

export const NARRATIVE_SCALE_OPTIONS: Record<
  NarrativeScale,
  { label: string; description: string; promptRule: string }
> = {
  restrained: {
    label: '雅致克制',
    description: '含蓄白描、点到为止，避免血腥露骨描写',
    promptRule:
      '叙事尺度为【雅致克制】：行文含蓄节制、点到为止，伤亡与冲突以白描略写，避免血腥残虐与露骨描写。',
  },
  earthy: {
    label: '写实市井',
    description: '贴近古代市井烟火与人情冷暖，不刻意美化',
    promptRule:
      '叙事尺度为【写实市井】：贴近古代市井烟火与柴米人情，冷暖兼具，既不刻意美化亦不猎奇渲染。',
  },
  grim: {
    label: '冷峻残酷',
    description: '直面乱世无常、生死代价与人心凉薄（仍忌猎奇虐杀）',
    promptRule:
      '叙事尺度为【冷峻残酷】：直面乱世无常、生死代价与人心凉薄，笔法冷硬克制，但仍须避开猎奇虐杀与低俗描写。',
  },
};

export const TABOO_PRESET_TAGS: readonly string[] = [
  '回避血腥残虐',
  '回避感情线',
  '禁用现代梗',
  '少写无脑打杀',
  '回避伤害孩童与无辜',
  '不要轻易大团圆',
];

export interface LocationStatusTagMeta {
  label: string;
  tone: 'positive' | 'negative' | 'mixed';
  shortEffect: string;
  opposites: LocationStatusTag[];
}

export const LOCATION_STATUS_TAG_META: Record<LocationStatusTag, LocationStatusTagMeta> = {
  trade_boom: {
    label: '商路兴旺',
    tone: 'positive',
    shortEffect: '客栈 -5钱 · 短工 +10钱 · 典当增价 · 商贸优势',
    opposites: ['famine_strain', 'recovering'],
  },
  bandit_plague: {
    label: '盗匪猖獗',
    tone: 'negative',
    shortEffect: '往来凶险 +1 · 此地武艺/求生劣势',
    opposites: ['peaceful_order'],
  },
  strict_officials: {
    label: '官府严苛',
    tone: 'mixed',
    shortEffect: '往来凶险 -1 · 客栈 +5钱 · 此地潜行劣势',
    opposites: ['corrupt_rule'],
  },
  recovering: {
    label: '百废待兴',
    tone: 'mixed',
    shortEffect: '客栈/医馆 +5钱 · 短工 -5钱 · 交涉优势',
    opposites: ['trade_boom', 'famine_strain'],
  },
  peaceful_order: {
    label: '乡里安宁',
    tone: 'positive',
    shortEffect: '往来凶险 -1 · 客栈休整 +1HP · 交涉优势',
    opposites: ['bandit_plague', 'corrupt_rule'],
  },
  corrupt_rule: {
    label: '胥吏横行',
    tone: 'negative',
    shortEffect: '短工 -5钱 · 商贸劣势 · 潜行贿赂有机可乘(潜行优势)',
    opposites: ['peaceful_order', 'strict_officials', 'folk_gratitude'],
  },
  famine_strain: {
    label: '粮荒物贵',
    tone: 'negative',
    shortEffect: '客栈/医馆 +10钱 · 求生劣势',
    opposites: ['trade_boom', 'peaceful_order'],
  },
  folk_gratitude: {
    label: '义声传扬',
    tone: 'positive',
    shortEffect: '客栈 -5钱 · 交涉优势',
    opposites: ['corrupt_rule'],
  },
};

export const GROUP_CLOUT_META: Record<
  GroupClout,
  { label: string; badgeClass: string; desc: string }
> = {
  declining: { label: '式微', badgeClass: 'crit_failure', desc: '声势日渐收缩，影响力减弱' },
  steady: { label: '守成', badgeClass: '', desc: '格局平稳，按旧例立足本地' },
  rising: { label: '鼎盛', badgeClass: 'crit_success', desc: '声势正隆，在当地颇具话语权并辐射邻镇' },
};

export const VALID_LOCATION_STATUS_TAGS = new Set<LocationStatusTag>(
  Object.keys(LOCATION_STATUS_TAG_META) as LocationStatusTag[],
);

/** A character never carries more trait names than this */
export const MAX_CHARACTER_TRAITS = 5;

/** "探访当地新群体" can add at most this many discovered (non-setup) groups per location */
export const MAX_DISCOVERED_GROUPS_PER_LOCATION = 3;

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

export const annualTradeIncome = (sponsored: boolean) => sponsored ? 8 : 16;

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

export const RELATIONSHIP_TYPE_LABELS: Record<string, string> = {
  parent: '双亲',
  child: '子女',
  sibling: '手足',
  spouse: '配偶',
  sworn: '义亲',
  friend: '挚友',
  mentor: '师长',
  apprentice: '徒弟',
  rival: '宿敌',
  creditor: '债主',
  benefactor: '恩人',
  acquaintance: '相识',
};

export const QUEST_STATUS_LABELS: Record<string, string> = {
  active: '进行中',
  completed: '已完成',
  failed: '已失败',
  abandoned_by_death: '身故未竟',
  handed_over: '归隐交托',
};

export const EVENT_LOG_TYPE_LABELS: Record<string, string> = {
  kin_search: '寻亲记',
  family_lesson: '家门传艺',
  trade_practiced: '营生历练',
  trade_established: '立业',
  world_created: '开天建世',
  character_born: '降生入世',
  came_of_age: '成年立身',
  roll_started: '发起检定',
  roll_resolved: '检定结算',
  world_event: '世界骰事件',
  quest_accepted: '接下委托',
  quest_completed: '委托完成',
  quest_relationship: '托付与交情',
  quest_failed: '委托失利',
  quests_converted_to_legacy: '遗愿留痕',
  wish_completed: '夙愿得偿',
  skill_improved: '技艺精进',
  travel: '长途跋涉',
  rest: '客栈休整',
  heal: '医馆疗伤',
  odd_job: '市集短工',
  outlaw_job: '江湖黑活',
  wanted_checkpoint: '官差盘查',
  clue_gained: '获知把柄',
  clue_sold: '黑市售密',
  clue_submitted: '呈报官府',
  companion_joined: '结伴同行',
  companion_left: '道别散伙',
  companion_shield: '伙伴挡灾',
  estate_founded: '置办祖宅',
  estate_cache_sealed: '封存秘匣',
  estate_cache_opened: '启封秘匣',
  estate_ruined: '祖宅遭劫',
  legend_quest_completed: '前世秘闻',
  group_clout_changed: '势力消长',
  npc_free_chat: '自由搭话',
  wish_chosen: '立下心愿',
  clock_advanced: '进度钟推进',
  clock_triggered: '危机钟满格',
  clock_cleared: '进度钟消解',
  character_retired: '归隐传火',
  visited_retired_legend: '拜访归隐前辈',
  oracle_rumor: '坊间神谕',
  talk_npc: '攀谈交际',
  rumor_npc: '打听消息',
  gift_npc: '赠礼结交',
  trade_npc: '市井买卖',
  intimidate_npc: '威慑对抗',
  persuade_npc: '劝说对抗',
  item_used: '使用物品',
  item_pawned: '典当换银',
  item_gifted: '赠物结缘',
  trouble_triggered: '隐患爆发',
  trouble_deferred: '隐患暂缓',
  trouble_resolved: '隐患了断',
  trait_roleplay: '顺从本性',
  infancy_quick_echo: '前世回响',
  location_status_changed: '世态更易',
  regional_change: '地方变迁',
  bond_formed: '缔结羁绊',
  trace_inspect: '察看留痕',
  trace_bury: '收敛立坟',
  trace_loot: '拾取遗物',
  year_passed: '岁次更迭',
  passing_years: '流年过渡',
  character_died: '一世落幕',
  takeover_chosen: '接替续写',
  free_action_rejected: '自由行动受阻',
  group_card_created: '收录群体',
  group_card_discovered: '收录群体',
  group_card_updated: '修订群体',
  group_card_deleted: '移除群体',
  trait_card_created: '收录特质',
  trait_card_discovered: '收录特质',
  trait_card_updated: '修订特质',
  trait_card_deleted: '移除特质',
  npc_promoted: '结识人物',
  infancy_skipped: '跳过幼年',
  story_directives_updated: '修订世界志',
  ai_world_expanded: 'AI 世界志',
  ai_npc_enriched: 'AI 人物志',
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
  restCost: 25,
  restHeal: 3,
  clinicDays: 5,
  clinicCost: 55,
  clinicHeal: 6,

  // Money & economy
  travelCostPerDay: 12,
  giftCost: 30,
  oddJobMinReward: 30,
  oddJobMaxReward: 55,
  oddJobDays: 4,

  // Near-death check
  nearDeathBaseDc: 15,
  nearDeathDcPerScar: 2,
  nearDeathOverkillThreshold: -3,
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
  longevityDcPerYear: 0.85,
  longevityFateMaxAge: 68,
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

  // Adult bonds (sworn / marry / apprentice)
  bondAffinityThreshold: 70,
  maxSwornBonds: 2,
  maxApprentices: 2,
  bondCostSworn: 20,
  bondCostMarry: 60,
  bondCostApprentice: 10,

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
