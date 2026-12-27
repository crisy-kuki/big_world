import { computed, ref, toRaw } from 'vue';
import {
  applyAiInvolvementMode,
  enableLocalAiFromLauncher,
  getAiInvolvementMode,
  isAiReady,
  loadAiSettings,
  saveAiSettings,
  toActiveAiConfig,
} from '@/ai/aiConfigStore';
import { translateFreeAction } from '@/ai/freeActionTranslator';
import { chatCompletionJson } from '@/ai/openaiClient';
import {
  streamPolishBiography,
  streamPolishLegend,
  streamSceneNarration,
} from '@/ai/streamingNarrator';
import {
  applyEncounterGroupToLatestSave,
  applyNpcEnrichmentToLatestSave,
  enrichNpcWithAi,
  expandWorldSetupWithAi,
  generateEncounterGroupWithAi,
  polishQuestOffersWithAi,
} from '@/ai/worldAndNpcAi';
import { loadAncientEraPack } from '@/data/ancient';
import { findBuiltinEraPackById, loadBuiltinEraPackById } from '@/data/eraRegistry';
import { parseEraPackJson } from '@/data/eraPackSchema';
import {
  deleteGroupCard,
  deleteTraitCard,
  discoverEncounterGroupCard,
  ensureCharacterTraitCards,
  updateStoryDirectives,
  upsertGroupCard,
  upsertTraitCard,
  type GroupCardUpsertInput,
  type TraitCardUpsertInput,
} from '@/engine/codexEngine';
import { dispatchGameCommand } from '@/engine/gameController';
import { skipInfancy, spawnNewborn } from '@/engine/infancy';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { saveRepository, type SaveSlotMeta } from '@/storage/saveRepository';
import { lastPlayedSlotId, setLastPlayedSlotId } from '@/ui/prefs/uiPrefs';
import type { AiInvolvementMode, AiStoredSettings } from '@/types/ai';
import type { EraPack, WorldCreationConfig } from '@/types/era';
import type { GameCommand, QuestOffer, SceneView } from '@/types/scene';
import type { StoryDirectives, WorldDomain, WorldSave } from '@/types/world';

const eraPack = ref<EraPack>(loadAncientEraPack());
const isCustomEraPack = ref<boolean>(false);
const currentSlotId = ref<string>('slot_1');
const worldSave = ref<WorldSave | null>(null);
const slots = ref<SaveSlotMeta[]>([]);
const backups = ref<SaveSlotMeta[]>([]);
// All components share one world, so their writes must also share one queue.
let persistQueue: Promise<void> = Promise.resolve();
let activeRevision: number | null = null;

function slotLabel(meta: SaveSlotMeta) {
  return `「${meta.worldTitle}」第 ${meta.generation} 世 · ${meta.characterName} · ${meta.year} 年`;
}

function confirmSlotChange(slotId: string, action: '新建世界' | '导入存档' | '另存分支' | '删除存档' | '恢复备份') {
  const current = slots.value.find((s) => s.slotId === slotId);
  const backup = backups.value.find((s) => s.slotId === slotId);
  if (!current && (action === '新建世界' || action === '另存分支')) return true;
  const lines = [`确定要在 ${slotId} ${action}吗？`];
  if (action === '恢复备份' && backup) lines.push(`将恢复${slotLabel(backup)}。`);
  if (current) {
    lines.push(`将${action === '删除存档' ? '删除' : '覆盖'}${slotLabel(current)}。`);
    lines.push('当前进度会保留在标题页的「最近备份」中，每个槽位只保留一份。');
    if (backup && action !== '恢复备份') lines.push(`已有备份${slotLabel(backup)}将被替换。`);
  }
  return window.confirm(lines.join('\n'));
}

function slotRevision(slotId: string) {
  return slots.value.find((s) => s.slotId === slotId)?.updatedAt ?? null;
}

async function saveProgress(slotId: string, save: WorldSave) {
  const meta = await saveRepository.saveSlot(slotId, save, activeRevision);
  activeRevision = meta.updatedAt;
  slots.value = [meta, ...slots.value.filter((slot) => slot.slotId !== slotId)];
}
const errorMessage = ref<string | null>(null);
const busy = ref<boolean>(false);
const dispatching = ref<boolean>(false);
const undoStack = ref<WorldSave[]>([]);
const MAX_UNDO_STEPS = 3;

// AI reactive state (strictly outside WorldSave)
const aiSettings = ref<AiStoredSettings>(loadAiSettings());
let aiSettingsVersion = 0;
const aiNotice = ref<string | null>(null);
// One line on the start page about what the launcher did to the AI settings (null = nothing to say).
const launcherNotice = ref<string | null>(null);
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
const polishedOffersMap = ref<Record<string, Pick<QuestOffer, 'title' | 'summary' | 'hookText'>>>({});
const bioStreamMap = ref<Record<string, string>>({});
const legendStreamMap = ref<Record<string, string>>({});
const polishingBioIds = ref<Record<string, boolean>>({});
const polishingLegendIds = ref<Record<string, boolean>>({});

