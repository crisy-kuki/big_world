import type { TranslatedFreeAction } from './ai';
import type { AttributeKey, SearchAction, SkillKey, Trade } from './character';
import type {
  DifficultyTier,
  PendingRoll,
  ResolvedRoll,
  RollMode,
  WorldDomain,
  WorldPhase,
} from './world';

export interface ActiveQuest {
  id: string;
  archetypeId: string;
  title: string;
  summary: string;
  giverNpcId: string;
  giverName: string;
  hookText: string;
  targetLocationId: string;
  /** Separate stop on a mixed route. Older saves use targetLocationId for every stop. */
  wildernessLocationId?: string;
  currentStageId: string;
  stageIndex: number;
  status: 'active' | 'completed' | 'failed' | 'abandoned_by_death' | 'handed_over';
  startedYear: number;
  rewardMoney: number;
  rewardReputation: number;
  rewardSkill: SkillKey;
  legendId?: string;
  isLegacyLegendQuest?: boolean;
}

export interface QuestOffer {
  archetypeId: string;
  title: string;
  summary: string;
  giverNpcId: string;
  giverName: string;
  hookText: string;
  targetLocationId: string;
  wildernessLocationId?: string;
  difficultyLabel: string;
  rewardMoney: number;
  legendId?: string;
  isLegacyLegendQuest?: boolean;
}

export interface LegacyQuestHook {
  id: string;
  originalQuestId: string;
  /** Older saves can recover these details from the archived original quest. */
  isRetirement?: boolean;
  giverName?: string;
  currentStageId?: string;
  stageIndex?: number;
  rewardMoney?: number;
  rewardReputation?: number;
  rewardSkill?: SkillKey;
  legendId?: string;
  isLegacyLegendQuest?: boolean;
  acceptedQuestId?: string;
  archetypeId: string;
  deceasedId: string;
  deceasedName: string;
  title: string;
  summary: string;
  targetLocationId: string;
  wildernessLocationId?: string;
  giverNpcId: string;
  accepted: boolean;
  dismissed: boolean;
}

export interface SceneAction {
  id: string;
  label: string;
  kind:
    | 'quest'
    | 'talk'
    | 'travel'
    | 'rest'
    | 'heal'
    | 'odd_job'
    | 'passing_years'
    | 'combat'
    | 'trace'
    | 'aftermath'
    | 'building'
    | 'accept_quest'
    | 'trouble'
    | 'roleplay_trait'
    | 'outlaw_job'
    | 'visit_retired'
    | 'retire'
    | 'explore';
  attribute?: AttributeKey;
  skill?: SkillKey;
  difficulty?: DifficultyTier;
  /** Effective DC shown transparently on action button */
  dc?: number;
  /** Active PC's current total modifier for this check */
  modifier?: number;
  /** Dynamic DC note (e.g. storyteller tension adjustment) */
  dcNote?: string;
  /** Situational 2d20 mode (advantage / disadvantage / normal) */
  rollMode?: RollMode;
  /** Human-readable situational reasons behind rollMode */
  rollModeReasons?: string[];
  costMoney?: number;
  costDays?: number;
  disabled?: boolean;
  disabledReason?: string;
  payload: Record<string, unknown>;
}

export interface PresentNpcSummary {
  id: string;
  name: string;
  occupation: string;
  age: number;
  isKeyNpc?: boolean;
  isRetiredLegend?: boolean;
  relationText: string;
}

export interface ActiveQuestSummary {
  id: string;
  title: string;
  giverName: string;
  targetLocationId: string;
  targetLocationName: string;
  isHere: boolean;
  isTracked: boolean;
  rewardMoney: number;
}

export interface SceneView {
  phase: WorldPhase;
  locationId: string;
  locationName: string;
  heading: string;
  narration: string;
  presentNpcIds: string[];
  presentNpcsSummary?: PresentNpcSummary[];
  activeQuestsSummary?: ActiveQuestSummary[];
  actions: SceneAction[];
  pendingRoll: PendingRoll | null;
  lastResolvedRoll?: ResolvedRoll;
  freeInputDisabledReason: string;
  availableQuestOffers: QuestOffer[];
}

