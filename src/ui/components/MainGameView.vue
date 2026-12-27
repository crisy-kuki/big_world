<script setup lang="ts">
const emitWorld = defineEmits<{worlds: []}>();
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { polishWishCandidatesWithAi } from '@/ai/worldAndNpcAi';
import {
  ATTRIBUTE_LABELS,
  CODEX_LIMITS,
  DIFFICULTY_LABELS,
  ROLL_TIER_LABELS,
  SEASON_LABELS,
  SKILL_LABELS,
  SOCIAL_CLASS_LABELS,
} from '@/engine/constants';
import { getDisplayClocks } from '@/engine/clocks';
import { canRetireCharacter } from '@/engine/deathAndLegacy';
import { getRollInnerVoice, getSceneInnerVoice } from '@/engine/innerVoice';
import {
  buildFreeActionSuggestions,
  getCompanion,
  getEstateAtLocation,
  isNotorious,
} from '@/engine/sceneEngine';
import type { SceneAction } from '@/types/scene';
import {
  loadAudioPrefs,
  playPageTurn,
  playTravelHooves,
  setAudioMuted,
} from '@/ui/audio/soundEffects';
import {
  resolveWeatherParticleMode,
  setWeatherParticlesEnabled,
  WEATHER_MODE_LABELS,
  weatherParticlesEnabled,
} from '@/ui/canvas/weatherParticles';
import ClockRings from '@/ui/components/ClockRings.vue';
import LifeThread from '@/ui/components/LifeThread.vue';
import LocalMapCanvas from '@/ui/components/LocalMapCanvas.vue';
import RollConfirmBar from '@/ui/components/RollConfirmBar.vue';
import WorldMapCanvas from '@/ui/components/WorldMapCanvas.vue';
import {
  setShowInnerVoice,
  setUiFontSize,
  setUiTheme,
  showInnerVoice,
  uiFontSize,
  uiTheme,
} from '@/ui/prefs/uiPrefs';
import { useGameStore } from '@/ui/store/useGameStore';

const AiSettingsModal = defineAsyncComponent(() => import('@/ui/components/AiSettingsModal.vue'));
const CharacterPanels = defineAsyncComponent(() => import('@/ui/components/CharacterPanels.vue'));
const LegacyAndSaveModal = defineAsyncComponent(() => import('@/ui/components/LegacyAndSaveModal.vue'));
const NpcFreeChatDrawer = defineAsyncComponent(() => import('@/ui/components/NpcFreeChatDrawer.vue'));
const WorldCodexModal = defineAsyncComponent(() => import('@/ui/components/WorldCodexModal.vue'));

const store = useGameStore();
const mapMode = ref<'world' | 'local'>('world');
const showCharPanel = ref(false);
const charPanelInitialTab = ref<'character' | 'relations' | 'quests' | 'career'>('character');
const showLegacyModal = ref(false);
const showAiModal = ref(false);
const showCodexModal = ref(false);
const showPrefsMenu = ref(false);
const showShortcutsModal = ref(false);
const showRetireModal = ref(false);
const retireHeirloomId = ref('');
const retirePartingWords = ref('');
const activeFreeChatNpcId = ref<string | null>(null);
const polishingWishes = ref(false);
const polishedWishOverrides = ref<Record<string, { title: string; description: string }>>({});
const audioMuted = ref<boolean>(loadAudioPrefs().muted);
const prefsWrapRef = ref<HTMLElement | null>(null);

// Reading experience: smart scroll, pagination, filter, search, notes
type NarrativeFilterKind = 'all' | 'narration' | 'dialogue' | 'event' | 'system' | 'starred';
const narrativeFilter = ref<NarrativeFilterKind>('all');
const narrativeSearch = ref('');
const visibleLogLimit = ref(60);
const isNearBottom = ref(true);
const showNotesDrawer = ref(false);
const notesDraft = ref('');
const notesSavedHint = ref('');

// Free action input history + ref
const freeInputText = ref('');
const freeInputRef = ref<HTMLInputElement | null>(null);
const freeActionHistory = ref<string[]>([]);
const historyCursor = ref<number>(-1);
let draftBeforeHistory = '';

const logContainerRef = ref<HTMLElement | null>(null);

const save = computed(() => store.worldSave.value!);
const pc = computed(() => store.activeCharacter.value!);
const scene = computed(() => store.currentScene.value!);
const age = computed(() => save.value.year - pc.value.birthYear);
const companion = computed(() => getCompanion(save.value));
const notorious = computed(() => isNotorious(pc.value));
const localEstate = computed(() => getEstateAtLocation(save.value, pc.value.locationId, false));
const displayClocks = computed(() => getDisplayClocks(save.value));
const retireEligibility = computed(() => canRetireCharacter(save.value));
const retireableItems = computed(() =>
  pc.value.inventory.filter((i) => i.category !== 'quest'),
);
const sceneInnerVoice = computed(() =>
  showInnerVoice.value ? getSceneInnerVoice(save.value) : null,
);
const rollInnerVoice = computed(() =>
  showInnerVoice.value && save.value.pendingRoll
    ? getRollInnerVoice(save.value, save.value.pendingRoll)
    : null,
);
const firstMedicineItem = computed(
  () => pc.value.inventory.find((i) => i.category === 'medicine') ?? null,
);
const weatherModeLabel = computed(() => WEATHER_MODE_LABELS[resolveWeatherParticleMode(save.value)]);
const hpPercent = computed(() => Math.max(0, Math.min(100, Math.round((pc.value.hp / pc.value.maxHp) * 100))));
const actionsLocked = computed(
  () =>
    save.value.pendingRoll !== null ||
    save.value.phase === 'passing_years' ||
    store.freeActionBusy.value ||
    store.dispatching.value,
);
const canUseFreeInput = computed(
  () => store.aiReady.value && save.value.phase === 'adult' && !actionsLocked.value,
);
const freeActionSuggestions = computed(() =>
  save.value.phase === 'adult' ? buildFreeActionSuggestions(save.value, store.eraPack.value) : [],
);
const canManualRepolishScene = computed(
  () =>
    store.aiReady.value &&
    !store.sceneStreaming.value &&
    save.value.pendingRoll === null &&
    save.value.phase !== 'infancy' &&
    save.value.phase !== 'death_settlement',
);

const narrativeFilterTabs: ReadonlyArray<{ key: NarrativeFilterKind; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'narration', label: '剧情' },
  { key: 'dialogue', label: '对话' },
  { key: 'event', label: '事件' },
  { key: 'system', label: '系统' },
  { key: 'starred', label: '★收藏' },
];

const starredCount = computed(() => save.value.narrativeLog.filter((e) => e.starred).length);

const filteredNarrativeLog = computed(() => {
  const q = narrativeSearch.value.trim().toLowerCase();
  const kind = narrativeFilter.value;
  return save.value.narrativeLog.filter((entry) => {
    if (kind === 'starred' && !entry.starred) return false;
    if (kind === 'narration' && entry.kind !== 'narration') return false;
    if (kind === 'dialogue' && entry.kind !== 'dialogue') return false;
    if (kind === 'event' && entry.kind !== 'event') return false;
    if (kind === 'system' && entry.kind !== 'system' && entry.kind !== 'roll') return false;
    if (q && !entry.text.toLowerCase().includes(q) && !String(entry.year).includes(q)) return false;
    return true;
  });
});

const displayedNarrativeLog = computed(() => {
  const all = filteredNarrativeLog.value;
  if (all.length <= visibleLogLimit.value) return all;
  return all.slice(-visibleLogLimit.value);
});

const hiddenOlderCount = computed(() =>
  Math.max(0, filteredNarrativeLog.value.length - displayedNarrativeLog.value.length),
);

const notesDirty = ref(false);
let notesSavedTimer: ReturnType<typeof setTimeout> | null = null;
let wishPolishSeq = 0;
let wishPolishAbort: AbortController | null = null;

function cancelWishPolish() {
  wishPolishSeq++;
  if (wishPolishAbort) {
    wishPolishAbort.abort();
    wishPolishAbort = null;
  }
  polishingWishes.value = false;
}

watch(
  () => save.value.id,
  () => {
    cancelWishPolish();
    polishedWishOverrides.value = {};
    notesDraft.value = save.value.playerNotes ?? '';
    notesDirty.value = false;
    notesSavedHint.value = '';
    visibleLogLimit.value = 60;
    isNearBottom.value = true;
  },
  { immediate: true },
);

