import type { EraPack } from '@/types/era';
import type { GameCommand, SceneView } from '@/types/scene';
import type { WorldSave } from '@/types/world';
import { discoverEncounterGroupCard, ensureCharacterTraitCards } from './codexEngine';
import { teachFamily } from './familyTeaching';
import {
  chooseReincarnate,
  chooseTakeover,
  performAftermathAction,
  retireCharacter,
  settleDeath,
} from './deathAndLegacy';
import {
  chooseAdultWish,
  chooseInfancyDomain,
  commitInfancyRoll,
  skipInfancy,
  startQuickPredecessorEcho,
} from './infancy';
import { defaultNarrator, type NarratorPort } from './narrator';
import { commitSearchRoll, pursueKin } from './kinSearch';
import { establishTrade, practiceTrade } from './profession';
import {
  acceptQuest,
  checkWishCompletion,
  commitQuestRoll,
  startQuestOption,
  trackActiveQuest,
} from './questEngine';
import {
  buildCurrentScene,
  buyAncestralEstate,
  commitAdultActionRoll,
  commitCombatRoll,
  commitNearDeathRoll,
  dismissCompanion,
  dismissPassingYearsPrompt,
  exploreCurrentLocation,
  formBondWithNpc,
  giftItem,
  interactWithBuilding,
  interactWithTrace,
  inviteCompanion,
  openEstateCache,
  pawnItem,
  performHeal,
  performOddJob,
  performOutlawJob,
  performRest,
  performTraitRoleplay,
  performTroubleAction,
  sealEstateCache,
  sellClueToRival,
  startCombatAction,
  startTranslatedFreeAction,
  submitClueToYamen,
  talkToNpc,
  travelRouteToLocation,
  travelToLocation,
  triggerNearDeathCheck,
  useItem,
  visitRetiredLegend,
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

    case 'INFANCY_QUICK_ECHO':
      nextSave = startQuickPredecessorEcho(save, pack);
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
      } else if (pending.purpose === 'kin_search') {
        nextSave = commitSearchRoll(save, command.rollId, command.decision, pack);
        if (nextSave.characters[nextSave.activeCharacterId].hp <= 0) {
          nextSave = triggerNearDeathCheck(nextSave, '寻亲途中负伤');
        }
      } else if (pending.purpose === 'quest') {
        const res = commitQuestRoll(save, command.rollId, command.decision, pack);
        nextSave = checkWishCompletion(res.save, pack);
        if (res.needsNearDeathCheck) {
          nextSave = triggerNearDeathCheck(nextSave, '执行委托途中重伤');
        }
      } else if (pending.purpose === 'combat') {
        nextSave = commitCombatRoll(save, command.rollId, command.decision).save;
      } else if (pending.purpose === 'adult_action') {
        const ar = commitAdultActionRoll(save, command.rollId, command.decision, pack);
        nextSave = checkWishCompletion(ar.save, pack);
        if (ar.needsNearDeathCheck) {
          nextSave = triggerNearDeathCheck(nextSave, ar.cause);
        }
      } else if (pending.purpose === 'near_death') {
        const nd = commitNearDeathRoll(save, command.rollId, command.decision, pack);
        nextSave = nd.died ? settleDeath(nd.save, nd.cause, pack) : nd.save;
      } else if (pending.purpose === 'longevity') {
        const lg = commitLongevityRoll(save, command.rollId, command.decision);
        nextSave = lg.survived ? lg.save : settleDeath(lg.save, '年迈寿终正寝', pack);
      } else {
        throw new Error(`暂不支持结算该类型掷骰：${pending.purpose}`);
      }
      break;
    }

    case 'TRAVEL':
      nextSave = command.multiHop
        ? travelRouteToLocation(save, command.destLocationId, pack)
        : travelToLocation(save, command.destLocationId, pack);
      if (nextSave.phase === 'adult' && nextSave.pendingRoll === null) {
        const destId =
          nextSave.characters[nextSave.activeCharacterId]?.locationId ?? command.destLocationId;
        nextSave = discoverEncounterGroupCard(nextSave, destId).save;
      }
      break;

    case 'ROLEPLAY_TRAIT':
      nextSave = performTraitRoleplay(save, command.traitName, pack);
      break;

    case 'TALK_NPC':
      nextSave = talkToNpc(save, command.npcId, command.intent, pack);
      nextSave = ensureCharacterTraitCards(nextSave, command.npcId, 'encounter');
      break;

    case 'FORM_BOND':
      nextSave = formBondWithNpc(save, command.npcId, command.bondKind, pack);
      break;

    case 'TEACH_FAMILY':
      nextSave = teachFamily(save, command.npcId, command.skill, pack);
      break;

    case 'USE_ITEM':
      nextSave = useItem(save, command.itemId);
      break;

    case 'PAWN_ITEM':
      nextSave = pawnItem(save, command.itemId);
      break;

    case 'GIFT_ITEM':
      nextSave = giftItem(save, command.itemId, command.npcId);
      break;

    case 'TROUBLE_ACTION':
      nextSave = performTroubleAction(save, command.optionId);
      break;

    case 'DISMISS_PASSING_YEARS_PROMPT':
      nextSave = dismissPassingYearsPrompt(save);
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

    case 'OUTLAW_JOB':
      nextSave = performOutlawJob(save, pack);
      break;

    case 'SELL_CLUE':
      nextSave = sellClueToRival(save, command.clueId, command.buyerNpcId);
      break;

    case 'SUBMIT_CLUE_YAMEN':
      nextSave = submitClueToYamen(save, command.clueId);
      break;

    case 'INVITE_COMPANION':
      nextSave = inviteCompanion(save, command.npcId, command.hire);
      break;

    case 'DISMISS_COMPANION':
      nextSave = dismissCompanion(save);
      break;

    case 'BUY_ESTATE':
      nextSave = buyAncestralEstate(save, command.customName);
      break;

    case 'SEAL_ESTATE_CACHE':
      nextSave = sealEstateCache(save, command.estateId, command.itemIds, command.message);
      break;

    case 'OPEN_ESTATE_CACHE':
      nextSave = openEstateCache(save, command.estateId);
      break;

    case 'PRACTICE_TRADE':
      nextSave = practiceTrade(save, command.trade, pack);
      break;
    case 'ESTABLISH_TRADE':
      nextSave = establishTrade(save, command.groupId, pack);
      break;
    case 'KIN_SEARCH':
      nextSave = pursueKin(save, command.action, pack);
      break;

    case 'CHOOSE_WISH':
      nextSave = chooseAdultWish(
        save,
        command.wishId,
        command.customTitle,
        command.customDescription,
      );
      break;

    case 'START_PASSING_YEARS':
      nextSave = enterPassingYears(save, command.years, pack).save;
      break;

    case 'CONFIRM_PASSING_YEARS':
      nextSave = confirmPassingYears(save);
      break;

    case 'AFTERMATH_ACTION':
      nextSave = performAftermathAction(save, command.verb, pack, command.hookId);
      break;

    case 'FREE_ACTION_TRANSLATED':
      nextSave = startTranslatedFreeAction(save, command.translated);
      break;

    case 'CHOOSE_TAKEOVER':
      nextSave = chooseTakeover(save, command.candidateId, pack);
      break;

    case 'CHOOSE_REINCARNATE':
      nextSave = chooseReincarnate(save, pack);
      break;

    case 'RETIRE_CHARACTER':
      nextSave = retireCharacter(save, pack, {
        heirloomItemId: command.heirloomItemId,
        partingWords: command.partingWords,
      });
      break;

    case 'VISIT_RETIRED_LEGEND':
      nextSave = visitRetiredLegend(save, command.legendCharId, pack);
      break;

    case 'EXPLORE_LOCAL':
      nextSave = exploreCurrentLocation(save, pack);
      break;

    case 'TRACK_QUEST':
      nextSave = trackActiveQuest(save, command.questId);
      break;
  }

  if (
    nextSave.phase === 'adult' ||
    nextSave.phase === 'passing_years' ||
    nextSave.phase === 'aftermath'
  ) {
    nextSave = checkWishCompletion(nextSave, pack);
  }

  return {
    save: nextSave,
    scene: buildCurrentScene(nextSave, pack, narrator),
  };
}
