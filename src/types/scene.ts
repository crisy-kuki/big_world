import type { TranslatedFreeAction } from './ai';
import type { AttributeKey, SkillKey } from './character';
import type {
  DifficultyTier,
  PendingRoll,
  ResolvedRoll,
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
  currentStageId: string;
  stageIndex: number;
  status: 'active' | 'completed' | 'failed' | 'abandoned_by_death';
  startedYear: number;
  rewardMoney: number;
  rewardReputation: number;
  rewardSkill: SkillKey;
}

export interface QuestOffer {
  archetypeId: string;
  title: string;
  summary: string;
  giverNpcId: string;
  giverName: string;
  hookText: string;
  targetLocationId: string;
  difficultyLabel: string;
  rewardMoney: number;
}

export interface LegacyQuestHook {
  id: string;
  originalQuestId: string;
  archetypeId: string;
  deceasedId: string;
  deceasedName: string;
  title: string;
  summary: string;
  targetLocationId: string;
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
    | 'accept_quest';
  attribute?: AttributeKey;
  skill?: SkillKey;
  difficulty?: DifficultyTier;
  costMoney?: number;
  costDays?: number;
  disabled?: boolean;
  disabledReason?: string;
  payload: Record<string, unknown>;
}

export interface SceneView {
  phase: WorldPhase;
  locationId: string;
  locationName: string;
  heading: string;
  narration: string;
  presentNpcIds: string[];
  actions: SceneAction[];
  pendingRoll: PendingRoll | null;
  lastResolvedRoll?: ResolvedRoll;
  freeInputDisabledReason: string;
  availableQuestOffers: QuestOffer[];
}

export type GameCommand =
  | { type: 'INFANCY_CHOOSE_DOMAIN'; domain: WorldDomain; choiceId?: string }
  | { type: 'INFANCY_SKIP' }
  | { type: 'RESOLVE_PENDING_ROLL'; rollId: string; decision: 'accept' | 'reroll' | 'shift_tier' }
  | { type: 'TRAVEL'; destLocationId: string }
  | { type: 'TALK_NPC'; npcId: string; intent: 'ask' | 'rumor' | 'gift' | 'trade' | 'quest' | 'intimidate' }
  | { type: 'INTERACT_BUILDING'; buildingId: string }
  | { type: 'INTERACT_TRACE'; traceId: string; verb: 'inspect' | 'bury' | 'loot' }
  | { type: 'ACCEPT_QUEST'; offer: QuestOffer }
  | { type: 'QUEST_OPTION'; questId: string; optionId: string }
  | { type: 'COMBAT_ACTION'; stance: 'attack' | 'defend' | 'flee' | 'parley' }
  | { type: 'REST' }
  | { type: 'HEAL' }
  | { type: 'ODD_JOB' }
  | { type: 'START_PASSING_YEARS'; years?: number }
  | { type: 'CONFIRM_PASSING_YEARS' }
  | { type: 'AFTERMATH_ACTION'; verb: 'bury' | 'loot' | 'report' | 'accept_legacy' | 'leave' }
  | { type: 'FREE_ACTION_TRANSLATED'; translated: TranslatedFreeAction }
  | { type: 'CHOOSE_TAKEOVER'; candidateId: string }
  | { type: 'CHOOSE_REINCARNATE' };
