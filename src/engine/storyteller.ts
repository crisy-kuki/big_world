import type { DifficultyTier, RollTier, WorldSave } from '@/types/world';

export interface StorytellerDirective {
  worldDiceChance: number; // 0..1
  preferredDifficulty: DifficultyTier;
  injectPersonalHook: boolean;
  reliefMode: boolean;
}

export function evaluateStoryteller(save: WorldSave): StorytellerDirective {
  const st = save.storyteller;
  const chaosBase = save.chaos === 'chaotic' ? 0.35 : save.chaos === 'unrest' ? 0.25 : 0.15;

  const recentFails = st.recentOutcomes.filter(
    (t) => t === 'failure' || t === 'crit_failure',
  ).length;
  const reliefMode = st.tension >= 75 || recentFails >= 3;

  let worldDiceChance = 0;
  if (st.worldDiceCooldown <= 0 && !reliefMode) {
    worldDiceChance = Math.min(0.65, chaosBase + st.turnsSinceMajorEvent * 0.08);
  } else if (st.worldDiceCooldown <= 0 && reliefMode) {
    worldDiceChance = 0.08;
  }

  let preferredDifficulty: DifficultyTier = 'normal';
  if (reliefMode) {
    preferredDifficulty = 'easy';
  } else if (st.tension >= 45) {
    preferredDifficulty = 'hard';
  } else if (st.tension <= 20) {
    preferredDifficulty = 'normal';
  }

  const injectPersonalHook = st.turnsSinceMajorEvent >= 2 || save.generation >= 2;

  return {
    worldDiceChance,
    preferredDifficulty,
    injectPersonalHook,
    reliefMode,
  };
}

/**
 * Translates storyteller pacing (preferredDifficulty / tension / reliefMode) into a gentle ±1..±2
 * dynamic DC adjustment for quest, exploration, and trouble checks.
 */
export function getStorytellerDcAdjustment(save: WorldSave): { delta: number; reason?: string } {
  const dir = evaluateStoryteller(save);
  const st = save.storyteller;
  const recentFails = st.recentOutcomes.filter(
    (t) => t === 'failure' || t === 'crit_failure',
  ).length;

  if (dir.reliefMode || dir.preferredDifficulty === 'easy') {
    const delta = st.tension >= 85 || recentFails >= 4 ? -2 : -1;
    return { delta, reason: `喘息期 DC${delta}` };
  }
  if (dir.preferredDifficulty === 'hard') {
    const delta = st.tension >= 65 ? 2 : 1;
    return { delta, reason: delta === 2 ? '局势紧绷 DC+2' : '局势紧张 DC+1' };
  }
  return { delta: 0 };
}

export function recordStorytellerOutcome(
  save: WorldSave,
  tier: RollTier,
  isMajorEvent = false,
): WorldSave {
  const st = save.storyteller;
  let delta = 0;
  if (tier === 'crit_failure') delta = 22;
  else if (tier === 'failure') delta = 12;
  else if (tier === 'success') delta = -6;
  else if (tier === 'crit_success') delta = -14;

  const nextTension = Math.max(0, Math.min(100, st.tension + delta));
  const recentOutcomes = [...st.recentOutcomes, tier].slice(-6);

  return {
    ...save,
    storyteller: {
      tension: isMajorEvent && nextTension > 70 ? nextTension - 15 : nextTension,
      turnsSinceMajorEvent: isMajorEvent ? 0 : st.turnsSinceMajorEvent + 1,
      recentOutcomes,
      worldDiceCooldown: isMajorEvent ? 2 : Math.max(0, st.worldDiceCooldown - 1),
    },
  };
}