let sceneStreamSeq = 0;
let freeActionSeq = 0;
let offerPolishSeq = 0;
let codexDiscoverSeq = 0;
let worldLifecycleSeq = 0;
let activeSceneAbort: AbortController | null = null;
let activeFreeActionAbort: AbortController | null = null;
let activeOfferPolishAbort: AbortController | null = null;
let activeCodexAbort: AbortController | null = null;
let activeWorldSetupAbort: AbortController | null = null;
const activeBioAborts = new Map<string, AbortController>();
const activeLegendAborts = new Map<string, AbortController>();
const activeNpcEnrichAborts = new Map<string, AbortController>();

function offerPolishKey(offer: Pick<QuestOffer, 'archetypeId' | 'giverNpcId' | 'targetLocationId'>): string {
  return `${offer.archetypeId}:${offer.giverNpcId}:${offer.targetLocationId}`;
}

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

function cancelActiveFreeAction() {
  freeActionSeq++;
  if (activeFreeActionAbort) {
    activeFreeActionAbort.abort();
    activeFreeActionAbort = null;
  }
  freeActionBusy.value = false;
}

function cancelActiveOfferPolish() {
  offerPolishSeq++;
  if (activeOfferPolishAbort) {
    activeOfferPolishAbort.abort();
    activeOfferPolishAbort = null;
  }
}

function cancelActiveCodexDiscover() {
  codexDiscoverSeq++;
  if (activeCodexAbort) {
    activeCodexAbort.abort();
    activeCodexAbort = null;
  }
  codexBusy.value = false;
}

function cancelActiveBioAndLegendStreams() {
  for (const ctrl of activeBioAborts.values()) ctrl.abort();
  activeBioAborts.clear();
  for (const ctrl of activeLegendAborts.values()) ctrl.abort();
  activeLegendAborts.clear();
  bioStreamMap.value = {};
  legendStreamMap.value = {};
  polishingBioIds.value = {};
  polishingLegendIds.value = {};
}

function cancelActiveWorldSetup() {
  if (activeWorldSetupAbort) {
    activeWorldSetupAbort.abort();
    activeWorldSetupAbort = null;
  }
}

function cancelActiveNpcEnrichments() {
  for (const ctrl of activeNpcEnrichAborts.values()) ctrl.abort();
  activeNpcEnrichAborts.clear();
}

function resetTransientWorldState() {
  cancelActiveWorldSetup();
  cancelActiveSceneStream();
  cancelActiveFreeAction();
  cancelActiveOfferPolish();
  cancelActiveCodexDiscover();
  cancelActiveBioAndLegendStreams();
  cancelActiveNpcEnrichments();
  polishedOffersMap.value = {};
  unreadCodexCards.value = 0;
  worldIntroStreamText.value = '';
  worldIntroStreaming.value = false;
  errorMessage.value = null;
  aiNotice.value = null;
}

