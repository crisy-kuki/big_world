import type {
  AttributeKey,
  Character,
  Item,
  SkillKey,
  SocialClass,
} from './character';
import type { ActiveQuest, LegacyQuestHook } from './scene';

export type WorldPhase =
  | 'infancy'
  | 'adult'
  | 'combat'
  | 'passing_years'
  | 'aftermath'
  | 'death_settlement';

export type ChaosLevel = 'peaceful' | 'unrest' | 'chaotic';
export type SupernaturalLevel = 'none' | 'low' | 'high';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export type RollTier = 'crit_failure' | 'failure' | 'success' | 'crit_success';
export type DifficultyTier = 'easy' | 'normal' | 'hard' | 'extreme';
export type WorldDomain = 'weather' | 'war' | 'wildlife' | 'health';

export interface RngState {
  state: number;
}

export type PendingRollPurpose =
  | 'infancy'
  | 'quest'
  | 'adult_action'
  | 'combat'
  | 'near_death'
  | 'longevity'
  | 'world_event';

export interface PendingRoll {
  rollId: string;
  purpose: PendingRollPurpose;
  label: string;
  actorId: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  difficulty: DifficultyTier;
  dc: number;
  rawD20: number;
  modifier: number;
  total: number;
  tier: RollTier;
  canUseFate: boolean;
  fateUsed: boolean;
  context: Record<string, unknown>;
  preview: Record<RollTier, string>;
}

export interface ResolvedRoll {
  rollId: string;
  purpose: PendingRollPurpose;
  label: string;
  actorId: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  difficulty: DifficultyTier;
  rawD20: number;
  modifier: number;
  total: number;
  dc: number;
  tier: RollTier;
  usedFate?: 'reroll' | 'shift_tier';
  originalTier?: RollTier;
  context: Record<string, unknown>;
}

export type BuildingKind =
  | 'inn'
  | 'market'
  | 'clinic'
  | 'yamen'
  | 'notice'
  | 'home'
  | 'shrine'
  | 'camp';

export interface Building {
  id: string;
  name: string;
  kind: BuildingKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type LocationKind = 'city' | 'town' | 'village' | 'wilderness';
export type TerrainKind = 'plain' | 'hill' | 'forest' | 'river' | 'mountain';

export interface LocationNode {
  id: string;
  name: string;
  kind: LocationKind;
  terrain: TerrainKind;
  x: number;
  y: number;
  description: string;
  discovered: boolean;
  buildings: Building[];
}

export interface RoadEdge {
  fromId: string;
  toId: string;
  days: number;
  danger: number; // 1 ~ 3
}

export interface WorldMap {
  regionName: string;
  locations: LocationNode[];
  roads: RoadEdge[];
}

export interface WorldFact {
  id: string;
  year: number;
  season: Season;
  locationId: string;
  involvedNpcIds: string[];
  tags: string[];
  summary: string;
  weight: number;
}

export interface Trace {
  id: string;
  kind: 'corpse' | 'grave' | 'relic';
  locationId: string;
  x: number;
  y: number;
  ownerCharacterId: string;
  ownerName: string;
  createdYear: number;
  buriedByNpcId?: string;
  items: Item[];
  inspected: boolean;
  looted: boolean;
  description: string;
}

export interface LegendEntry {
  id: string;
  year: number;
  locationId: string;
  subjectCharacterId?: string;
  title: string;
  originalText: string;
  tags: string[];
}

export interface Biography {
  id: string;
  generation: number;
  characterId: string;
  name: string;
  birthYear: number;
  deathYear: number;
  deathCause: string;
  deathLocationName: string;
  backgroundTitle: string;
  wishTitle?: string;
  wishCompleted: boolean;
  summary: string;
  highlights: string[];
}

export interface EventLogEntry {
  id: string;
  seq: number;
  year: number;
  season: Season;
  dayOfYear: number;
  type: string;
  actorId?: string;
  locationId?: string;
  summary: string;
  payload?: Record<string, unknown>;
}

export interface NarrativeEntry {
  id: string;
  year: number;
  season: Season;
  kind: 'narration' | 'roll' | 'system' | 'event' | 'dialogue';
  text: string;
}

export interface CustomWorldInput {
  premise: string;
  dynastyName?: string;
  factions?: string;
  customs?: string;
  rumors?: string[];
}

export interface InfancyState {
  round: number; // 1..4
  totalRounds: number;
  familyWealth: number; // 1..5
  flags: string[];
  highlights: string[];
  isReincarnation: boolean;
  predecessorId?: string;
  lastRoundText?: string;
  pendingChoicePrompt?: string;
  pendingChoiceOptions?: Array<{ id: string; label: string; domain: WorldDomain }>;
}

export interface CombatState {
  enemyName: string;
  enemyHp: number;
  enemyMaxHp: number;
  enemyAttack: number;
  enemyDefense: number;
  enemyNpcId?: string;
  round: number;
  contextLabel: string;
  questContext?: { questId: string; stageId: string };
  log: string[];
}

export interface PassingYearsState {
  yearsAdvanced: number;
  summaryLines: string[];
  eventsTriggered: string[];
  awaitingLongevityCheck: boolean;
  pendingDeathCause?: string;
}

export interface AftermathState {
  deceasedId: string;
  deceasedName: string;
  traceId: string;
  locationId: string;
  legacyHook?: LegacyQuestHook;
  resolved: boolean;
}

export interface TakeoverCandidate {
  characterId: string;
  name: string;
  age: number;
  occupation: string;
  socialClass: SocialClass;
  distanceDays: number;
  relationLabel: string;
  isDiscoverer: boolean;
  powerTier: number;
  troubleWarning?: string;
}

export interface DeathSettlementState {
  deceasedId: string;
  cause: string;
  locationId: string;
  year: number;
  biographyId: string;
  leftItems: Item[];
  candidates: TakeoverCandidate[];
}

export interface StorytellerState {
  tension: number; // 0..100
  turnsSinceMajorEvent: number;
  recentOutcomes: RollTier[];
  worldDiceCooldown: number;
}

export interface WorldSave {
  schemaVersion: number;
  id: string;
  seed: string;
  rngState: RngState;
  eraId: string;
  worldTitle: string;
  presetId: string;
  worldSummary: string;
  factions: string[];
  customs: string;
  customBackground?: CustomWorldInput;
  chaos: ChaosLevel;
  supernatural: SupernaturalLevel;
  year: number;
  season: Season;
  dayOfYear: number; // 1..360
  generation: number;
  phase: WorldPhase;
  pendingRoll: PendingRoll | null;
  activeCharacterId: string;
  map: WorldMap;
  characters: Record<string, Character>;
  activeQuests: ActiveQuest[];
  completedQuestIds: string[];
  legacyHooks: LegacyQuestHook[];
  facts: WorldFact[];
  traces: Trace[];
  legends: LegendEntry[];
  biographies: Biography[];
  eventLog: EventLogEntry[];
  narrativeLog: NarrativeEntry[];
  storyteller: StorytellerState;
  infancyState?: InfancyState;
  combatState?: CombatState;
  passingYearsState?: PassingYearsState;
  aftermathState?: AftermathState;
  deathSettlementState?: DeathSettlementState;
  lastResolvedRoll?: ResolvedRoll;
  nextIdCounter: number;
}