watch(
  () => save.value.playerNotes,
  (val) => {
    if (!notesDirty.value && (val ?? '') !== notesDraft.value) {
      notesDraft.value = val ?? '';
    }
  },
);

watch([narrativeFilter, narrativeSearch], () => {
  visibleLogLimit.value = 60;
  void nextTick(() => handleLogScroll());
});

async function commitPlayerNotes() {
  const trimmed = notesDraft.value.slice(0, 600);
  if (trimmed === (save.value.playerNotes ?? '')) {
    notesDirty.value = false;
    return;
  }
  const ok = await store.savePlayerNotes(trimmed);
  if (ok) {
    notesDirty.value = false;
    notesSavedHint.value = '已保存';
    if (notesSavedTimer) clearTimeout(notesSavedTimer);
    notesSavedTimer = setTimeout(() => {
      notesSavedHint.value = '';
      notesSavedTimer = null;
    }, 1500);
  }
}

function handleLogScroll() {
  const el = logContainerRef.value;
  if (!el) return;
  const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  isNearBottom.value = distFromBottom <= 44;
}

function scrollLogToBottom() {
  const el = logContainerRef.value;
  if (!el) return;
  el.scrollTop = el.scrollHeight;
  isNearBottom.value = true;
}

function loadOlderLogs(all = false) {
  const el = logContainerRef.value;
  const prevHeight = el?.scrollHeight ?? 0;
  const prevTop = el?.scrollTop ?? 0;
  visibleLogLimit.value = all ? filteredNarrativeLog.value.length : visibleLogLimit.value + 60;
  void nextTick(() => {
    if (el) {
      const nextHeight = el.scrollHeight;
      el.scrollTop = prevTop + (nextHeight - prevHeight);
      handleLogScroll();
    }
  });
}

// Check the reader's position before Vue lays out the new text.
watch(
  () => save.value.narrativeLog.at(-1)?.id,
  () => {
    if (isNearBottom.value) void nextTick(scrollLogToBottom);
  },
  { immediate: true },
);

function toggleAudioMuted() {
  const next = setAudioMuted(!audioMuted.value);
  audioMuted.value = next.muted;
  if (!next.muted) {
    playPageTurn();
  }
}

function toggleWeatherParticles() {
  setWeatherParticlesEnabled(!weatherParticlesEnabled.value);
  playPageTurn();
}

async function handlePolishWishChoices() {
  const choices = save.value.pendingWishChoices;
  if (!choices || choices.length === 0 || !store.aiReady.value || polishingWishes.value) return;
  cancelWishPolish();
  const mySeq = wishPolishSeq;
  const expectedWorldId = save.value.id;
  const expectedActorId = save.value.activeCharacterId;
  const ctrl = new AbortController();
  wishPolishAbort = ctrl;
  polishingWishes.value = true;
  try {
    const res = await polishWishCandidatesWithAi(
      save.value,
      choices.map((w) => ({ id: w.id, title: w.title, description: w.description, kind: w.kind })),
      store.eraPack.value,
      store.aiConfig.value,
      { signal: ctrl.signal },
    );
    if (
      ctrl.signal.aborted ||
      mySeq !== wishPolishSeq ||
      save.value.id !== expectedWorldId ||
      save.value.activeCharacterId !== expectedActorId
    ) {
      return;
    }
    if (!res.usedFallback) {
      const nextMap: Record<string, { title: string; description: string }> = {};
      for (const w of res.wishes) nextMap[w.id] = { title: w.title, description: w.description };
      polishedWishOverrides.value = nextMap;
    }
  } finally {
    if (mySeq === wishPolishSeq) {
      wishPolishAbort = null;
      polishingWishes.value = false;
    }
  }
}

async function handlePickAdultWish(wishId: string) {
  cancelWishPolish();
  const ov = polishedWishOverrides.value[wishId];
  await store.dispatch({
    type: 'CHOOSE_WISH',
    wishId,
    customTitle: ov?.title,
    customDescription: ov?.description,
  });
  polishedWishOverrides.value = {};
}

function openCharPanel(tab: 'character' | 'relations' | 'quests' | 'career' = 'character') {
  playPageTurn();
  showPrefsMenu.value = false;
  charPanelInitialTab.value = tab;
  showCharPanel.value = true;
}

function openCodex() {
  playPageTurn();
  showPrefsMenu.value = false;
  store.clearUnreadCodex();
  showCodexModal.value = true;
}

function openLegacyModal() {
  playPageTurn();
  showPrefsMenu.value = false;
  showLegacyModal.value = true;
}

function handleDirectTalkFromGraph(npcId: string) {
  showCharPanel.value = false;
  if (actionsLocked.value || save.value.phase !== 'adult') return;
  void store.dispatch({ type: 'TALK_NPC', npcId, intent: 'ask' });
}

function handleDirectFreeChatFromGraph(npcId: string) {
  showCharPanel.value = false;
  if (!store.aiReady.value || actionsLocked.value || save.value.phase !== 'adult') return;
  activeFreeChatNpcId.value = npcId;
}

function handleDirectVisitRetired(legendCharId: string) {
  showCharPanel.value = false;
  if (actionsLocked.value || save.value.phase !== 'adult') return;
  void store.dispatch({ type: 'VISIT_RETIRED_LEGEND', legendCharId });
}

function openRetireModal() {
  retireHeirloomId.value = retireableItems.value.find((i) => i.category === 'heirloom')?.id ?? '';
  retirePartingWords.value = '';
  showRetireModal.value = true;
}

async function confirmRetire() {
  if (actionsLocked.value || !retireEligibility.value.eligible) return;
  showRetireModal.value = false;
  await store.dispatch({
    type: 'RETIRE_CHARACTER',
    heirloomItemId: retireHeirloomId.value || undefined,
    partingWords: retirePartingWords.value.trim() || undefined,
  });
}

function applyFreeSuggestion(chip: string) {
  freeInputText.value = chip;
  historyCursor.value = -1;
  void nextTick(() => {
    freeInputRef.value?.focus();
  });
}

function onFreeInputKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    void handleSubmitFreeInput();
    return;
  }
  if (event.key === 'ArrowUp' && freeActionHistory.value.length > 0) {
    event.preventDefault();
    if (historyCursor.value === -1) {
      draftBeforeHistory = freeInputText.value;
      historyCursor.value = freeActionHistory.value.length - 1;
    } else if (historyCursor.value > 0) {
      historyCursor.value--;
    }
    freeInputText.value = freeActionHistory.value[historyCursor.value];
    return;
  }
  if (event.key === 'ArrowDown' && historyCursor.value !== -1) {
    event.preventDefault();
    if (historyCursor.value < freeActionHistory.value.length - 1) {
      historyCursor.value++;
      freeInputText.value = freeActionHistory.value[historyCursor.value];
    } else {
      historyCursor.value = -1;
      freeInputText.value = draftBeforeHistory;
    }
  }
}

async function handleSubmitFreeInput() {
  const txt = freeInputText.value.trim();
  if (!txt || !canUseFreeInput.value) return;
  if (freeActionHistory.value[freeActionHistory.value.length - 1] !== txt) {
    freeActionHistory.value = [...freeActionHistory.value.slice(-19), txt];
  }
  historyCursor.value = -1;
  draftBeforeHistory = '';
  const ok = await store.submitFreeAction(txt);
  if (ok) freeInputText.value = '';
}

function actionTag(action: SceneAction): string {
  const parts: string[] = [];
  const checkName = action.skill
    ? SKILL_LABELS[action.skill]
    : action.attribute
      ? ATTRIBUTE_LABELS[action.attribute]
      : '';
  if (checkName) {
    const modStr =
      action.modifier !== undefined
        ? ` ${action.modifier >= 0 ? `+${action.modifier}` : action.modifier}`
        : '';
    parts.push(`${checkName}${modStr}`);
  }
  if (action.difficulty) {
    const dcStr = action.dc !== undefined ? ` DC${action.dc}` : '';
    parts.push(`${DIFFICULTY_LABELS[action.difficulty]}${dcStr}`);
  } else if (action.dc !== undefined) {
    parts.push(`DC${action.dc}`);
  }
  if (action.costMoney) parts.push(`${action.costMoney}钱`);
  if (action.costDays) parts.push(`${action.costDays}日`);
  return parts.join(' · ');
}

