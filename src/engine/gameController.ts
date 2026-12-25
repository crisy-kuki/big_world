import type { EraPack } from '@/types/era';
import type { GameCommand, SceneView } from '@/types/scene';
import type { WorldSave } from '@/types/world';
import { discoverEncounterGroupCard, ensureCharacterTraitCards } from './codexEngine';
import {
  chooseReincarnate,
  chooseTakeover,
  performAftermathAction,
  settleDeath,
} from './deathAndLegacy';
import { chooseInfancyDomain, commitInfancyRoll, skipInfancy } from './infancy';
import { defaultNarrator, type NarratorPort } from './narrator';
import { acceptQuest, commitQuestRoll, startQuestOption } from './questEngine';
import {
  buildCurrentScene,
  commitAdultActionRoll,
  commitCombatRoll,
  commitNearDeathRoll,
  interactWithBuilding,
  interactWithTrace,
  performHeal,
  performOddJob,
  performRest,
  startCombatAction,
  startTranslatedFreeAction,
  talkToNpc,
  travelToLocation,
  triggerNearDeathCheck,
} from './sceneEngine';
import {
  commitLongevityRoll,
  confirmPassingYears,
  enterPassingYears,
} from './timeAndSim';

export function dispatchGameCommand(
  save: WorldSave,
  command: GameCommand,
  pack: EraPack,
  narrator: NarratorPort = defaultNarrator,
): { save: WorldSave; scene: SceneView } {
  if (save.pendingRoll !== null && command.type !== 'RESOLVE_PENDING_ROLL') {
    throw new Error('当前有待确认的掷骰结果，请先确认或动用命运点。');
  }

  let nextSave = save;

  switch (command.type) {
    case 'INFANCY_CHOOSE_DOMAIN':
      nextSave = chooseInfancyDomain(save, command.domain, pack, command.choiceId);
      break;

    case 'INFANCY_SKIP':
      nextSave = skipInfancy(save, pack);
      if (nextSave.phase === 'adult') {
        nextSave = ensureCharacterTraitCards(nextSave, nextSave.activeCharacterId, 'world_setup');
      }
      break;

    case 'RESOLVE_PENDING_ROLL': {
      const pending = save.pendingRoll;
      if (!pending) throw new Error('当前没有待确认的掷骰。');
      if (pending.purpose === 'infancy') {
        nextSave = commitInfancyRoll(save, command.rollId, command.decision, pack).save;
        if (nextSave.phase === 'adult') {
          nextSave = ensureCharacterTraitCards(nextSave, nextSave.activeCharacterId, 'world_setup');
        }
      } else if (pending.purpose === 'quest') {
        const res = commitQuestRoll(save, command.rollId, command.decision, pack);
        nextSave = res.save;
        if (res.needsNearDeathCheck) {
          nextSave = triggerNearDeathCheck(nextSave, '执行委托途中重伤');
        }
      } else if (pending.purpose === 'combat') {
        nextSave = commitCombatRoll(save, command.rollId, command.decision).save;
      } else if (pending.purpose === 'adult_action') {
        const ar = commitAdultActionRoll(save, command.rollId, command.decision, pack);
        nextSave = ar.save;
        if (ar.needsNearDeathCheck) {
          nextSave = triggerNearDeathCheck(nextSave, ar.cause);
        }
      } else if (pending.purpose === 'near_death') {
        const nd = commitNearDeathRoll(save, command.rollId, command.decision, pack);
        nextSave = nd.died ? settleDeath(nd.save, nd.cause, pack) : nd.save;
      } else if (pending.purpose === 'longevity') {
        const lg = commitLongevityRoll(save, command.rollId, command.decision);
        nextSave = lg.survived ? lg.save : settleDeath(lg.save, '年迈寿终正寝', pack);
      }
      break;
    }

    case 'TRAVEL':
      nextSave = travelToLocation(save, command.destLocationId, pack);
      nextSave = discoverEncounterGroupCard(nextSave, command.destLocationId).save;
      break;

    case 'TALK_NPC':
      nextSave = talkToNpc(save, command.npcId, command.intent, pack);
      nextSave = ensureCharacterTraitCards(nextSave, command.npcId, 'encounter');
      break;

    case 'INTERACT_BUILDING':
      nextSave = interactWithBuilding(save, command.buildingId, pack);
      break;

    case 'INTERACT_TRACE':
      nextSave = interactWithTrace(save, command.traceId, command.verb);
      break;

    case 'ACCEPT_QUEST':
      nextSave = acceptQuest(save, command.offer, pack);
      break;

    case 'QUEST_OPTION':
      nextSave = startQuestOption(save, command.questId, command.optionId, pack);
      break;

    case 'COMBAT_ACTION':
      nextSave = startCombatAction(save, command.stance);
      break;

    case 'REST':
      nextSave = performRest(save, pack);
      break;

    case 'HEAL':
      nextSave = performHeal(save, pack);
      break;

    case 'ODD_JOB':
      nextSave = performOddJob(save, pack);
      break;

    case 'START_PASSING_YEARS':
      nextSave = enterPassingYears(save, command.years, pack).save;
      break;

    case 'CONFIRM_PASSING_YEARS':
      nextSave = confirmPassingYears(save);
      break;

    case 'AFTERMATH_ACTION':
      nextSave = performAftermathAction(save, command.verb, pack);
      break;

    case 'FREE_ACTION_TRANSLATED':
      nextSave = startTranslatedFreeAction(save, command.translated);
      break;

    case 'CHOOSE_TAKEOVER':
      nextSave = chooseTakeover(save, command.candidateId);
      break;

    case 'CHOOSE_REINCARNATE':
      nextSave = chooseReincarnate(save, pack);
      break;
  }

  return {
    save: nextSave,
    scene: buildCurrentScene(nextSave, pack, narrator),
  };
}