export type GameCommand =
  | { type: 'KIN_SEARCH'; action: SearchAction }
  | { type: 'PRACTICE_TRADE'; trade: Trade }
  | { type: 'ESTABLISH_TRADE'; groupId?: string }
  | { type: 'INFANCY_CHOOSE_DOMAIN'; domain: WorldDomain; choiceId?: string }
  | { type: 'INFANCY_SKIP' }
  | { type: 'INFANCY_QUICK_ECHO' }
  | { type: 'RESOLVE_PENDING_ROLL'; rollId: string; decision: 'accept' | 'reroll' | 'shift_tier' | 'push' }
  | { type: 'TRAVEL'; destLocationId: string; multiHop?: boolean }
  | { type: 'TALK_NPC'; npcId: string; intent: 'ask' | 'rumor' | 'gift' | 'trade' | 'quest' | 'intimidate' | 'persuade' }
  | { type: 'FORM_BOND'; npcId: string; bondKind: 'sworn' | 'marry' | 'apprentice' }
  | { type: 'TEACH_FAMILY'; npcId: string; skill: SkillKey }
  | { type: 'USE_ITEM'; itemId: string }
  | { type: 'PAWN_ITEM'; itemId: string }
  | { type: 'GIFT_ITEM'; itemId: string; npcId: string }
  | { type: 'TROUBLE_ACTION'; optionId: string }
  | { type: 'ROLEPLAY_TRAIT'; traitName: string }
  | { type: 'DISMISS_PASSING_YEARS_PROMPT' }
  | { type: 'INTERACT_BUILDING'; buildingId: string }
  | { type: 'INTERACT_TRACE'; traceId: string; verb: 'inspect' | 'bury' | 'loot' }
  | { type: 'ACCEPT_QUEST'; offer: QuestOffer }
  | { type: 'QUEST_OPTION'; questId: string; optionId: string }
  | { type: 'COMBAT_ACTION'; stance: 'attack' | 'defend' | 'flee' | 'parley' }
  | { type: 'REST' }
  | { type: 'HEAL' }
  | { type: 'ODD_JOB' }
  | { type: 'OUTLAW_JOB' }
  | { type: 'SELL_CLUE'; clueId: string; buyerNpcId: string }
  | { type: 'SUBMIT_CLUE_YAMEN'; clueId: string }
  | { type: 'INVITE_COMPANION'; npcId: string; hire?: boolean }
  | { type: 'DISMISS_COMPANION' }
  | { type: 'BUY_ESTATE'; customName?: string }
  | { type: 'SEAL_ESTATE_CACHE'; estateId: string; itemIds: string[]; message: string }
  | { type: 'OPEN_ESTATE_CACHE'; estateId: string }
  | { type: 'CHOOSE_WISH'; wishId: string; customTitle?: string; customDescription?: string }
  | { type: 'START_PASSING_YEARS'; years?: number }
  | { type: 'CONFIRM_PASSING_YEARS' }
  | { type: 'AFTERMATH_ACTION'; verb: 'bury' | 'loot' | 'report' | 'accept_legacy' | 'leave'; hookId?: string }
  | { type: 'FREE_ACTION_TRANSLATED'; translated: TranslatedFreeAction }
  | { type: 'CHOOSE_TAKEOVER'; candidateId: string }
  | { type: 'CHOOSE_REINCARNATE' }
  | { type: 'RETIRE_CHARACTER'; heirloomItemId?: string; partingWords?: string }
  | { type: 'VISIT_RETIRED_LEGEND'; legendCharId: string }
  | { type: 'EXPLORE_LOCAL' }
  | { type: 'TRACK_QUEST'; questId: string };
