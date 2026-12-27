import type { AttributeKey, Item, SkillKey, SocialClass, Wish } from './character';
import type { ChaosLevel, CustomWorldInput, DifficultyTier, RollTier, WorldDomain } from './world';

export interface PresetBackground {
  id: string;
  name: string;
  tagline: string;
  dynastyName: string;
  regionName: string;
  summary: string;
  factions: string[];
  customs: string;
  rumors: string[];
  defaultChaos: ChaosLevel;
  /** Opening-setup factions mapped to the occupations their members are drawn from, by faction name */
  factionMembers?: Record<string, string[]>;
}

export interface WorldCreationConfig {
  seed: string;
  eraId: string;
  presetId: string;
  chaos: ChaosLevel;
  supernatural?: 'none' | 'low' | 'high';
  ironman?: boolean;
  /** Optional desired number of locations on the world map (default 9; no upper cap). */
  locationCount?: number;
  /** Optional starting location picked from the map preview. */
  startLocationId?: string;
  /** Optional flag to start directly as a 16-year-old adult ready to explore the map. */
  startAsAdult?: boolean;
  customBackground?: CustomWorldInput;
}

export interface WorldEventEffects {
  wealthDelta?: number;
  hpDelta?: number;
  moneyDelta?: number;
  reputationDelta?: number;
  addFlag?: string;
  addScar?: { name: string; maxHpPenalty: number };
  addItem?: Omit<Item, 'id'>;
  grantSkill?: SkillKey;
  attrDelta?: Partial<Record<AttributeKey, number>>;
  spawnCombat?: { enemyName: string; enemyHp: number; enemyAttack: number; enemyDefense: number };
  instantDeath?: boolean;
  factTag?: string;
}

export interface WorldEventEntry {
  id: string;
  domain: WorldDomain;
  tier: RollTier;
  phases: Array<'infancy' | 'adult' | 'reincarnation'>;
  chaosFilter?: ChaosLevel[];
  requireFlag?: string;
  title: string;
  text: string;
  factSummary: string;
  effects: WorldEventEffects;
}

export interface QuestStageOutcome {
  text: string;
  nextStageId: string | 'COMPLETE' | 'FAIL';
  hpDelta?: number;
  moneyDelta?: number;
  reputationDelta?: number;
  days?: number;
  addFact?: string;
  triggerCombat?: { enemyName: string; enemyHp: number; enemyAttack: number; enemyDefense: number };
  grantSkillExp?: SkillKey;
  suppressBaseRewards?: boolean;
  suppressBaseReputation?: boolean;
}

export interface QuestStageOption {
  id: string;
  label: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  difficulty: DifficultyTier;
  outcomes: Record<RollTier, QuestStageOutcome>;
}

export interface QuestStage {
  id: string;
  title: string;
  description: string;
  locationHint: 'current' | 'other_settlement' | 'wilderness';
  options: QuestStageOption[];
}

export interface QuestArchetype {
  id: string;
  archetype: string;
  titleTemplate: string;
  summaryTemplate: string;
  hookPreference: Array<'wish' | 'close_npc' | 'background' | 'predecessor' | 'reputation'>;
  minChaos?: ChaosLevel[];
  rewardMoney: number;
  rewardReputation: number;
  rewardSkill: SkillKey;
  stages: QuestStage[];
  legacyHookTitle: string;
  legacyHookSummary: string;
}

export interface WishTemplate {
  id: string;
  kind: Wish['kind'];
  title: string;
  description: string;
  triggerFlag?: string;
  targetAmount?: number;
}

export interface EraPack {
  simulation?: import('@/sim/model').RuleBook;
  id: string;
  name: string;
  description: string;
  startYear: number;
  presets: PresetBackground[];
  surnames: string[];
  givenNamesMale: string[];
  givenNamesFemale: string[];
  occupationsByClass: Record<SocialClass, string[]>;
  traits: string[];
  traitsByClass?: Record<SocialClass, string[]>;
  goals: string[];
  secrets: string[];
  appearances: string[];
  settlementNames: {
    city: string[];
    town: string[];
    village: string[];
    wilderness: string[];
  };
  heirlooms: Array<Omit<Item, 'id'>>;
  shopItems: Array<Omit<Item, 'id'>>;
  wishTemplates: WishTemplate[];
  worldEvents: WorldEventEntry[];
  questArchetypes: QuestArchetype[];
  infancyChoices: Array<{
    round: number;
    prompt: string;
    options: Array<{ id: string; label: string; domain: WorldDomain }>;
  }>;
  styleGuide: {
    tone: string;
    currencyUnit: string;
    legendDriftTemplates: string[];
  };
}