function actionTitle(action: SceneAction): string {
  const parts: string[] = [];
  if (action.disabled && action.disabledReason) parts.push(action.disabledReason);
  if (action.rollModeReasons && action.rollModeReasons.length > 0) {
    parts.push(`情境：${action.rollModeReasons.join(' / ')}`);
  }
  if (action.dcNote) parts.push(`叙事者难度微调：${action.dcNote}`);
  return parts.join('；');
}

async function handleAction(action: SceneAction) {
  if (action.disabled || actionsLocked.value) return;
  if (action.kind === 'accept_quest') {
    await store.dispatch({ type: 'ACCEPT_QUEST', offer: action.payload.offer as never });
  } else if (action.kind === 'quest') {
    await store.dispatch({
      type: 'QUEST_OPTION',
      questId: String(action.payload.questId),
      optionId: String(action.payload.optionId),
    });
  } else if (action.kind === 'travel') {
    playTravelHooves();
    await store.dispatch({
      type: 'TRAVEL',
      destLocationId: String(action.payload.destLocationId),
      multiHop: Boolean(action.payload.multiHop),
    });
  } else if (action.kind === 'roleplay_trait') {
    await store.dispatch({
      type: 'ROLEPLAY_TRAIT',
      traitName: String(action.payload.traitName),
    });
  } else if (action.kind === 'trouble') {
    await store.dispatch({
      type: 'TROUBLE_ACTION',
      optionId: String(action.payload.optionId),
    });
  } else if (action.kind === 'combat') {
    await store.dispatch({ type: 'COMBAT_ACTION', stance: action.payload.stance as never });
  } else if (action.kind === 'aftermath') {
    await store.dispatch({
      type: 'AFTERMATH_ACTION',
      verb: action.payload.verb as 'bury' | 'loot' | 'report' | 'accept_legacy' | 'leave',
      hookId: typeof action.payload.hookId === 'string' ? action.payload.hookId : undefined,
    });
  } else if (action.kind === 'trace') {
    await store.dispatch({
      type: 'INTERACT_TRACE',
      traceId: String(action.payload.traceId),
      verb: action.payload.verb as never,
    });
  } else if (action.kind === 'rest') {
    await store.dispatch({ type: 'REST' });
  } else if (action.kind === 'heal') {
    await store.dispatch({ type: 'HEAL' });
  } else if (action.kind === 'odd_job') {
    await store.dispatch({ type: 'ODD_JOB' });
  } else if (action.kind === 'outlaw_job') {
    await store.dispatch({ type: 'OUTLAW_JOB' });
  } else if (action.kind === 'explore') {
    await store.dispatch({ type: 'EXPLORE_LOCAL' });
  } else if (action.kind === 'passing_years') {
    await store.dispatch({ type: 'START_PASSING_YEARS' });
  }
}

let lastChainedRollSwitchAt = 0;
watch(
  () => save.value.pendingRoll?.rollId,
  (nextId, prevId) => {
    if (prevId && nextId && nextId !== prevId) {
      lastChainedRollSwitchAt = Date.now();
    }
  },
);

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function hasOpenModal(): boolean {
  return (
    showCharPanel.value ||
    showLegacyModal.value ||
    showAiModal.value ||
    showCodexModal.value ||
    showShortcutsModal.value ||
    showRetireModal.value ||
    Boolean(activeFreeChatNpcId.value)
  );
}

function closeOpenModals() {
  showCharPanel.value = false;
  showLegacyModal.value = false;
  showAiModal.value = false;
  showCodexModal.value = false;
  showShortcutsModal.value = false;
  showRetireModal.value = false;
  showPrefsMenu.value = false;
  activeFreeChatNpcId.value = null;
}

function onDocumentClick(event: MouseEvent) {
  if (!showPrefsMenu.value) return;
  if (prefsWrapRef.value && event.target instanceof Node && !prefsWrapRef.value.contains(event.target)) {
    showPrefsMenu.value = false;
  }
}

function onGlobalKeyDown(event: KeyboardEvent) {
  // Strictly ignore shortcuts during IME composition or modified chords
  if (event.isComposing || event.keyCode === 229) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.key === 'Escape') {
    if (hasOpenModal() || showPrefsMenu.value) {
      event.preventDefault();
      closeOpenModals();
    }
    return;
  }

  if (isEditableElement(event.target)) return;
  if (event.repeat) return;

  if (event.key === '?' || (event.key === '/' && event.shiftKey)) {
    if (!hasOpenModal() || showShortcutsModal.value) {
      event.preventDefault();
      showPrefsMenu.value = false;
      showShortcutsModal.value = !showShortcutsModal.value;
    }
    return;
  }

  if (hasOpenModal() || showPrefsMenu.value) return;

  if (event.key === 'Enter') {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('button, a[href], [role="button"], summary')
    ) {
      return;
    }
    if (save.value.pendingRoll && !store.dispatching.value) {
      if (Date.now() - lastChainedRollSwitchAt < 280) return;
      event.preventDefault();
      void store.resolveRoll('accept', save.value.pendingRoll.rollId);
      return;
    }
    if (save.value.phase === 'passing_years' && save.value.passingYearsState && !store.dispatching.value) {
      event.preventDefault();
      void store.dispatch({ type: 'CONFIRM_PASSING_YEARS' });
      return;
    }
    return;
  }

  const lower = event.key.toLowerCase();
  if (lower === 'm') {
    event.preventDefault();
    mapMode.value = mapMode.value === 'world' ? 'local' : 'world';
    return;
  }
  if (lower === 'c') {
    event.preventDefault();
    openCharPanel('character');
    return;
  }
  if (lower === 'g') {
    event.preventDefault();
    openCharPanel('relations');
    return;
  }
  if (lower === 'b') {
    event.preventDefault();
    openCodex();
    return;
  }
  if (lower === 'l') {
    event.preventDefault();
    openLegacyModal();
    return;
  }
  if (lower === 'z') {
    if (!save.value.ironman && store.undoCount.value > 0 && !store.dispatching.value) {
      event.preventDefault();
      void store.undoLastStep();
    }
    return;
  }
  if (lower === 's') {
    if (store.sceneStreaming.value) {
      event.preventDefault();
      store.skipSceneStream();
    }
    return;
  }
  if (lower === 'f' || event.key === '/') {
    if (canUseFreeInput.value && freeInputRef.value) {
      event.preventDefault();
      freeInputRef.value.focus();
    }
    return;
  }

  if (/^[1-6]$/.test(event.key) && !actionsLocked.value) {
    const idx = Number(event.key) - 1;
    const act = scene.value.actions[idx];
    if (act && !act.disabled) {
      event.preventDefault();
      void handleAction(act);
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeyDown);
  document.addEventListener('click', onDocumentClick);
});

onBeforeUnmount(() => {
  cancelWishPolish();
  if (notesSavedTimer) clearTimeout(notesSavedTimer);
  window.removeEventListener('keydown', onGlobalKeyDown);
  document.removeEventListener('click', onDocumentClick);
});
</script>

