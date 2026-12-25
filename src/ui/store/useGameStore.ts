import { computed, ref } from 'vue';
import {
  isAiReady,
  loadAiSettings,
  saveAiSettings,
  toActiveAiConfig,
} from '@/ai/aiConfigStore';
import { translateFreeAction } from '@/ai/freeActionTranslator';
import {
  streamPolishBiography,
  streamPolishLegend,
  streamSceneNarration,
} from '@/ai/streamingNarrator';
import {
  applyNpcEnrichmentToLatestSave,
  enrichNpcWithAi,
  expandWorldSetupWithAi,
  generateEncounterGroupWithAi,
  polishQuestOffersWithAi,
} from '@/ai/worldAndNpcAi';
import { loadAncientEraPack } from '@/data/ancient';
import {
  deleteGroupCard,
  deleteTraitCard,
  updateStoryDirectives,
  upsertGroupCard,
  upsertTraitCard,
  type GroupCardUpsertInput,
  type TraitCardUpsertInput,
} from '@/engine/codexEngine';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { saveRepository, type SaveSlotMeta } from '@/storage/saveRepository';
import type { AiStoredSettings } from '@/types/ai';
import type { EraPack, WorldCreationConfig } from '@/types/era';
import type { GameCommand, QuestOffer, SceneView } from '@/types/scene';
import type { StoryDirectives, WorldDomain, WorldSave } from '@/types/world';

const eraPack = ref<EraPack>(loadAncientEraPack());
const currentSlotId = ref<string>('slot_1');
const worldSave = ref<WorldSave | null>(null);
const slots = ref<SaveSlotMeta[]>([]);
const errorMessage = ref<string | null>(null);
const busy = ref<boolean>(false);

// AI reactive state (strictly outside WorldSave)
const aiSettings = ref<AiStoredSettings>(loadAiSettings());
const aiNotice = ref<string | null>(null);
const worldIntroStreaming = ref<boolean>(false);
const worldIntroStreamText = ref<string>('');
const freeActionBusy = ref<boolean>(false);
const codexBusy = ref<boolean>(false);
const unreadCodexCards = ref<number>(0);

// Scene streaming & stale-guard state
const sceneStreaming = ref<boolean>(false);
const streamedHeading = ref<string | null>(null);
const streamedNarration = ref<string | null>(null);
const streamedActionLabels = ref<Record<string, string>>({});
const polishedOffersMap = ref<Record<string, QuestOffer>>({});
const bioStreamMap = ref<Record<string, string>>({});
const legendStreamMap = ref<Record<string, string>>({});

let sceneStreamSeq = 0;
let activeSceneAbort: AbortController | null = null;
let activeFreeActionAbort: AbortController | null = null;
const enrichingNpcIds = new Set<string>();

const MAJOR_NARRATION_COMMANDS = new Set<GameCommand['type']>([
  'RESOLVE_PENDING_ROLL',
  'TRAVEL',
  'ACCEPT_QUEST',
  'CONFIRM_PASSING_YEARS',
  'CHOOSE_TAKEOVER',
  'AFTERMATH_ACTION',
]);

function cancelActiveSceneStream() {
  sceneStreamSeq++;
  if (activeSceneAbort) {
    activeSceneAbort.abort();
    activeSceneAbort = null;
  }
  sceneStreaming.value = false;
  streamedHeading.value = null;
  streamedNarration.value = null;
  streamedActionLabels.value = {};
}