export function useGameStore() {
  const aiConfig = computed(() => toActiveAiConfig(aiSettings.value));
  const aiReady = computed(() => isAiReady(aiConfig.value));
  const aiInvolvementMode = computed<AiInvolvementMode>(() =>
    getAiInvolvementMode(aiSettings.value),
  );

  function setAiInvolvementMode(mode: AiInvolvementMode) {
    const next = applyAiInvolvementMode(aiSettings.value, mode);
    updateAiSettings(next);
  }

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
  const undoCount = computed(() => undoStack.value.length);

  const currentScene = computed<SceneView | null>(() => {
    if (!worldSave.value || !activeCharacter.value) return null;
    const base = buildCurrentScene(worldSave.value, eraPack.value);
    const mergedActions = base.actions.map((act) => {
      let label = streamedActionLabels.value[act.id] ?? act.label;
      let payload = act.payload;
      if (act.kind === 'accept_quest' && act.payload.offer) {
        const origOffer = act.payload.offer as QuestOffer;
        const polished = polishedOffersMap.value[offerPolishKey(origOffer)];
        if (polished) {
          const mergedOffer: QuestOffer = {
            ...origOffer,
            title: polished.title,
            summary: polished.summary,
            hookText: polished.hookText,
          };
          label = `接下委托：${mergedOffer.title}（${mergedOffer.rewardMoney}钱）`;
          payload = { ...act.payload, offer: mergedOffer };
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
    aiSettingsVersion++;
    aiSettings.value = next;
    saveAiSettings(next);
    aiNotice.value = null;
    // The player has now chosen for themselves; whatever the launcher did is old news.
    launcherNotice.value = null;
    if (!next.enabled) {
      cancelActiveWorldSetup();
      cancelActiveSceneStream();
      cancelActiveFreeAction();
      cancelActiveOfferPolish();
      cancelActiveCodexDiscover();
      cancelActiveBioAndLegendStreams();
      cancelActiveNpcEnrichments();
    } else if (!next.autoSceneNarration) {
      cancelActiveSceneStream();
      cancelActiveOfferPolish();
      cancelActiveNpcEnrichments();
    }
  }

  /**
   * `启动大世书.bat` opens the game with `?ai=local`: connect the local model that is installed and
   * get it into video memory while the player is still filling in the world form.
   */
  async function applyLauncherLocalAi() {
    const current = new URL(window.location.href);
    if (current.searchParams.get('ai') !== 'local') return;
    // Drop the marker so a reload does not undo an "AI off" the player picks during this session.
    current.searchParams.delete('ai');
    window.history.replaceState(null, '', `${current.pathname}${current.search}${current.hash}`);

    const versionAtStart = aiSettingsVersion;
    const result = await enableLocalAiFromLauncher(aiSettings.value);
    if (versionAtStart !== aiSettingsVersion) return;
    if (result.kind === 'skipped') return;
    if (result.kind === 'unavailable') {
      launcherNotice.value =
        '启动器没能连上本地模型，先按离线模板运行。启动 Ollama 后，可在「AI 接口与流式设置」里开启。';
      return;
    }
    aiSettings.value = result.settings;
    saveAiSettings(result.settings);
    launcherNotice.value = result.changed
      ? `已自动启用本地模型：${result.model}。第一次生成前要先把模型加载进显存，可能要等几十秒。`
      : `本地模型已就绪：${result.model}。`;
    // Loading the model takes tens of seconds; start now rather than at the player's first action.
    void chatCompletionJson(toActiveAiConfig(result.settings), [{ role: 'user', content: '你好' }], {
      jsonMode: false,
      maxTokens: 1,
    }).catch(() => {});
  }

  async function refreshSlots(onBlocked?: () => void) {
    const [current, previous] = await Promise.all([saveRepository.listSlots(onBlocked), saveRepository.listBackups()]);
    slots.value = current;
    backups.value = previous;
  }

  async function persist(save: WorldSave) {
    const prev = worldSave.value;
    const myLifecycle = worldLifecycleSeq;
    const targetSlotId = currentSlotId.value;
    worldSave.value = save;
    const task = persistQueue.then(() => saveProgress(targetSlotId, save));
    persistQueue = task.catch(() => {});
    try {
      await task;
    } catch (err) {
      if (toRaw(worldSave.value) === toRaw(save) && myLifecycle === worldLifecycleSeq) {
        worldSave.value = prev;
      }
      throw err;
    }
  }

  function skipSceneStream() {
    cancelActiveSceneStream();
  }

  async function runSceneAiNarration(
    saveSnapshot: WorldSave,
    targetNarrativeEntryId?: string,
    forceManual = false,
  ) {
    if (
      !aiReady.value ||
      (!forceManual && !aiConfig.value.autoSceneNarration) ||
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
      { signal: controller.signal, force: forceManual },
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
    if (
      worldSave.value &&
      worldSave.value.id === saveSnapshot.id &&
      targetNarrativeEntryId &&
      result.narration
    ) {
      const idx = worldSave.value.narrativeLog.findIndex((e) => e.id === targetNarrativeEntryId);
      if (idx !== -1) {
        const updatedLog = [...worldSave.value.narrativeLog];
        updatedLog[idx] = { ...updatedLog[idx], text: result.narration };
        try {
          await persist({ ...worldSave.value, narrativeLog: updatedLog });
        } catch {
          // Non-fatal: streamed text is already displayed in scene
        }
      }
    }
  }

  async function triggerOfferPolishIfReady(saveSnapshot: WorldSave) {
    if (!aiReady.value || !aiConfig.value.autoSceneNarration || saveSnapshot.phase !== 'adult' || saveSnapshot.pendingRoll) return;
    const base = buildCurrentScene(saveSnapshot, eraPack.value);
    if (base.availableQuestOffers.length === 0) return;

    cancelActiveOfferPolish();
    const mySeq = ++offerPolishSeq;
    const controller = new AbortController();
    activeOfferPolishAbort = controller;
    const snapshotLocId = saveSnapshot.characters[saveSnapshot.activeCharacterId]?.locationId;

    const res = await polishQuestOffersWithAi(
      saveSnapshot,
      base.availableQuestOffers,
      eraPack.value,
      aiConfig.value,
      { signal: controller.signal },
    );

    if (mySeq !== offerPolishSeq || controller.signal.aborted) return;
    activeOfferPolishAbort = null;

    const latest = worldSave.value;
    const latestLocId = latest ? latest.characters[latest.activeCharacterId]?.locationId : undefined;
    if (
      !latest ||
      latest.id !== saveSnapshot.id ||
      latest.activeCharacterId !== saveSnapshot.activeCharacterId ||
      latestLocId !== snapshotLocId ||
      latest.phase !== 'adult'
    ) {
      return;
    }

    if (!res.usedFallback) {
      const map: Record<string, Pick<QuestOffer, 'title' | 'summary' | 'hookText'>> = {};
      for (const o of res.offers) {
        map[offerPolishKey(o)] = { title: o.title, summary: o.summary, hookText: o.hookText };
      }
      polishedOffersMap.value = map;
    }
  }

  async function dispatch(command: GameCommand) {
    if (!worldSave.value || busy.value || dispatching.value) return;
    const myLifecycle = worldLifecycleSeq;
    dispatching.value = true;
    cancelActiveSceneStream();
    errorMessage.value = null;
    aiNotice.value = null;
    try {
      const prevPhase = worldSave.value.phase;
      const prevActorId = worldSave.value.activeCharacterId;
      const prevLocId = worldSave.value.characters[prevActorId]?.locationId;
      const prevHadActiveQuest = worldSave.value.activeQuests.some((q) => q.status === 'active');
      const prevLogLen = worldSave.value.narrativeLog.length;
      const prevCardTotal =
        (worldSave.value.groupCards?.length ?? 0) + (worldSave.value.traitCards?.length ?? 0);
      const snapshotBefore = !worldSave.value.ironman
        ? (JSON.parse(JSON.stringify(worldSave.value)) as WorldSave)
        : null;
      const res = dispatchGameCommand(worldSave.value, command, eraPack.value);
      const nextLocId = res.save.characters[res.save.activeCharacterId]?.locationId;
      if (
        res.save.phase !== prevPhase ||
        res.save.activeCharacterId !== prevActorId ||
        nextLocId !== prevLocId
      ) {
        cancelActiveCodexDiscover();
      }
      await persist(res.save);
      if (myLifecycle === worldLifecycleSeq && worldSave.value?.id === res.save.id) {
        if (command.type === 'CHOOSE_TAKEOVER' || command.type === 'CHOOSE_REINCARNATE') {
          undoStack.value = [];
        } else if (snapshotBefore) {
          undoStack.value = [...undoStack.value, snapshotBefore].slice(-MAX_UNDO_STEPS);
        }
      }
      if (myLifecycle !== worldLifecycleSeq || worldSave.value?.id !== res.save.id) return;

      const nextCardTotal =
        (res.save.groupCards?.length ?? 0) + (res.save.traitCards?.length ?? 0);
      if (nextCardTotal > prevCardTotal) {
        unreadCodexCards.value += nextCardTotal - prevCardTotal;
      }

      // Silently enrich NPC on first talk if full AI narration mode is enabled
      if (command.type === 'TALK_NPC' && aiReady.value && aiConfig.value.autoSceneNarration) {
        const npcId = command.npcId;
        const alreadyEnriched =
          activeNpcEnrichAborts.has(npcId) ||
          res.save.eventLog.some((e) => e.type === 'ai_npc_enriched' && e.actorId === npcId);
        if (!alreadyEnriched) {
          const enrichCtrl = new AbortController();
          activeNpcEnrichAborts.set(npcId, enrichCtrl);
          void enrichNpcWithAi(res.save, npcId, eraPack.value, aiConfig.value, {
            signal: enrichCtrl.signal,
          })
            .then(async (er) => {
              if (
                enrichCtrl.signal.aborted ||
                myLifecycle !== worldLifecycleSeq ||
                worldSave.value?.id !== res.save.id
              ) {
                return;
              }
              if (!er.usedFallback && er.enrichedFields) {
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
            .catch(() => {
              // Silent background enrichment must not surface unhandled rejections
            })
            .finally(() => {
              if (activeNpcEnrichAborts.get(npcId) === enrichCtrl) {
                activeNpcEnrichAborts.delete(npcId);
              }
            });
        }
      }

      const nextHasActiveQuest = res.save.activeQuests.some((q) => q.status === 'active');
      const questJustFinished = prevHadActiveQuest && !nextHasActiveQuest && res.save.phase === 'adult';
      const enteredAdult = prevPhase !== 'adult' && res.save.phase === 'adult';
      if (command.type === 'ACCEPT_QUEST') {
        cancelActiveOfferPolish();
        polishedOffersMap.value = {};
      } else if (
        enteredAdult ||
        questJustFinished ||
        command.type === 'TRAVEL' ||
        command.type === 'CONFIRM_PASSING_YEARS' ||
        (command.type === 'TALK_NPC' && command.intent === 'quest')
      ) {
        cancelActiveOfferPolish();
        polishedOffersMap.value = {};
        void triggerOfferPolishIfReady(res.save);
      }

      if (MAJOR_NARRATION_COMMANDS.has(command.type)) {
        const newEntries = res.save.narrativeLog.slice(prevLogLen);
        const targetId = [...newEntries].reverse().find((e) => e.kind === 'narration')?.id;
        void runSceneAiNarration(res.save, targetId);
      }
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      dispatching.value = false;
    }
  }

  async function submitFreeAction(userText: string): Promise<boolean> {
    if (!worldSave.value || !aiReady.value || freeActionBusy.value || busy.value || dispatching.value) {
      return false;
    }
    cancelActiveSceneStream();
    errorMessage.value = null;
    aiNotice.value = null;
    const mySeq = ++freeActionSeq;
    const snapshotSave = worldSave.value;
    const saveId = snapshotSave.id;
    freeActionBusy.value = true;
    const controller = new AbortController();
    activeFreeActionAbort = controller;

    try {
      const res = await translateFreeAction(
        userText,
        snapshotSave,
        eraPack.value,
        aiConfig.value,
        { signal: controller.signal },
      );
      if (
        controller.signal.aborted ||
        res.cancelled ||
        mySeq !== freeActionSeq ||
        worldSave.value?.id !== saveId ||
        worldSave.value.phase !== 'adult' ||
        worldSave.value.pendingRoll !== null
      ) {
        return false;
      }
      await dispatch({ type: 'FREE_ACTION_TRANSLATED', translated: res.translated });
      if (res.fallbackReason && mySeq === freeActionSeq && worldSave.value?.id === saveId) {
        aiNotice.value = res.fallbackReason;
      }
      return !res.usedFallback;
    } catch (err) {
      if (controller.signal.aborted || mySeq !== freeActionSeq) {
        return false;
      }
      errorMessage.value = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      if (mySeq === freeActionSeq) {
        freeActionBusy.value = false;
        activeFreeActionAbort = null;
      }
    }
  }

  function cancelFreeAction() {
    cancelActiveFreeAction();
  }

  async function polishBiographyById(bioId: string) {
    if (!worldSave.value || !aiReady.value || polishingBioIds.value[bioId]) return;
    const snapshot = worldSave.value;
    const saveId = snapshot.id;
    const bio = snapshot.biographies.find((b) => b.id === bioId);
    if (!bio) return;

    const controller = new AbortController();
    activeBioAborts.set(bioId, controller);
    polishingBioIds.value = { ...polishingBioIds.value, [bioId]: true };
    bioStreamMap.value = { ...bioStreamMap.value, [bioId]: '' };

    try {
      const res = await streamPolishBiography(
        bio,
        snapshot,
        eraPack.value,
        aiConfig.value,
        (chunk) => {
          if (controller.signal.aborted || worldSave.value?.id !== saveId) return;
          bioStreamMap.value = {
            ...bioStreamMap.value,
            [bioId]: (bioStreamMap.value[bioId] ?? '') + chunk,
          };
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || worldSave.value?.id !== saveId) return;
      if (!res.usedFallback && worldSave.value) {
        const nextBios = worldSave.value.biographies.map((b) =>
          b.id === bioId ? { ...b, aiPolishedSummary: res.text } : b,
        );
        await persist({ ...worldSave.value, biographies: nextBios });
      } else if (res.fallbackReason) {
        aiNotice.value = res.fallbackReason;
      }
    } catch (err) {
      if (!controller.signal.aborted && worldSave.value?.id === saveId) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (activeBioAborts.get(bioId) === controller) {
        activeBioAborts.delete(bioId);
        const nextPolishing = { ...polishingBioIds.value };
        delete nextPolishing[bioId];
        polishingBioIds.value = nextPolishing;
        const nextStream = { ...bioStreamMap.value };
        delete nextStream[bioId];
        bioStreamMap.value = nextStream;
      }
    }
  }

  async function polishLegendById(legendId: string) {
    if (!worldSave.value || !aiReady.value || polishingLegendIds.value[legendId]) return;
    const snapshot = worldSave.value;
    const saveId = snapshot.id;
    const leg = snapshot.legends.find((l) => l.id === legendId);
    if (!leg) return;

    const controller = new AbortController();
    activeLegendAborts.set(legendId, controller);
    polishingLegendIds.value = { ...polishingLegendIds.value, [legendId]: true };
    legendStreamMap.value = { ...legendStreamMap.value, [legendId]: '' };

    try {
      const res = await streamPolishLegend(
        leg,
        snapshot,
        eraPack.value,
        aiConfig.value,
        (chunk) => {
          if (controller.signal.aborted || worldSave.value?.id !== saveId) return;
          legendStreamMap.value = {
            ...legendStreamMap.value,
            [legendId]: (legendStreamMap.value[legendId] ?? '') + chunk,
          };
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || worldSave.value?.id !== saveId) return;
      if (!res.usedFallback && worldSave.value) {
        const nextLegs = worldSave.value.legends.map((l) =>
          l.id === legendId ? { ...l, aiDriftedText: res.text } : l,
        );
        await persist({ ...worldSave.value, legends: nextLegs });
      } else if (res.fallbackReason) {
        aiNotice.value = res.fallbackReason;
      }
    } catch (err) {
      if (!controller.signal.aborted && worldSave.value?.id === saveId) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (activeLegendAborts.get(legendId) === controller) {
        activeLegendAborts.delete(legendId);
        const nextPolishing = { ...polishingLegendIds.value };
        delete nextPolishing[legendId];
        polishingLegendIds.value = nextPolishing;
        const nextStream = { ...legendStreamMap.value };
        delete nextStream[legendId];
        legendStreamMap.value = nextStream;
      }
    }
  }

  async function loadSlot(slotId: string) {
    if (busy.value) return;
    const myLifecycle = ++worldLifecycleSeq;
    resetTransientWorldState();
    undoStack.value = [];
    busy.value = true;
    try {
      await persistQueue;
      const revision = slotRevision(slotId);
      const loaded = await saveRepository.loadSlot(slotId, revision);
      if (myLifecycle !== worldLifecycleSeq) return;
      if (!loaded) {
        errorMessage.value = '该存档槽位为空。';
        return;
      }
      const matchedBuiltin = findBuiltinEraPackById(loaded.eraId);
      if (matchedBuiltin) {
        eraPack.value = matchedBuiltin;
        isCustomEraPack.value = false;
      }
      currentSlotId.value = slotId;
      activeRevision = revision;
      setLastPlayedSlotId(slotId);
      worldSave.value = loaded;
      if (loaded.phase === 'adult' && loaded.pendingRoll === null) {
        void triggerOfferPolishIfReady(loaded);
      }
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (myLifecycle === worldLifecycleSeq) {
        busy.value = false;
      }
    }
  }

  async function changeTitleSlot(slotId: string, action: '删除存档' | '恢复备份') {
    if (busy.value || worldSave.value || !confirmSlotChange(slotId, action)) return;
    const revision = slotRevision(slotId);
    const backupRevision = backups.value.find((b) => b.slotId === slotId)?.updatedAt;
    const myLifecycle = ++worldLifecycleSeq;
    resetTransientWorldState();
    busy.value = true;
    try {
      await persistQueue;
      if (action === '恢复备份') {
        await saveRepository.restoreBackup(slotId, revision, backupRevision);
      } else {
        await saveRepository.deleteSlot(slotId, revision);
      }
      if (myLifecycle !== worldLifecycleSeq) return;
      if (action === '删除存档' && lastPlayedSlotId.value === slotId) {
        setLastPlayedSlotId(null);
      }
      await refreshSlots();
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (myLifecycle === worldLifecycleSeq) {
        busy.value = false;
      }
    }
  }

  async function startNewWorld(slotId: string, config: WorldCreationConfig) {
    if (busy.value || !confirmSlotChange(slotId, '新建世界')) return;
    const revision = slotRevision(slotId);
    const myLifecycle = ++worldLifecycleSeq;
    resetTransientWorldState();
    undoStack.value = [];
    busy.value = true;
    const setupCtrl = new AbortController();
    activeWorldSetupAbort = setupCtrl;

    try {
      let save = createWorld(config, eraPack.value);

      if (aiReady.value) {
        worldIntroStreaming.value = true;
        const expanded = await expandWorldSetupWithAi(save, eraPack.value, aiConfig.value, {
          signal: setupCtrl.signal,
          onIntroDelta: (chunk) => {
            if (myLifecycle !== worldLifecycleSeq || setupCtrl.signal.aborted) return;
            worldIntroStreamText.value += chunk;
          },
        });
        if (myLifecycle !== worldLifecycleSeq) return;
        save = expanded.save;
        if (expanded.usedFallback && expanded.fallbackReason && !setupCtrl.signal.aborted) {
          aiNotice.value = expanded.fallbackReason;
        }
        worldIntroStreaming.value = false;
      }

      if (myLifecycle !== worldLifecycleSeq) return;
      save = spawnNewborn(save, eraPack.value, { startLocationId: config.startLocationId });
      if (config.startAsAdult) {
        save = skipInfancy(save, eraPack.value, { allowGen1: true });
        if (save.phase === 'adult') {
          save = ensureCharacterTraitCards(save, save.activeCharacterId, 'world_setup');
        }
      }
      await persistQueue;
      if (myLifecycle !== worldLifecycleSeq) return;
      const meta = await saveRepository.replaceSlot(slotId, save, revision);
      await refreshSlots();
      if (myLifecycle !== worldLifecycleSeq) return;
      currentSlotId.value = slotId;
      activeRevision = meta.updatedAt;
      setLastPlayedSlotId(slotId);
      worldSave.value = save;
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (activeWorldSetupAbort === setupCtrl) {
        activeWorldSetupAbort = null;
      }
      if (myLifecycle === worldLifecycleSeq) {
        worldIntroStreaming.value = false;
        worldIntroStreamText.value = '';
        busy.value = false;
      }
    }
  }

  async function infancyChoose(domain: WorldDomain, choiceId?: string) {
    await dispatch({ type: 'INFANCY_CHOOSE_DOMAIN', domain, choiceId });
  }

  async function infancyQuickEcho() {
    await dispatch({ type: 'INFANCY_QUICK_ECHO' });
  }

  async function infancySkip() {
    await dispatch({ type: 'INFANCY_SKIP' });
  }

  async function resolveRoll(
    decision: 'accept' | 'reroll' | 'shift_tier' | 'push',
    expectedRollId?: string,
  ) {
    const roll = worldSave.value?.pendingRoll;
    if (!roll) return;
    if (expectedRollId && roll.rollId !== expectedRollId) return;
    await dispatch({ type: 'RESOLVE_PENDING_ROLL', rollId: roll.rollId, decision });
  }

  async function undoLastStep(): Promise<boolean> {
    if (
      !worldSave.value ||
      worldSave.value.ironman ||
      undoStack.value.length === 0 ||
      busy.value ||
      dispatching.value
    ) {
      return false;
    }
    const myLifecycle = worldLifecycleSeq;
    dispatching.value = true;
    cancelActiveSceneStream();
    cancelActiveFreeAction();
    cancelActiveOfferPolish();
    cancelActiveCodexDiscover();
    errorMessage.value = null;
    try {
      const nextStack = [...undoStack.value];
      const prevSnapshot = nextStack.pop()!;
      await persist(prevSnapshot);
      if (myLifecycle === worldLifecycleSeq) {
        undoStack.value = nextStack;
        aiNotice.value = '已悔棋回退至上一步。';
      }
      return true;
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
      return false;
    } finally {
      dispatching.value = false;
    }
  }

  function exportCurrentSave(): string | null {
    if (!worldSave.value) return null;
    return saveRepository.exportSaveJson(worldSave.value);
  }

  async function importSaveIntoSlot(slotId: string, jsonText: string): Promise<boolean> {
    if (busy.value || dispatching.value || !confirmSlotChange(slotId, '导入存档')) return false;
    const revision = slotRevision(slotId);
    const myLifecycle = ++worldLifecycleSeq;
    busy.value = true;
    errorMessage.value = null;
    try {
      await persistQueue;
      if (myLifecycle !== worldLifecycleSeq) return false;
      const { save: imported, meta } = await saveRepository.importWithMeta(slotId, jsonText, revision);
      if (myLifecycle !== worldLifecycleSeq) return false;
      resetTransientWorldState();
      undoStack.value = [];
      const matchedBuiltin = findBuiltinEraPackById(imported.eraId);
      if (matchedBuiltin) {
        eraPack.value = matchedBuiltin;
        isCustomEraPack.value = false;
      }
      currentSlotId.value = slotId;
      setLastPlayedSlotId(slotId);
      activeRevision = meta.updatedAt;
      worldSave.value = imported;
      await refreshSlots();
      if (imported.phase === 'adult' && imported.pendingRoll === null) {
        void triggerOfferPolishIfReady(imported);
      }
      return true;
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
      return false;
    } finally {
      if (myLifecycle === worldLifecycleSeq) {
        busy.value = false;
      }
    }
  }

  function exitToTitle() {
    worldLifecycleSeq++;
    resetTransientWorldState();
    undoStack.value = [];
    busy.value = false;
    worldSave.value = null;
  }

  function clearError() {
    errorMessage.value = null;
  }

  function clearAiNotice() {
    aiNotice.value = null;
  }

  /**
   * Serializes metadata/codex save transforms on the persist queue so concurrent edits never lose updates,
   * and propagates metadata edits onto undoStack snapshots so undo does not wipe stars/notes/codex edits.
   */
  async function commitSave(
    transform: (save: WorldSave) => WorldSave,
    syncToUndo?: (snapshot: WorldSave, updated: WorldSave) => WorldSave,
  ): Promise<boolean> {
    if (!worldSave.value) return false;
    const myLifecycle = worldLifecycleSeq;
    const expectedWorldId = worldSave.value.id;
    errorMessage.value = null;
    let succeeded = false;
    const task = persistQueue.then(async () => {
      if (myLifecycle !== worldLifecycleSeq || !worldSave.value || worldSave.value.id !== expectedWorldId) {
        return;
      }
      const before = worldSave.value;
      const next = transform(before);
      worldSave.value = next;
      try {
        await saveProgress(currentSlotId.value, next);
        if (syncToUndo && undoStack.value.length > 0 && myLifecycle === worldLifecycleSeq) {
          undoStack.value = undoStack.value.map((snap) =>
            snap.id === next.id ? syncToUndo(snap, next) : snap,
          );
        }
        succeeded = true;
      } catch (err) {
        if (toRaw(worldSave.value) === toRaw(next) && myLifecycle === worldLifecycleSeq) {
          worldSave.value = before;
        }
        throw err;
      }
    });
    persistQueue = task.catch(() => {});
    try {
      await task;
      return succeeded;
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
      return false;
    }
  }

  function syncCodexToUndoSnapshot(snapshot: WorldSave, updated: WorldSave): WorldSave {
    return {
      ...snapshot,
      groupCards: updated.groupCards,
      traitCards: updated.traitCards,
      storyDirectives: updated.storyDirectives,
    };
  }

  async function saveGroupCard(input: GroupCardUpsertInput): Promise<boolean> {
    if (!worldSave.value) return false;
    return commitSave(
      (save) =>
        upsertGroupCard(save, {
          ...input,
          userEdited: true,
          source: input.id ? input.source : 'player',
        }).save,
      syncCodexToUndoSnapshot,
    );
  }

  async function removeGroupCard(cardId: string): Promise<boolean> {
    return commitSave((save) => deleteGroupCard(save, cardId), syncCodexToUndoSnapshot);
  }

  async function saveTraitCard(input: TraitCardUpsertInput): Promise<boolean> {
    if (!worldSave.value) return false;
    return commitSave(
      (save) =>
        upsertTraitCard(save, {
          ...input,
          userEdited: true,
          source: input.id ? input.source : 'player',
        }).save,
      syncCodexToUndoSnapshot,
    );
  }

  async function removeTraitCard(cardId: string): Promise<boolean> {
    return commitSave((save) => deleteTraitCard(save, cardId), syncCodexToUndoSnapshot);
  }

  async function saveStoryDirectives(patch: Partial<StoryDirectives>): Promise<boolean> {
    return commitSave((save) => updateStoryDirectives(save, patch), syncCodexToUndoSnapshot);
  }

  async function toggleNarrativeStar(entryId: string): Promise<boolean> {
    return commitSave(
      (save) => {
        let changed = false;
        const nextLog = save.narrativeLog.map((e) => {
          if (e.id !== entryId) return e;
          changed = true;
          return { ...e, starred: !e.starred };
        });
        return changed ? { ...save, narrativeLog: nextLog } : save;
      },
      (snapshot, updated) => {
        const starMap = new Map(updated.narrativeLog.map((e) => [e.id, Boolean(e.starred)]));
        return {
          ...snapshot,
          narrativeLog: snapshot.narrativeLog.map((e) =>
            starMap.has(e.id) ? { ...e, starred: starMap.get(e.id) } : e,
          ),
        };
      },
    );
  }

  async function savePlayerNotes(notes: string): Promise<boolean> {
    const cleaned = notes.slice(0, 600);
    return commitSave(
      (save) => ({ ...save, playerNotes: cleaned }),
      (snapshot, updated) => ({ ...snapshot, playerNotes: updated.playerNotes }),
    );
  }

  async function repolishCurrentScene(): Promise<void> {
    if (!worldSave.value || !aiReady.value || sceneStreaming.value) return;
    const lastEntry = worldSave.value.narrativeLog[worldSave.value.narrativeLog.length - 1];
    const targetNarId = lastEntry?.kind === 'narration' ? lastEntry.id : undefined;
    await runSceneAiNarration(worldSave.value, targetNarId, true);
  }

  async function forkSaveToSlot(targetSlotId: string): Promise<boolean> {
    if (!worldSave.value || busy.value || dispatching.value) return false;
    if (targetSlotId === currentSlotId.value) {
      errorMessage.value = '不能另存分支到当前正在游玩的槽位。';
      return false;
    }
    if (!confirmSlotChange(targetSlotId, '另存分支')) return false;
    const revision = slotRevision(targetSlotId);
    const myLifecycle = worldLifecycleSeq;
    const expectedWorldId = worldSave.value.id;
    let ok = false;
    const task = persistQueue.then(async () => {
      const latest = worldSave.value;
      if (!latest || myLifecycle !== worldLifecycleSeq || latest.id !== expectedWorldId) return;
      const forked: WorldSave = {
        ...JSON.parse(JSON.stringify(latest)) as WorldSave,
        id: `${latest.id}_fork_${Date.now().toString(36)}`,
      };
      await saveRepository.replaceSlot(targetSlotId, forked, revision);
      await refreshSlots();
      ok = true;
    });
    persistQueue = task.catch(() => {});
    try {
      await task;
      return ok;
    } catch (err) {
      if (myLifecycle === worldLifecycleSeq) {
        errorMessage.value = err instanceof Error ? err.message : String(err);
      }
      return false;
    }
  }

  async function discoverNewGroupHere() {
    if (!worldSave.value || !activeCharacter.value || codexBusy.value) return;
    const mySeq = ++codexDiscoverSeq;
    const snapshot = worldSave.value;
    const saveId = snapshot.id;
    const actorId = snapshot.activeCharacterId;
    const locId = activeCharacter.value.locationId;
    const controller = new AbortController();
    activeCodexAbort = controller;
    codexBusy.value = true;
    errorMessage.value = null;
    aiNotice.value = null;
    try {
      const res = await generateEncounterGroupWithAi(
        snapshot,
        locId,
        eraPack.value,
        aiConfig.value,
        { signal: controller.signal },
      );
      if (
        controller.signal.aborted ||
        mySeq !== codexDiscoverSeq ||
        worldSave.value?.id !== saveId ||
        worldSave.value.activeCharacterId !== actorId ||
        worldSave.value.phase !== 'adult' ||
        worldSave.value.characters[actorId]?.locationId !== locId
      ) {
        return;
      }
      if (res.fallbackReason) {
        aiNotice.value = res.fallbackReason;
      }
      const latest = worldSave.value;
      if (res.payload) {
        const merged = applyEncounterGroupToLatestSave(latest, res.payload);
        if (merged !== latest) {
          await persist(merged);
        }
      } else if (res.usedOfflineTemplate) {
        const merged = discoverEncounterGroupCard(latest, locId).save;
        if (merged !== latest) {
          await persist(merged);
        }
      }
    } catch (err) {
      if (controller.signal.aborted || mySeq !== codexDiscoverSeq) return;
      errorMessage.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (mySeq === codexDiscoverSeq) {
        codexBusy.value = false;
        activeCodexAbort = null;
      }
    }
  }

  function clearUnreadCodex() {
    unreadCodexCards.value = 0;
  }

  function setEraPack(pack: EraPack, custom = false) {
    eraPack.value = pack;
    isCustomEraPack.value = custom;
  }

  function selectBuiltinEraPack(eraId: string): EraPack {
    const loaded = loadBuiltinEraPackById(eraId);
    eraPack.value = loaded;
    isCustomEraPack.value = false;
    return loaded;
  }

  function importCustomEraPackJson(jsonText: string): { ok: boolean; pack?: EraPack; error?: string } {
    try {
      const parsed = parseEraPackJson(jsonText);
      eraPack.value = parsed;
      isCustomEraPack.value = true;
      return { ok: true, pack: parsed };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  function resetDefaultEraPack() {
    eraPack.value = loadAncientEraPack();
    isCustomEraPack.value = false;
  }

  return {
    eraPack,
    isCustomEraPack,
    currentSlotId,
    worldSave,
    activeCharacter,
    currentScene,
    slots,
    backups,
    slotLabel,
    errorMessage,
    busy,
    dispatching,
    undoCount,
    undoLastStep,
    aiSettings,
    aiConfig,
    aiReady,
    aiInvolvementMode,
    setAiInvolvementMode,
    aiStatusLabel,
    aiNotice,
    launcherNotice,
    applyLauncherLocalAi,
    worldIntroStreaming,
    worldIntroStreamText,
    sceneStreaming,
    streamedNarration,
    freeActionBusy,
    codexBusy,
    unreadCodexCards,
    bioStreamMap,
    legendStreamMap,
    polishingBioIds,
    polishingLegendIds,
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
    toggleNarrativeStar,
    savePlayerNotes,
    repolishCurrentScene,
    forkSaveToSlot,
    discoverNewGroupHere,
    clearUnreadCodex,
    loadSlot,
    deleteSlot: (slotId: string) => changeTitleSlot(slotId, '删除存档'),
    restoreBackup: (slotId: string) => changeTitleSlot(slotId, '恢复备份'),
    startNewWorld,
    infancyChoose,
    infancyQuickEcho,
    infancySkip,
    resolveRoll,
    exportCurrentSave,
    importSaveIntoSlot,
    exitToTitle,
    clearError,
    clearAiNotice,
    setEraPack,
    selectBuiltinEraPack,
    importCustomEraPackJson,
    resetDefaultEraPack,
  };
}