<template>
  <div class="game-shell">
    <!-- 紧凑顶部栏 -->
    <header class="topbar">
      <div class="top-left">
        <strong class="serif">{{ save.worldTitle }}</strong>
        <span class="badge">{{ save.year }} 年 · {{ SEASON_LABELS[save.season] }}</span>
        <span class="badge">第 {{ save.generation }} 世</span>
        <span v-if="save.phase === 'combat'" class="badge crit_failure">交锋中</span>
        <span v-else-if="save.phase === 'aftermath'" class="badge failure">{{ save.aftermathState?.isRetirement ? '前辈交托' : '后事决断' }}</span>
        <span v-if="save.ironman" class="badge crit_failure" title="铁人模式：不可悔棋">铁人</span>
      </div>
      <div class="top-right">
        <button
          v-if="!save.ironman"
          :disabled="store.undoCount.value === 0 || store.dispatching.value"
          title="回退至上一步（快捷键 Z，最多 3 步）"
          @click="store.undoLastStep()"
        >
          悔棋 ({{ store.undoCount.value }})
        </button>
        <button @click="showAiModal = true">
          AI：{{ store.aiStatusLabel.value }}
        </button>
        <button :class="{ gold: store.unreadCodexCards.value > 0 }" title="世界书 / 卡片（快捷键 B）" @click="openCodex">
          世界书
          <span v-if="store.unreadCodexCards.value > 0" class="badge crit_success" style="margin-left: 0.2rem;">
            +{{ store.unreadCodexCards.value }}
          </span>
        </button>
        <button title="关系网与跨世谱系（快捷键 G）" @click="openCharPanel('relations')">关系网 / 谱系</button>
        <button title="角色、背包、把柄与祖宅（快捷键 C）" @click="openCharPanel('character')">角色 / 委托</button>
        <button @click="openCharPanel('career')">营生与家门</button>
        <button @click="emitWorld('worlds')">演化世界分支</button>
        <button title="历代生平、时间轴与存档（快捷键 L）" @click="openLegacyModal">历代 / 传说 / 存档</button>

        <div ref="prefsWrapRef" class="prefs-wrap">
          <button
            type="button"
            :class="{ primary: showPrefsMenu }"
            aria-label="偏好设置"
            @click.stop="showPrefsMenu = !showPrefsMenu"
          >
            ⚙ 偏好
          </button>
          <div v-if="showPrefsMenu" class="prefs-popover card">
            <div class="prefs-row">
              <span class="prefs-label">界面主题</span>
              <div class="seg-group">
                <button
                  type="button"
                  :class="{ primary: uiTheme === 'paper' }"
                  @click="setUiTheme('paper')"
                >
                  宣纸日间
                </button>
                <button
                  type="button"
                  :class="{ primary: uiTheme === 'jade_night' }"
                  @click="setUiTheme('jade_night')"
                >
                  墨玉夜间
                </button>
              </div>
            </div>

            <div class="prefs-row">
              <span class="prefs-label">正文字号</span>
              <div class="seg-group">
                <button
                  type="button"
                  :class="{ primary: uiFontSize === 'small' }"
                  @click="setUiFontSize('small')"
                >
                  小
                </button>
                <button
                  type="button"
                  :class="{ primary: uiFontSize === 'medium' }"
                  @click="setUiFontSize('medium')"
                >
                  中
                </button>
                <button
                  type="button"
                  :class="{ primary: uiFontSize === 'large' }"
                  @click="setUiFontSize('large')"
                >
                  大
                </button>
              </div>
            </div>

            <div class="prefs-row">
              <span class="prefs-label">合成音效</span>
              <button type="button" @click="toggleAudioMuted">
                {{ audioMuted ? '🔇 已静音（点击开启）' : '🔊 音效已开' }}
              </button>
            </div>

            <div class="prefs-row">
              <span class="prefs-label">地图粒子</span>
              <button type="button" @click="toggleWeatherParticles">
                {{ weatherParticlesEnabled ? `✦ 开启（${weatherModeLabel}）` : '粒子：关' }}
              </button>
            </div>

            <div class="prefs-row">
              <span class="prefs-label">内心低语</span>
              <button type="button" @click="setShowInnerVoice(!showInnerVoice)">
                {{ showInnerVoice ? '已开启（性格批注）' : '已隐藏' }}
              </button>
            </div>

            <div class="prefs-row">
              <span class="prefs-label">AI 介入</span>
              <div class="seg-group">
                <button
                  type="button"
                  :class="{ primary: store.aiInvolvementMode.value === 'full' }"
                  @click="store.setAiInvolvementMode('full')"
                >
                  完整
                </button>
                <button
                  type="button"
                  :class="{ primary: store.aiInvolvementMode.value === 'fast' }"
                  @click="store.setAiInvolvementMode('fast')"
                >
                  省时
                </button>
                <button
                  type="button"
                  :class="{ primary: store.aiInvolvementMode.value === 'offline' }"
                  @click="store.setAiInvolvementMode('offline')"
                >
                  离线
                </button>
              </div>
            </div>

            <div class="prefs-foot">
              <button
                type="button"
                style="width: 100%; font-size: 0.82rem;"
                @click="showPrefsMenu = false; showShortcutsModal = true"
              >
                ⌨ 查看全部快捷键（?）
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>

    <div v-if="store.errorMessage.value" class="error-banner" style="margin: 0.4rem 1rem 0;">
      {{ store.errorMessage.value }}
    </div>
    <div v-else-if="store.aiNotice.value" class="ai-notice">
      <span>AI 降级提示：{{ store.aiNotice.value }}</span>
      <button style="padding: 0.12rem 0.5rem; font-size: 0.78rem;" @click="store.clearAiNotice()">知道了</button>
    </div>

    <!-- 中部两栏：左（地图 + 角色简况） / 右（滚动叙事记录） -->
    <div class="main-grid">
      <aside class="left-col">
        <section class="card map-card">
          <div class="map-tabs">
            <button
              :class="{ primary: mapMode === 'world' }"
              style="padding: 0.25rem 0.65rem; font-size: 0.84rem;"
              @click="mapMode = 'world'"
            >
              世界地图
            </button>
            <button
              :class="{ primary: mapMode === 'local' }"
              style="padding: 0.25rem 0.65rem; font-size: 0.84rem;"
              @click="mapMode = 'local'"
            >
              局部地图（{{ scene.locationName }}）
            </button>
          </div>

          <WorldMapCanvas
            v-if="mapMode === 'world'"
            :save="save"
            :quests="scene.activeQuestsSummary"
            :disabled="actionsLocked || save.phase !== 'adult'"
            @zoom-local="mapMode = 'local'"
            @travel="(dest, multiHop) => store.dispatch({ type: 'TRAVEL', destLocationId: dest, multiHop })"
          />
          <LocalMapCanvas
            v-else
            :save="save"
            :disabled="actionsLocked || save.phase !== 'adult'"
            :ai-ready="store.aiReady.value"
            @back-world="mapMode = 'world'"
            @interact-building="(bid) => store.dispatch({ type: 'INTERACT_BUILDING', buildingId: bid })"
            @talk-npc="(nid, intent) => store.dispatch({ type: 'TALK_NPC', npcId: nid, intent })"
            @free-chat-npc="(nid) => (activeFreeChatNpcId = nid)"
            @form-bond="(nid, kind) => store.dispatch({ type: 'FORM_BOND', npcId: nid, bondKind: kind })"
            @invite-companion="(nid, hire) => store.dispatch({ type: 'INVITE_COMPANION', npcId: nid, hire })"
            @dismiss-companion="store.dispatch({ type: 'DISMISS_COMPANION' })"
            @visit-retired="(lid) => store.dispatch({ type: 'VISIT_RETIRED_LEGEND', legendCharId: lid })"
            @interact-trace="(tid, verb) => store.dispatch({ type: 'INTERACT_TRACE', traceId: tid, verb })"
          />
        </section>

        <section class="card char-brief">
          <div class="brief-head">
            <strong class="serif">{{ pc.name }}</strong>
            <span class="muted">{{ age }} 岁 · {{ SOCIAL_CLASS_LABELS[pc.socialClass] }}{{ pc.occupation }}</span>
          </div>

          <div class="hp-row">
            <span>健康 {{ pc.hp }} / {{ pc.maxHp }}</span>
            <div class="hp-bar">
              <div class="hp-fill" :style="{ width: `${hpPercent}%` }"></div>
            </div>
            <button
              v-if="pc.hp < pc.maxHp && firstMedicineItem && save.phase === 'adult' && !actionsLocked"
              type="button"
              class="jade"
              style="padding: 0.1rem 0.45rem; font-size: 0.74rem;"
              :title="`快捷服用「${firstMedicineItem.name}」恢复健康`"
              @click="store.dispatch({ type: 'USE_ITEM', itemId: firstMedicineItem.id })"
            >
              敷药
            </button>
          </div>

          <div class="stats-row">
            <span>银钱：<strong>{{ pc.money }}</strong> 钱</span>
            <span>
              名声：<strong>{{ pc.reputation }}</strong>
              <span v-if="notorious" class="badge crit_failure" style="margin-left: 0.25rem;">恶名</span>
            </span>
            <span>命运点：<strong>{{ pc.fatePoints }}</strong></span>
          </div>

          <div v-if="companion" class="wish-line" style="justify-content: space-between;">
            <button
              type="button"
              class="inline-link-btn"
              title="点击查看伙伴关系网与档案"
              @click="openCharPanel('relations')"
            >
              <span class="badge crit_success">同行伙伴</span>
              <span style="margin-left: 0.3rem;">{{ companion.name }}（{{ companion.occupation }}）</span>
            </button>
            <button
              v-if="save.phase === 'adult' && !actionsLocked"
              type="button"
              style="padding: 0.1rem 0.45rem; font-size: 0.74rem;"
              @click="store.dispatch({ type: 'DISMISS_COMPANION' })"
            >
              道别
            </button>
          </div>

          <div v-if="localEstate" class="wish-line" style="justify-content: space-between;">
            <button
              type="button"
              class="inline-link-btn"
              title="点击管理祖宅与封存传家秘匣"
              @click="openCharPanel('quests')"
            >
              <span class="badge" :class="localEstate.status === 'intact' ? 'crit_success' : 'crit_failure'">
                {{ localEstate.status === 'intact' ? '祖宅' : '废墟' }}
              </span>
              <span style="margin-left: 0.3rem;">{{ localEstate.name }}</span>
            </button>
            <div v-if="save.phase === 'adult' && !actionsLocked" style="display: flex; gap: 0.28rem;">
              <button
                v-if="localEstate.status === 'intact'"
                type="button"
                style="padding: 0.1rem 0.45rem; font-size: 0.74rem;"
                @click="store.dispatch({ type: 'REST' })"
              >
                免费休整
              </button>
              <button
                v-if="localEstate.cache"
                type="button"
                class="gold"
                style="padding: 0.1rem 0.45rem; font-size: 0.74rem;"
                @click="store.dispatch({ type: 'OPEN_ESTATE_CACHE', estateId: localEstate.id })"
              >
                启封秘匣
              </button>
            </div>
          </div>

          <div v-if="pc.wish" class="wish-line">
            <span class="badge">{{ pc.wish.completed ? '夙愿已成' : '心愿' }}</span>
            <span>{{ pc.wish.title }}</span>
          </div>

          <div v-if="retireEligibility.eligible && !actionsLocked" class="wish-line" style="justify-content: space-between;">
            <span class="muted" style="font-size: 0.78rem;">{{ retireEligibility.reason }}</span>
            <button
              type="button"
              class="gold"
              style="padding: 0.16rem 0.55rem; font-size: 0.76rem; flex-shrink: 0;"
              @click="openRetireModal"
            >
              金盆洗手 · 归隐传火
            </button>
          </div>
        </section>

        <ClockRings :clocks="displayClocks" />
      </aside>

      <section class="right-col card">
        <div class="scene-banner">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
            <h2 class="serif" style="margin: 0 0 0.25rem;">{{ scene.heading }}</h2>
            <div v-if="store.sceneStreaming.value" style="display: flex; align-items: center; gap: 0.45rem;">
              <span class="badge success">AI 执笔中…</span>
              <button style="padding: 0.15rem 0.5rem; font-size: 0.78rem;" @click="store.skipSceneStream()">
                跳过等待 (S)
              </button>
            </div>
            <button
              v-else-if="canManualRepolishScene"
              type="button"
              style="padding: 0.15rem 0.52rem; font-size: 0.78rem;"
              title="按需请 AI 对当前幕正文进行一次流式润色"
              @click="store.repolishCurrentScene()"
            >
              ↻ AI 润色此幕
            </button>
          </div>
          <p v-if="sceneInnerVoice" class="inner-voice-banner">
            {{ sceneInnerVoice.formatted }}
          </p>
          <p class="reading-prose" style="margin: 0; white-space: pre-line;">
            {{ scene.narration }}<span v-if="store.sceneStreaming.value" class="stream-cursor">▍</span>
          </p>

          <!-- 此地见闻、在场人物与多支线快捷切换 -->
          <div
            v-if="
              save.phase === 'adult' &&
              ((scene.activeQuestsSummary && scene.activeQuestsSummary.length > 0) ||
                (scene.presentNpcsSummary && scene.presentNpcsSummary.length > 0))
            "
            class="quick-explore-strip"
          >
            <div v-if="scene.activeQuestsSummary && scene.activeQuestsSummary.length > 0" class="quick-row">
              <span class="quick-label">进行中支线({{ scene.activeQuestsSummary.length }})：</span>
              <button
                v-for="q in scene.activeQuestsSummary"
                :key="q.id"
                type="button"
                class="quick-chip"
                :class="{ active: q.isTracked }"
                :disabled="actionsLocked"
                :title="`点击切换追踪此支线 · 目标地：${q.targetLocationName} · 酬银 ${q.rewardMoney} 钱`"
                @click="store.dispatch({ type: 'TRACK_QUEST', questId: q.id })"
              >
                {{ q.isHere ? '● ' : '→ ' }}{{ q.title }}（{{ q.targetLocationName }}）
              </button>
            </div>
            <div v-if="scene.presentNpcsSummary && scene.presentNpcsSummary.length > 0" class="quick-row">
              <span class="quick-label">此地人物：</span>
              <span
                v-for="npc in scene.presentNpcsSummary.slice(0, 5)"
                :key="npc.id"
                class="quick-npc-pill"
              >
                <strong>{{ npc.name }}</strong>
                <span class="muted">({{ npc.occupation }})</span>
                <button
                  type="button"
                  class="mini-op"
                  :disabled="actionsLocked"
                  @click="store.dispatch({ type: 'TALK_NPC', npcId: npc.id, intent: 'ask' })"
                >
                  搭话
                </button>
                <button
                  type="button"
                  class="mini-op gold"
                  :disabled="actionsLocked"
                  @click="store.dispatch({ type: 'TALK_NPC', npcId: npc.id, intent: 'quest' })"
                >
                  问支线
                </button>
                <button
                  v-if="store.aiReady.value"
                  type="button"
                  class="mini-op"
                  :disabled="actionsLocked"
                  @click="activeFreeChatNpcId = npc.id"
                >
                  闲聊
                </button>
              </span>
            </div>
          </div>
        </div>

        <!-- 叙事区筛选、检索与本世手记栏 -->
        <div class="nar-toolbar">
          <div class="nar-filter-pills">
            <button
              v-for="tab in narrativeFilterTabs"
              :key="tab.key"
              type="button"
              class="filter-pill"
              :class="{ active: narrativeFilter === tab.key }"
              @click="narrativeFilter = tab.key"
            >
              {{ tab.label }}<template v-if="tab.key === 'starred' && starredCount > 0">({{ starredCount }})</template>
            </button>
          </div>
          <div class="nar-toolbar-right">
            <input
              v-model="narrativeSearch"
              type="search"
              class="nar-search-input"
              placeholder="检索人名/地名…"
            />
            <button
              type="button"
              class="filter-pill"
              :class="{ active: showNotesDrawer }"
              @click="showNotesDrawer = !showNotesDrawer"
            >
              ✎ 手记<template v-if="notesDraft.trim()">·有</template>
            </button>
          </div>
        </div>

        <div v-if="showNotesDrawer" class="notes-drawer">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.3rem;">
            <strong class="serif" style="font-size: 0.85rem;">本世手记（随存档持久化，导出编年史一并收录）</strong>
            <span class="muted" style="font-size: 0.76rem;">
              {{ notesSavedHint ? `${notesSavedHint} · ` : '' }}{{ notesDraft.length }}/600
            </span>
          </div>
          <textarea
            v-model="notesDraft"
            maxlength="600"
            rows="3"
            placeholder="记下你的扮演思路、仇家名单或打算追查的旧闻线索…"
            style="width: 100%; font-size: 0.85rem;"
            @input="notesDirty = true"
            @blur="commitPlayerNotes"
          ></textarea>
          <div style="display: flex; justify-content: flex-end; gap: 0.4rem; margin-top: 0.3rem;">
            <button type="button" style="padding: 0.16rem 0.55rem; font-size: 0.78rem;" @click="commitPlayerNotes">
              保存手记
            </button>
          </div>
        </div>

        <div class="nar-scroll-wrap">
          <div ref="logContainerRef" class="narrative-scroll" @scroll="handleLogScroll">
            <div v-if="hiddenOlderCount > 0" class="older-logs-bar">
              <button type="button" style="padding: 0.18rem 0.6rem; font-size: 0.78rem;" @click="loadOlderLogs(false)">
                加载更早记录（还有 {{ hiddenOlderCount }} 条）
              </button>
              <button type="button" style="padding: 0.18rem 0.55rem; font-size: 0.78rem;" @click="loadOlderLogs(true)">
                展开全部
              </button>
            </div>

            <p v-if="displayedNarrativeLog.length === 0" class="muted" style="text-align: center; padding: 1.2rem 0;">
              当前筛选或检索条件下暂无匹配记录。
            </p>

            <div
              v-for="entry in displayedNarrativeLog"
              :key="entry.id"
              class="nar-item reading-prose"
              :class="[entry.kind, { starred: entry.starred }]"
            >
              <button
                type="button"
                class="star-btn"
                :class="{ active: entry.starred }"
                :title="entry.starred ? '取消高光标星' : '标星收藏此幕（导出编年史与纪念图优先收录）'"
                @click="store.toggleNarrativeStar(entry.id)"
              >
                {{ entry.starred ? '★' : '☆' }}
              </button>
              <span class="nar-date">{{ entry.year }}年{{ SEASON_LABELS[entry.season] }}</span>
              <span class="nar-text">{{ entry.text }}</span>
            </div>
          </div>

          <button
            v-if="!isNearBottom"
            type="button"
            class="scroll-bottom-btn primary"
            @click="scrollLogToBottom"
          >
            ↓ 回到最新
          </button>
        </div>
      </section>
    </div>

    <!-- 底部行动栏 / pendingRoll 确认条 / 流年结算条 -->
    <footer class="bottom-bar">
      <RollConfirmBar
        v-if="save.pendingRoll"
        :pending-roll="save.pendingRoll"
        :fate-points="pc.fatePoints"
        :disabled="store.dispatching.value"
        :inner-voice="rollInnerVoice?.formatted ?? null"
        @resolve="(decision, rollId) => store.resolveRoll(decision, rollId)"
      />

      <section v-else-if="save.phase === 'passing_years' && save.passingYearsState" class="card passing-bar">
        <div>
          <strong class="serif">流年已过（{{ save.passingYearsState.yearsAdvanced }} 年）</strong>
          <p class="muted" style="margin: 0.25rem 0 0;">
            {{ save.passingYearsState.eventsTriggered.length > 0 ? `期间风波：${save.passingYearsState.eventsTriggered.join('；')}` : '岁序更迭，风波暂息。' }}
          </p>
        </div>
        <button
          class="primary"
          :disabled="store.dispatching.value"
          @click="playPageTurn(); store.dispatch({ type: 'CONFIRM_PASSING_YEARS' })"
        >
          继续前路
        </button>
      </section>

      <section v-else class="card action-dock">
        <div
          v-if="save.phase === 'adult' && save.pendingWishChoices && save.pendingWishChoices.length > 1"
          class="passing-prompt-bar"
          style="flex-direction: column; align-items: stretch; gap: 0.4rem;"
        >
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
            <strong class="serif">{{ save.generation === 1 ? '初入成年' : '新世立志' }} · 择一立此生心愿</strong>
            <button
              v-if="store.aiReady.value"
              type="button"
              class="gold"
              style="padding: 0.16rem 0.55rem; font-size: 0.78rem;"
              :disabled="polishingWishes"
              @click="handlePolishWishChoices"
            >
              {{ polishingWishes ? 'AI 定制润色中…' : 'AI 贴身润色候选心愿' }}
            </button>
          </div>
          <div style="display: flex; gap: 0.45rem; flex-wrap: wrap;">
            <button
              v-for="w in save.pendingWishChoices"
              :key="w.id"
              type="button"
              class="primary"
              style="flex: 1; min-width: 170px; text-align: left; padding: 0.35rem 0.55rem;"
              :disabled="actionsLocked"
              @click="handlePickAdultWish(w.id)"
            >
              <div style="font-weight: 700;">{{ polishedWishOverrides[w.id]?.title || w.title }}</div>
              <div style="font-size: 0.76rem; opacity: 0.9;">
                {{ polishedWishOverrides[w.id]?.description || w.description }}
              </div>
            </button>
          </div>
        </div>

        <div
          v-if="save.phase === 'adult' && save.passingYearsPrompt"
          class="passing-prompt-bar"
        >
          <div>
            <strong class="serif">流年契机（今 {{ age }} 岁）</strong>
            <span class="muted" style="margin-left: 0.45rem;">{{ save.passingYearsPrompt.reason }}</span>
          </div>
          <div style="display: flex; gap: 0.4rem; flex-shrink: 0;">
            <button
              class="gold"
              style="padding: 0.22rem 0.65rem; font-size: 0.82rem;"
              :disabled="actionsLocked"
              @click="store.dispatch({ type: 'START_PASSING_YEARS', years: save.passingYearsPrompt?.suggestedYears })"
            >
              顺势度过流年（约 {{ save.passingYearsPrompt.suggestedYears }} 年）
            </button>
            <button
              style="padding: 0.22rem 0.55rem; font-size: 0.82rem;"
              :disabled="actionsLocked"
              @click="store.dispatch({ type: 'DISMISS_PASSING_YEARS_PROMPT' })"
            >
              暂且继续奔走
            </button>
          </div>
        </div>

        <LifeThread
          v-if="save.phase === 'adult' && pc.wish && !save.pendingWishChoices?.length && !save.activeTroubleCrisis"
          :save="save"
          :pack="store.eraPack.value"
          :disabled="actionsLocked"
          @command="store.dispatch"
        />
        <div class="action-buttons">
          <button
            v-for="(act, idx) in scene.actions"
            :key="act.id"
            :class="{
              danger: act.kind === 'trouble' || act.kind === 'outlaw_job',
              primary:
                act.kind === 'quest' ||
                act.kind === 'combat' ||
                act.kind === 'aftermath' ||
                act.kind === 'travel',
              gold: act.kind === 'roleplay_trait',
            }"
            :disabled="act.disabled || actionsLocked"
            :title="actionTitle(act)"
            @click="handleAction(act)"
          >
            <span v-if="idx < 6" class="kbd-idx">[{{ idx + 1 }}]</span>
            <span>{{ act.label }}</span>
            <span v-if="act.rollMode === 'advantage'" class="roll-mode-pill adv">优</span>
            <span v-else-if="act.rollMode === 'disadvantage'" class="roll-mode-pill disadv">劣</span>
            <span v-if="actionTag(act)" class="act-tag">{{ actionTag(act) }}</span>
          </button>
        </div>

        <div class="free-input-row">
          <label class="muted" style="white-space: nowrap;">其他行动：</label>
          <input
            ref="freeInputRef"
            v-model="freeInputText"
            type="text"
            :maxlength="CODEX_LIMITS.freeActionInput"
            :disabled="!canUseFreeInput"
            :placeholder="
              store.aiReady.value
                ? save.phase === 'adult'
                  ? `输入创意行动（限 ${CODEX_LIMITS.freeActionInput} 字 · ↑↓ 回溯历史 · 快捷键 F 或 /）…`
                  : '当前特殊阶段请使用上方选项。'
                : '在顶栏「AI 设置」中启用 DeepSeek 或本地千问后可输入自由行动。'
            "
            style="flex: 1;"
            @keydown="onFreeInputKeyDown"
          />
          <span v-if="freeInputText.length > 0" class="muted" style="font-size: 0.76rem; white-space: nowrap;">
            {{ freeInputText.length }}/{{ CODEX_LIMITS.freeActionInput }}
          </span>
          <button
            v-if="store.freeActionBusy.value"
            type="button"
            @click="store.cancelFreeAction()"
          >
            解析中…（取消）
          </button>
          <button
            v-else
            type="button"
            class="gold"
            :disabled="!canUseFreeInput || !freeInputText.trim()"
            @click="handleSubmitFreeInput"
          >
            尝试此举
          </button>
          <div v-if="save.lastResolvedRoll" class="last-roll">
            <span class="badge" :class="save.lastResolvedRoll.tier">
              上回掷骰
              <template v-if="save.lastResolvedRoll.d20Rolls">
                {{ save.lastResolvedRoll.rollMode === 'advantage' ? '优' : '劣' }}({{ save.lastResolvedRoll.d20Rolls[0] }},{{ save.lastResolvedRoll.d20Rolls[1] }}→{{ save.lastResolvedRoll.rawD20 }})
              </template>
              <template v-else>{{ save.lastResolvedRoll.rawD20 }}</template>
              ({{ save.lastResolvedRoll.total }}/{{ save.lastResolvedRoll.dc }})
              · {{ ROLL_TIER_LABELS[save.lastResolvedRoll.tier] }}
            </span>
          </div>
        </div>

        <div v-if="freeActionSuggestions.length > 0 && canUseFreeInput" class="suggestion-row">
          <span class="muted" style="font-size: 0.75rem;">灵感词条：</span>
          <button
            v-for="(chip, idx) in freeActionSuggestions"
            :key="idx"
            type="button"
            class="suggestion-chip"
            @click="applyFreeSuggestion(chip)"
          >
            {{ chip }}
          </button>
        </div>

        <div class="shortcut-bar muted">
          快捷键：1~6 行动 · Enter 确认 · M 地图 · C 角色 · G 关系网 · B 世界书 · L 历代 · Z 悔棋 · F 自由行动 · ? 速查
        </div>
      </section>
    </footer>

    <!-- 快捷键速查弹窗 -->
    <div v-if="showShortcutsModal" class="modal-backdrop" @click.self="showShortcutsModal = false">
      <div class="modal-card card shortcuts-modal">
        <header style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem;">
          <h3 class="serif" style="margin: 0;">键盘快捷键速查</h3>
          <button type="button" @click="showShortcutsModal = false">关闭</button>
        </header>
        <div class="shortcuts-grid">
          <div class="sc-item"><kbd>1</kbd> ~ <kbd>6</kbd><span>触发当前幕前 6 项行动</span></div>
          <div class="sc-item"><kbd>Enter</kbd><span>确认待决掷骰 / 流年继续</span></div>
          <div class="sc-item"><kbd>M</kbd><span>切换世界地图 / 局部地图</span></div>
          <div class="sc-item"><kbd>C</kbd><span>打开角色 / 背包 / 委托</span></div>
          <div class="sc-item"><kbd>G</kbd><span>打开人物关系网与谱系</span></div>
          <div class="sc-item"><kbd>B</kbd><span>打开世界书 / 特质与群体卡</span></div>
          <div class="sc-item"><kbd>L</kbd><span>打开历代生平 / 时间轴 / 存档</span></div>
          <div class="sc-item"><kbd>Z</kbd><span>悔棋回退上一步（非铁人）</span></div>
          <div class="sc-item"><kbd>S</kbd><span>跳过当前幕 AI 流式等待</span></div>
          <div class="sc-item"><kbd>F</kbd> 或 <kbd>/</kbd><span>聚焦自由行动输入框</span></div>
          <div class="sc-item"><kbd>↑</kbd> / <kbd>↓</kbd><span>自由输入框内回溯历史指令</span></div>
          <div class="sc-item"><kbd>?</kbd> / <kbd>Esc</kbd><span>开关本速查卡 / 关闭弹窗</span></div>
        </div>
        <p class="muted" style="margin: 0.75rem 0 0; font-size: 0.8rem;">
          注：当焦点位于输入框或中文输入法候选态时，所有单键快捷键自动屏蔽。
        </p>
      </div>
    </div>

    <!-- 归隐传火弹窗 -->
    <div v-if="showRetireModal" class="modal-backdrop" @click.self="showRetireModal = false">
      <div class="modal-card card shortcuts-modal">
        <header style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.65rem;">
          <h3 class="serif" style="margin: 0;">金盆洗手 · 归隐传火</h3>
          <button type="button" @click="showRetireModal = false">取消</button>
        </header>
        <p class="muted" style="margin: 0 0 0.7rem;">
          归隐后「{{ pc.name }}」并不会辞世，而是留在{{ scene.locationName }}安享晚年。后世重返此地时，仍可登门拜访这位前世传奇并请教旧艺。
        </p>
        <div v-if="retireableItems.length > 0" style="margin-bottom: 0.65rem;">
          <label style="display: block; font-size: 0.84rem; font-weight: 600; margin-bottom: 0.25rem;">
            可选：留作传火遗泽的一件物品
          </label>
          <select v-model="retireHeirloomId" style="width: 100%;">
            <option value="">暂不留存（全部随身保留）</option>
            <option v-for="item in retireableItems" :key="item.id" :value="item.id">
              {{ item.name }}（{{ item.description }}）
            </option>
          </select>
        </div>
        <div style="margin-bottom: 0.75rem;">
          <label style="display: block; font-size: 0.84rem; font-weight: 600; margin-bottom: 0.25rem;">
            留给后人的临别寄语（≤ 60 字）
          </label>
          <textarea
            v-model="retirePartingWords"
            maxlength="60"
            rows="2"
            placeholder="如：江湖路远，莫贪一时虚名；常回来看看，老夫还有几手旧艺可教。"
            style="width: 100%;"
          ></textarea>
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 0.5rem;">
          <button type="button" @click="showRetireModal = false">再闯几年</button>
          <button
            type="button"
            class="gold"
            :disabled="actionsLocked || !retireEligibility.eligible"
            @click="confirmRetire"
          >
            确认归隐传火
          </button>
        </div>
      </div>
    </div>

    <CharacterPanels
      v-if="showCharPanel"
      :save="save"
      :quests="scene.activeQuestsSummary"
      :disabled="actionsLocked"
      :ai-ready="store.aiReady.value"
      :initial-tab="charPanelInitialTab"
      @command="store.dispatch"
      @close="showCharPanel = false"
      @open-codex="showCharPanel = false; openCodex()"
      @locate-local="showCharPanel = false; mapMode = 'local'"
      @talk-npc-direct="handleDirectTalkFromGraph"
      @free-chat-direct="handleDirectFreeChatFromGraph"
      @visit-retired-direct="handleDirectVisitRetired"
      @use-item="(id) => store.dispatch({ type: 'USE_ITEM', itemId: id })"
      @pawn-item="(id) => store.dispatch({ type: 'PAWN_ITEM', itemId: id })"
      @gift-item="(itemId, npcId) => store.dispatch({ type: 'GIFT_ITEM', itemId, npcId })"
      @sell-clue="(clueId, buyerNpcId) => store.dispatch({ type: 'SELL_CLUE', clueId, buyerNpcId })"
      @submit-clue-yamen="(clueId) => store.dispatch({ type: 'SUBMIT_CLUE_YAMEN', clueId })"
      @buy-estate="(name) => store.dispatch({ type: 'BUY_ESTATE', customName: name })"
      @seal-estate-cache="(estateId, itemIds, message) => store.dispatch({ type: 'SEAL_ESTATE_CACHE', estateId, itemIds, message })"
      @open-estate-cache="(estateId) => store.dispatch({ type: 'OPEN_ESTATE_CACHE', estateId })"
    />
    <WorldCodexModal v-if="showCodexModal" @close="showCodexModal = false" />
    <LegacyAndSaveModal v-if="showLegacyModal" @close="showLegacyModal = false" />
    <NpcFreeChatDrawer
      v-if="activeFreeChatNpcId"
      :npc-id="activeFreeChatNpcId"
      @close="activeFreeChatNpcId = null"
    />
    <AiSettingsModal v-if="showAiModal" @close="showAiModal = false" />
  </div>
