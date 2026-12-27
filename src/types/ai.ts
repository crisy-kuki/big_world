import type { AttributeKey, SkillKey } from './character';
import type { DifficultyTier, NarrativeScale, RollTier } from './world';

export type AiPresetId = 'deepseek' | 'local_qwen' | 'custom';
export type AiInvolvementMode = 'full' | 'fast' | 'offline';

export interface AiPresetProfile {
  baseUrl: string;
  apiKey: string;
  model: string;
  useProxy: boolean;
  disableThinking: boolean;
  idleTimeoutMs: number;
}

export interface AiStoredSettings {
  enabled: boolean;
  activePreset: AiPresetId;
  /** The launcher (`启动大世书.bat`) switches to the installed local model on start until the player saves a setup of their own. */
  launcherLocalAi: boolean;
  streamEnabled: boolean;
  autoSceneNarration: boolean;
  involvementMode?: AiInvolvementMode;
  temperature: number;
  profiles: Record<AiPresetId, AiPresetProfile>;
}

export interface AiConfig {
  enabled: boolean;
  preset: AiPresetId;
  baseUrl: string;
  apiKey: string;
  model: string;
  useProxy: boolean;
  streamEnabled: boolean;
  autoSceneNarration: boolean;
  involvementMode?: AiInvolvementMode;
  disableThinking: boolean;
  idleTimeoutMs: number;
  temperature: number;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export type FreeActionSideEffect =
  | { kind: 'moneyDelta'; amount: number }
  | { kind: 'hpDelta'; amount: number }
  | { kind: 'reputationDelta'; amount: number }
  | { kind: 'addFact'; summary: string }
  | { kind: 'affinityDelta'; targetNpcId: string; amount: number };

export interface TranslatedFreeAction {
  feasible: boolean;
  rejectReason?: string;
  userText: string;
  label: string;
  attribute: AttributeKey;
  skill?: SkillKey;
  difficulty: DifficultyTier;
  /** Present only when an active quest is running; every tier maps to a legal stage exit */
  questId?: string;
  questExitMapping?: Record<RollTier, string>;
  sideEffects: FreeActionSideEffect[];
  outcomePreview: Record<RollTier, string>;
  outcomeText: Record<RollTier, string>;
}

export interface AiContextSlice {
  eraName: string;
  styleTone: string;
  supernatural: 'none' | 'low' | 'high';
  worldTitle: string;
  worldSummary: string;
  longBackgroundExcerpt?: string;
  collectiveEthos?: string;
  toneOverride?: string;
  centralConflict?: string;
  narrativeScale?: NarrativeScale;
  narrativeTaboos?: string;
  factions: string[];
  customs: string;
  relevantGroupCards: Array<{
    id: string;
    name: string;
    sharedTraits: string[];
    description: string;
    attitudeNote?: string;
  }>;
  relevantTraitCards: Array<{
    id: string;
    name: string;
    characterName?: string;
    summary: string;
    behaviorGuide: string;
  }>;
  keyNpcHighlights: Array<{
    id: string;
    name: string;
    occupation: string;
    locationName: string;
    traits: string[];
    goal: string;
  }>;
  year: number;
  seasonLabel: string;
  generation: number;
  phase: string;
  location: {
    id: string;
    name: string;
    kind: string;
    description: string;
    statusTags?: string[];
  };
  presentNpcs: Array<{
    id: string;
    name: string;
    occupation: string;
    traits: string[];
    groupNames?: string[];
    goal: string;
    affinityWithPlayer?: number;
  }>;
  player: {
    id: string;
    name: string;
    age: number;
    occupation: string;
    socialClass: string;
    hp: number;
    maxHp: number;
    money: number;
    reputation: number;
    fatePoints: number;
    traits: string[];
    conditions: string[];
    inventoryNames: string[];
    backgroundSummary?: string;
    wish?: string;
  };
  activeQuest?: {
    id: string;
    title: string;
    summary: string;
    giverName: string;
    stageId: string;
    stageTitle: string;
    stageDescription: string;
    legalNextStageIds: string[];
  };
  relevantFacts: string[];
  recentEvents: string[];
  earlierSummary: string;
  innerVoiceLine?: string;
  oracleSeed?: string;
}