export function useGameStore() {
  const aiConfig = computed(() => toActiveAiConfig(aiSettings.value));
  const aiReady = computed(() => isAiReady(aiConfig.value));

  const aiStatusLabel = computed(() => {
    if (!aiSettings.value.enabled) return '离线模板';
    if (!aiReady.value) return 'AI 未配置';
    if (aiConfig.value.preset === 'deepseek') return `DeepSeek · ${aiConfig.value.model}`;
    if (aiConfig.value.preset === 'local_qwen') return `本地千问 · ${aiConfig.value.model}`;
    return `自定义 · ${aiConfig.value.model}`;
  });

  const activeCharacter = computed(() => {
    if (!worldSave.value) return null;
    return worldSave.value.characters[worldSave.value.activeCharacterId] ?? null;
  });

  const currentScene = computed<SceneView | null>(() => {
    if (!worldSave.value || !activeCharacter.value) return null;
    const base = buildCurrentScene(worldSave.value, eraPack.value);
    const mergedActions = base.actions.map((act) => {
      let label = streamedActionLabels.value[act.id] ?? act.label;
      let payload = act.payload;
      if (act.kind === 'accept_quest' && act.payload.offer) {
        const origOffer = act.payload.offer as QuestOffer;
        const polished = polishedOffersMap.value[origOffer.archetypeId];
        if (polished) {
          label = `接下委托：${polished.title}（${polished.rewardMoney}钱）`;
          payload = { ...act.payload, offer: polished };
        }
      }
      return { ...act, label, payload };
    });

    return {
      ...base,
      heading: streamedHeading.value ?? base.heading,
      narration: streamedNarration.value ?? base.narration,
      actions: mergedActions,
    };
  });

  function updateAiSettings(next: AiStoredSettings) {
    aiSettings.value = next;
    saveAiSettings(next);
    aiNotice.value = null;
    if (!next.enabled) {
      cancelActiveSceneStream();
    }
  }

  async function refreshSlots() {
    slots.value = await saveRepository.listSlots();
  }

  async function persist(save: WorldSave) {
    worldSave.value = save;
    await saveRepository.saveSlot(currentSlotId.value, save);
    await refreshSlots();
  }

  function skipSceneStream() {
    cancelActiveSceneStream();
  }

  async function runSceneAiNarration(saveSnapshot: WorldSave, targetNarrativeEntryId?: string) {
    if (
      !aiReady.value ||
      !aiConfig.value.autoSceneNarration ||
      saveSnapshot.pendingRoll !== null ||
      saveSnapshot.phase === 'infancy' ||
      saveSnapshot.phase === 'death_settlement'
    ) {
      return;
    }

    cancelActiveSceneStream();
    const mySeq = ++sceneStreamSeq;
    const controller = new AbortController();
    activeSceneAbort = controller;
    sceneStreaming.value = true;
    streamedNarration.value = '';
    streamedHeading.value = null;
    streamedActionLabels.value = {};
    aiNotice.value = null;

    const baseScene = buildCurrentScene(saveSnapshot, eraPack.value);

    const result = await streamSceneNarration(
      saveSnapshot,
      baseScene,
      eraPack.value,
      aiConfig.value,
      {
        onNarrationDelta: (chunk) => {
          if (mySeq !== sceneStreamSeq) return;
          streamedNarration.value = (streamedNarration.value ?? '') + chunk;
        },
        onFallback: (reason) => {
          if (mySeq !== sceneStreamSeq) return;
          aiNotice.value = reason;
        },
      },
      { signal: controller.signal },
    );

    if (mySeq !== sceneStreamSeq) return;
    sceneStreaming.value = false;
    activeSceneAbort = null;

    if (result.usedFallback) {
      streamedNarration.value = null;
      streamedHeading.value = null;
      streamedActionLabels.value = {};
      return;
    }

    streamedHeading.value = result.heading;
    streamedNarration.value = result.narration;
    streamedActionLabels.value = result.actionLabels;

    // Update the turn's narrativeLog entry IN PLACE so template & AI prose never double-flicker
    if (worldSave.value && targetNarrativeEntryId && result.narration) {
      const idx = worldSave.value.narrativeLog.findIndex((e) => e.id === targetNarrativeEntryId);
      if (idx !== -1) {
        const updatedLog = [...worldSave.value.narrativeLog];
        updatedLog[idx] = { ...updatedLog[idx], text: result.narration };
        await persist({ ...worldSave.value, narrativeLog: updatedLog });
      }
    }
  }

  async function triggerOfferPolishIfReady(saveSnapshot: WorldSave) {
    if (!aiReady.value || saveSnapshot.phase !== 'adult' || saveSnapshot.pendingRoll) return;
    const base = buildCurrentScene(saveSnapshot, eraPack.value);
    if (base.availableQuestOffers.length === 0) return;
    const res = await polishQuestOffersWithAi(
      saveSnapshot,
      base.availableQuestOffers,
      eraPack.value,
      aiConfig.value,
    );
    if (!res.usedFallback) {
      const map: Record<string, QuestOffer> = {};
      for (const o of res.offers) map[o.archetypeId] = o;
      polishedOffersMap.value = map;
    }
  }

  async function dispatch(command: GameCommand) {
    if (!worldSave.value) return;
    cancelActiveSceneStream();
    errorMessage.value = null;
    aiNotice.value = null;
    try {
      const prevPhase = worldSave.value.phase;
      const prevLogLen = worldSave.value.narrativeLog.length;
      const prevCardTotal =
        (worldSave.value.groupCards?.length ?? 0) + (worldSave.value.traitCards?.length ?? 0);
      const res = dispatchGameCommand(worldSave.value, command, eraPack.value);
      await persist(res.save);
      const nextCardTotal =
        (res.save.groupCards?.length ?? 0) + (res.save.traitCards?.length ?? 0);
      if (nextCardTotal > prevCardTotal) {
        unreadCodexCards.value += nextCardTotal - prevCardTotal;
      }

      // Silently enrich NPC on first talk if AI is enabled (field-level merge + eventLog persistence)
      if (command.type === 'TALK_NPC' && aiReady.value) {
        const npcId = command.npcId;
        const alreadyEnriched =
          enrichingNpcIds.has(npcId) ||
          res.save.eventLog.some((e) => e.type === 'ai_npc_enriched' && e.actorId === npcId);
        if (!alreadyEnriched) {
          enrichingNpcIds.add(npcId);
          void enrichNpcWithAi(res.save, npcId, eraPack.value, aiConfig.value)
            .then(async (er) => {
              if (!er.usedFallback && er.enrichedFields && worldSave.value?.id === res.save.id) {
                const merged = applyNpcEnrichmentToLatestSave(
                  worldSave.value,
                  npcId,
                  er.enrichedFields,
                );
                if (merged !== worldSave.value) {
                  await persist(merged);
                }
              }
            })
            .finally(() => {
              enrichingNpcIds.delete(npcId);
            });
        }
      }

      const enteredAdult = prevPhase !== 'adult' && res.save.phase === 'adult';
      if (enteredAdult || command.type === 'TRAVEL' || command.type === 'CONFIRM_PASSING_YEARS') {
        polishedOffersMap.value = {};
        void triggerOfferPolishIfReady(res.save);
      }

      if (MAJOR_NARRATION_COMMANDS.has(command.type)) {
        const newEntries = res.save.narrativeLog.slice(prevLogLen);
        const targetId = newEntries[newEntries.length - 1]?.id;
        void runSceneAiNarration(res.save, targetId);
      }
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function submitFreeAction(userText: string): Promise<boolean> {
    if (!worldSave.value || !aiReady.value || freeActionBusy.value) return false;
    cancelActiveSceneStream();
    errorMessage.value = null;
    aiNotice.value = null;
    freeActionBusy.value = true;
    const controller = new AbortController();
    activeFreeActionAbort = controller;

    try {
      const res = await translateFreeAction(
        userText,
        worldSave.value,
        eraPack.value,
        aiConfig.value,
        { signal: controller.signal },
      );
      if (res.fallbackReason) {
        aiNotice.value = res.fallbackReason;
      }
      await dispatch({ type: 'FREE_ACTION_TRANSLATED', translated: res.translated });
      return true;
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      freeActionBusy.value = false;
      activeFreeActionAbort = null;
    }
  }

  function cancelFreeAction() {
    if (activeFreeActionAbort) {
      activeFreeActionAbort.abort();
      activeFreeActionAbort = null;
    }
    freeActionBusy.value = false;
  }

  async function polishBiographyById(bioId: string) {
    if (!worldSave.value || !aiReady.value) return;
    const bio = worldSave.value.biographies.find((b) => b.id === bioId);
    if (!bio) return;
    bioStreamMap.value = { ...bioStreamMap.value, [bioId]: '' };
    const res = await streamPolishBiography(
      bio,
      worldSave.value,
      eraPack.value,
      aiConfig.value,
      (chunk) => {
        bioStreamMap.value = {
          ...bioStreamMap.value,
          [bioId]: (bioStreamMap.value[bioId] ?? '') + chunk,
        };
      },
    );
    if (!res.usedFallback && worldSave.value) {
      const nextBios = worldSave.value.biographies.map((b) =>
        b.id === bioId ? { ...b, aiPolishedSummary: res.text } : b,
      );
      await persist({ ...worldSave.value, biographies: nextBios });
    } else if (res.fallbackReason) {
      aiNotice.value = res.fallbackReason;
    }
  }

  async function polishLegendById(legendId: string) {
    if (!worldSave.value || !aiReady.value) return;
    const leg = worldSave.value.legends.find((l) => l.id === legendId);
    if (!leg) return;
    legendStreamMap.value = { ...legendStreamMap.value, [legendId]: '' };
    const res = await streamPolishLegend(
      leg,
      worldSave.value,
      eraPack.value,
      aiConfig.value,
      (chunk) => {
        legendStreamMap.value = {
          ...legendStreamMap.value,
          [legendId]: (legendStreamMap.value[legendId] ?? '') + chunk,
        };
      },
    );
    if (!res.usedFallback && worldSave.value) {
      const nextLegs = worldSave.value.legends.map((l) =>
        l.id === legendId ? { ...l, aiDriftedText: res.text } : l,
      );
      await persist({ ...worldSave.value, legends: nextLegs });
    } else if (res.fallbackReason) {
      aiNotice.value = res.fallbackReason;
    }
  }

  async function loadSlot(slotId: string) {
    cancelActiveSceneStream();
    errorMessage.value = null;
    aiNotice.value = null;
    busy.value = true;
    try {
      const loaded = await saveRepository.loadSlot(slotId);
      if (!loaded) {
        errorMessage.value = '该存档槽位为空。';
        return;
      }
      currentSlotId.value = slotId;
      worldSave.value = loaded;
      polishedOffersMap.value = {};
      enrichingNpcIds.clear();
      if (loaded.phase === 'adult' && loaded.pendingRoll === null) {
        void triggerOfferPolishIfReady(loaded);
      }
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    } finally {
      busy.value = false;
    }
  }

  async function deleteSlot(slotId: string) {
    cancelActiveSceneStream();
    errorMessage.value = null;
    await saveRepository.deleteSlot(slotId);
    if (currentSlotId.value === slotId) {
      worldSave.value = null;
    }
    await refreshSlots();
  }

  async function startNewWorld(slotId: string, config: WorldCreationConfig) {
    cancelActiveSceneStream();
    errorMessage.value = null;
    aiNotice.value = null;
    busy.value = true;
    worldIntroStreamText.value = '';

    try {
      currentSlotId.value = slotId;
      let save = createWorld(config, eraPack.value);

      if (aiReady.value) {
        worldIntroStreaming.value = true;
        const expanded = await expandWorldSetupWithAi(save, eraPack.value, aiConfig.value, {
          onIntroDelta: (chunk) => {
            worldIntroStreamText.value += chunk;
          },
        });
        save = expanded.save;
        if (expanded.usedFallback && expanded.fallbackReason) {
          aiNotice.value = expanded.fallbackReason;
        }
        worldIntroStreaming.value = false;
      }

      save = spawnNewborn(save, eraPack.value);
      await persist(save);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    } finally {
      worldIntroStreaming.value = false;
      busy.value = false;
    }
  }

  async function infancyChoose(domain: WorldDomain, choiceId?: string) {
    await dispatch({ type: 'INFANCY_CHOOSE_DOMAIN', domain, choiceId });
  }

  async function infancySkip() {
    await dispatch({ type: 'INFANCY_SKIP' });
  }

  async function resolveRoll(decision: 'accept' | 'reroll' | 'shift_tier') {
    const roll = worldSave.value?.pendingRoll;
    if (!roll) return;
    await dispatch({ type: 'RESOLVE_PENDING_ROLL', rollId: roll.rollId, decision });
  }

  function exportCurrentSave(): string | null {
    if (!worldSave.value) return null;
    return saveRepository.exportSaveJson(worldSave.value);
  }

  async function importSaveIntoSlot(slotId: string, jsonText: string) {
    cancelActiveSceneStream();
    errorMessage.value = null;
    try {
      const imported = await saveRepository.importSaveJson(slotId, jsonText);
      currentSlotId.value = slotId;
      worldSave.value = imported;
      await refreshSlots();
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  function exitToTitle() {
    cancelActiveSceneStream();
    enrichingNpcIds.clear();
    worldSave.value = null;
    errorMessage.value = null;
    aiNotice.value = null;
  }

  function clearError() {
    errorMessage.value = null;
  }

  function clearAiNotice() {
    aiNotice.value = null;
  }

  async function saveGroupCard(input: GroupCardUpsertInput) {
    if (!worldSave.value) return;
    errorMessage.value = null;
    try {
      const res = upsertGroupCard(worldSave.value, {
        ...input,
        userEdited: true,
        source: input.id ? input.source : 'player',
      });
      await persist(res.save);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function removeGroupCard(cardId: string) {
    if (!worldSave.value) return;
    await persist(deleteGroupCard(worldSave.value, cardId));
  }

  async function saveTraitCard(input: TraitCardUpsertInput) {
    if (!worldSave.value) return;
    errorMessage.value = null;
    try {
      const res = upsertTraitCard(worldSave.value, {
        ...input,
        userEdited: true,
        source: input.id ? input.source : 'player',
      });
      await persist(res.save);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function removeTraitCard(cardId: string) {
    if (!worldSave.value) return;
    await persist(deleteTraitCard(worldSave.value, cardId));
  }

  async function saveStoryDirectives(patch: Partial<StoryDirectives>) {
    if (!worldSave.value) return;
    await persist(updateStoryDirectives(worldSave.value, patch));
  }

  async function discoverNewGroupHere() {
    if (!worldSave.value || !activeCharacter.value || codexBusy.value) return;
    codexBusy.value = true;
    errorMessage.value = null;
    aiNotice.value = null;
    try {
      const res = await generateEncounterGroupWithAi(
        worldSave.value,
        activeCharacter.value.locationId,
        eraPack.value,
        aiConfig.value,
      );
      if (res.fallbackReason) {
        aiNotice.value = res.fallbackReason;
      }
      await persist(res.save);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    } finally {
      codexBusy.value = false;
    }
  }

  function clearUnreadCodex() {
    unreadCodexCards.value = 0;
  }

  function setEraPack(pack: EraPack) {
    eraPack.value = pack;
  }

  return {
    eraPack,
    currentSlotId,
    worldSave,
    activeCharacter,
    currentScene,
    slots,
    errorMessage,
    busy,
    aiSettings,
    aiConfig,
    aiReady,
    aiStatusLabel,
    aiNotice,
    worldIntroStreaming,
    worldIntroStreamText,
    sceneStreaming,
    freeActionBusy,
    codexBusy,
    unreadCodexCards,
    bioStreamMap,
    legendStreamMap,
    updateAiSettings,
    refreshSlots,
    persist,
    dispatch,
    skipSceneStream,
    submitFreeAction,
    cancelFreeAction,
    polishBiographyById,
    polishLegendById,
    saveGroupCard,
    removeGroupCard,
    saveTraitCard,
    removeTraitCard,
    saveStoryDirectives,
    discoverNewGroupHere,
    clearUnreadCodex,
    loadSlot,
    deleteSlot,
    startNewWorld,
    infancyChoose,
    infancySkip,
    resolveRoll,
    exportCurrentSave,
    importSaveIntoSlot,
    exitToTitle,
    clearError,
    clearAiNotice,
    setEraPack,
  };
}