</template>

<style scoped>
.game-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  max-width: 1360px;
  margin: 0 auto;
  padding: 0.65rem 1rem 0.8rem;
  gap: 0.6rem;
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.45rem;
}
.top-left,
.top-right {
  display: flex;
  align-items: center;
  gap: 0.42rem;
  flex-wrap: wrap;
}
.top-right > button,
.prefs-wrap > button {
  padding: 0.34rem 0.68rem;
  font-size: 0.85rem;
}
.prefs-wrap {
  position: relative;
}
.prefs-popover {
  position: absolute;
  right: 0;
  top: calc(100% + 0.35rem);
  width: 280px;
  padding: 0.75rem 0.85rem;
  z-index: 45;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.prefs-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.84rem;
}
.prefs-row > button {
  padding: 0.22rem 0.55rem;
  font-size: 0.78rem;
}
.prefs-label {
  color: var(--ink-secondary);
  font-weight: 600;
  white-space: nowrap;
}
.seg-group {
  display: inline-flex;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  overflow: hidden;
}
.seg-group button {
  border: none;
  border-radius: 0;
  padding: 0.2rem 0.48rem;
  font-size: 0.76rem;
}
.prefs-foot {
  border-top: 1px solid var(--border);
  padding-top: 0.5rem;
}
.main-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 420px 1fr;
  grid-template-rows: minmax(0, 1fr);
  gap: 0.8rem;
}
@media (max-width: 960px) {
  .game-shell {
    height: auto;
    min-height: 100vh;
  }
  .main-grid {
    grid-template-columns: 1fr;
    grid-template-rows: auto;
  }
  .right-col {
    max-height: 55vh;
  }
}
.left-col {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  min-height: 0;
  overflow-y: auto;
}
.map-card {
  padding: 0.75rem;
}
.map-tabs {
  display: flex;
  gap: 0.45rem;
  margin-bottom: 0.55rem;
}
.char-brief {
  padding: 0.8rem 0.95rem;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.brief-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.hp-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.86rem;
}
.hp-bar {
  flex: 1;
  height: 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 999px;
  overflow: hidden;
}
.hp-fill {
  height: 100%;
  background: var(--jade);
  transition: width 0.2s;
}
.stats-row {
  display: flex;
  justify-content: space-between;
  font-size: 0.88rem;
}
.wish-line {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.86rem;
  padding-top: 0.35rem;
  border-top: 1px dashed var(--border);
}
.inline-link-btn {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.2rem;
  border: none;
  background: transparent;
  font-size: 0.84rem;
  color: var(--ink-primary);
  text-align: left;
}
.inline-link-btn:hover {
  background: var(--bg-panel);
}
.right-col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  padding: 0.85rem 1.05rem;
}
.scene-banner {
  padding-bottom: 0.65rem;
  margin-bottom: 0.55rem;
  border-bottom: 1px solid var(--border);
}
.quick-explore-strip {
  margin-top: 0.5rem;
  padding-top: 0.45rem;
  border-top: 1px dashed var(--border);
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.quick-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
}
.quick-label {
  font-size: 0.76rem;
  font-weight: 700;
  color: var(--ink-muted);
  white-space: nowrap;
}
.quick-chip {
  padding: 0.12rem 0.48rem;
  font-size: 0.76rem;
  border-radius: 999px;
}
.quick-chip.active {
  background: var(--btn-gold-bg);
  border-color: var(--gold);
  color: var(--btn-gold-text);
  font-weight: 600;
}
.quick-npc-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.22rem;
  padding: 0.12rem 0.38rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 0.76rem;
}
.mini-op {
  padding: 0.05rem 0.34rem;
  font-size: 0.72rem;
  border-radius: 4px;
}
.inner-voice-banner {
  margin: 0.15rem 0 0.45rem;
  padding: 0.28rem 0.6rem;
  border-left: 3px solid var(--slate);
  background: var(--bg-dialogue);
  color: var(--ink-secondary);
  font-size: calc(var(--reading-font-size) * 0.92);
  font-style: italic;
  border-radius: 0 5px 5px 0;
}
.reading-prose {
  font-size: var(--reading-font-size);
  line-height: var(--reading-line-height);
}
.nar-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  margin-bottom: 0.45rem;
}
.nar-filter-pills,
.nar-toolbar-right {
  display: flex;
  align-items: center;
  gap: 0.28rem;
  flex-wrap: wrap;
}
.filter-pill {
  padding: 0.14rem 0.45rem;
  font-size: 0.76rem;
  border-radius: 999px;
}
.filter-pill.active {
  background: var(--btn-primary-bg);
  color: var(--btn-primary-text);
  border-color: var(--btn-primary-bg);
}
.nar-search-input {
  width: 132px;
  padding: 0.16rem 0.45rem;
  font-size: 0.78rem;
}
.notes-drawer {
  padding: 0.5rem 0.65rem;
  margin-bottom: 0.5rem;
  background: var(--bg-warm-banner);
  border: 1px solid var(--gold);
  border-radius: 6px;
}
.nar-scroll-wrap {
  position: relative;
  flex: 1;
  min-height: 6.5rem;
  display: flex;
  flex-direction: column;
}
.narrative-scroll {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-right: 0.3rem;
}
.older-logs-bar {
  display: flex;
  justify-content: center;
  gap: 0.45rem;
  padding-bottom: 0.25rem;
}
.scroll-bottom-btn {
  position: absolute;
  right: 0.9rem;
  bottom: 0.75rem;
  padding: 0.25rem 0.65rem;
  font-size: 0.78rem;
  border-radius: 999px;
  box-shadow: var(--shadow);
  z-index: 5;
}
.nar-item {
  position: relative;
  padding: 0.4rem 1.9rem 0.4rem 0.55rem;
  border-radius: 6px;
  background: var(--bg-panel);
  white-space: pre-line;
}
.nar-item.event {
  background: var(--bg-highlight);
  border-left: 3px solid var(--gold);
}
.nar-item.dialogue {
  background: var(--bg-dialogue);
  border-left: 3px solid var(--slate);
}
.nar-item.system {
  background: transparent;
  color: var(--ink-secondary);
  font-size: 0.86rem;
}
.nar-item.starred {
  box-shadow: inset 0 0 0 1px var(--gold);
}
.star-btn {
  position: absolute;
  top: 0.28rem;
  right: 0.28rem;
  padding: 0.05rem 0.28rem;
  border: none;
  background: transparent;
  font-size: 0.88rem;
  color: var(--ink-muted);
  opacity: 0.22;
  transition: opacity 0.15s, color 0.15s;
}
.nar-item:hover .star-btn,
.star-btn.active {
  opacity: 1;
}
.star-btn.active {
  color: var(--gold);
}
.nar-date {
  font-size: 0.78rem;
  color: var(--ink-muted);
  margin-right: 0.55rem;
}
.action-dock {
  max-height: 45vh;
  overflow-y: auto;
  padding: 0.7rem 0.95rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.action-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.48rem;
}
.act-tag {
  margin-left: 0.4rem;
  font-size: 0.78rem;
  opacity: 0.82;
}
.kbd-idx {
  display: inline-block;
  margin-right: 0.32rem;
  font-size: 0.74rem;
  font-weight: 700;
  opacity: 0.75;
}
.shortcut-bar {
  font-size: 0.75rem;
  line-height: 1.3;
}
.roll-mode-pill {
  display: inline-block;
  margin-left: 0.35rem;
  padding: 0 0.32rem;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
  line-height: 1.35;
}
.roll-mode-pill.adv {
  background: var(--badge-crit-ok-bg);
  color: var(--jade);
}
.roll-mode-pill.disadv {
  background: var(--badge-crit-fail-bg);
  color: var(--crimson);
}
.free-input-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.suggestion-row {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex-wrap: wrap;
}
.suggestion-chip {
  padding: 0.14rem 0.52rem;
  font-size: 0.76rem;
  border-radius: 999px;
  border-style: dashed;
  background: var(--bg-panel);
  color: var(--ink-secondary);
}
.passing-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  background: var(--bg-warm-banner);
  border-color: var(--gold);
}
.passing-prompt-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.45rem 0.65rem;
  background: var(--bg-warm-banner);
  border: 1px dashed var(--gold);
  border-radius: 6px;
  font-size: 0.84rem;
}
.ai-notice {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.75rem;
  background: var(--bg-highlight);
  border: 1px solid var(--gold);
  border-radius: 6px;
  font-size: 0.85rem;
  color: var(--btn-gold-text);
}
.stream-cursor {
  display: inline-block;
  color: var(--gold);
  margin-left: 2px;
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: var(--modal-backdrop);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  z-index: 60;
}
.shortcuts-modal {
  width: min(560px, 95vw);
}
.shortcuts-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem 0.8rem;
  font-size: 0.84rem;
}
@media (max-width: 540px) {
  .shortcuts-grid {
    grid-template-columns: 1fr;
  }
}
.sc-item {
  display: flex;
  align-items: center;
  gap: 0.45rem;
}
.sc-item kbd {
  display: inline-block;
  padding: 0.1rem 0.42rem;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-panel);
  font-family: monospace;
  font-size: 0.78rem;
  font-weight: 700;
  min-width: 1.5rem;
  text-align: center;
}
</style>
