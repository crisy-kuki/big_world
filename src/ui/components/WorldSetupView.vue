<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  assistWorldBibleWithAi,
  generateWorldDraftWithAi,
  WORLD_DRAFT_SEED_LIMIT,
  type GeneratedWorldDraft,
} from '@/ai/worldAndNpcAi';
import type {
  WorldBibleChatTurn,
  WorldBibleFormPatch,
  WorldBibleFormSnapshot,
} from '@/ai/worldBibleChat';
import {
  exportWorldBlueprintJson,
  parseWorldBlueprintJson,
  suggestTraitsForGroupName,
} from '@/engine/codexEngine';
import {
  BUILTIN_ERA_LIST,
  getEraPackDefaultSupernatural,
} from '@/data/eraRegistry';
import {
  CODEX_LIMITS,
  NARRATIVE_SCALE_OPTIONS,
  SOCIAL_CLASS_LABELS,
  TABOO_PRESET_TAGS,
} from '@/engine/constants';
import { previewWorldMap } from '@/engine/worldGen';
import { ALL_SAVE_SLOTS, lastPlayedSlotId } from '@/ui/prefs/uiPrefs';
import { useGameStore } from '@/ui/store/useGameStore';
import type { SocialClass } from '@/types/character';
import type { EraPack } from '@/types/era';
import type {
  ChaosLevel,
  InitialGroupInput,
  KeyNpcInput,
  NarrativeScale,
  TraitCardInput,
} from '@/types/world';

const AiSettingsModal = defineAsyncComponent(() => import('@/ui/components/AiSettingsModal.vue'));
const EraPackWorkshopModal = defineAsyncComponent(
  () => import('@/ui/components/EraPackWorkshopModal.vue'),
);
const WorldBibleChatDrawer = defineAsyncComponent(
  () => import('@/ui/components/WorldBibleChatDrawer.vue'),
);

const store = useGameStore();
const emit = defineEmits<{worlds: [pack?:EraPack]}>();
const showAiModal = ref(false);
const showEraWorkshop = ref(false);
const locationCount = ref<number>(9);
const startLocationId = ref<string>('');
const startAsAdult = ref<boolean>(false);

const slotsReady = ref(false);
const upgradingSlots = ref(false);
const selectedSlot = ref(ALL_SAVE_SLOTS[0]);
const occupied = computed(() => new Map(store.slots.value.map((slot) => [slot.slotId, slot])));
const freeSlot = computed(() => ALL_SAVE_SLOTS.find((id) => !occupied.value.has(id)));
const selectedWorld = computed(() => occupied.value.get(selectedSlot.value));
const slotOptions = computed(() => ALL_SAVE_SLOTS.map((id, i) => {
  const existing = occupied.value.get(id);
  return { id, label: `槽位 ${i + 1} · ${existing ? store.slotLabel(existing) : '空槽位'}` };
}));
watch(occupied, () => {
  selectedSlot.value = freeSlot.value ?? ALL_SAVE_SLOTS[0];
});
const lastPlayedSlotMeta = computed(() =>
  lastPlayedSlotId.value
    ? (store.slots.value.find((s) => s.slotId === lastPlayedSlotId.value) ?? null)
    : null,
);
const selectedPresetId = ref(store.eraPack.value.presets[0]?.id ?? 'stable_county');
const chaos = ref<ChaosLevel>(store.eraPack.value.presets[0]?.defaultChaos ?? 'peaceful');
const supernatural = ref<'none' | 'low'>(getEraPackDefaultSupernatural(store.eraPack.value.id));
const ironman = ref<boolean>(false);
const eraPackTip = ref('');
const eraPackTipKind = ref<'ok' | 'error'>('ok');
const seed = ref(`dashishu-${Math.floor(Math.random() * 90000 + 10000)}`);

const showCustom = ref(false);
const premise = ref('');
const longBackground = ref('');
const dynastyName = ref('');
const factions = ref('');
const customs = ref('');
const collectiveEthos = ref('');
const initialGroups = ref<InitialGroupInput[]>([]);
const addingGroup = ref(false);
const grpName = ref('');
const grpTraitsText = ref('');
const grpDesc = ref('');
const grpAttitude = ref('');
const grpLocHint = ref<'city' | 'town' | 'village' | 'all'>('all');
const toneOverride = ref('');
const centralConflict = ref('');
const narrativeScale = ref<NarrativeScale | ''>('');
const narrativeTaboos = ref('');
const scaleKeys: NarrativeScale[] = ['restrained', 'earthy', 'grim'];
const rumor1 = ref('');
const rumor2 = ref('');
const keyNpcs = ref<KeyNpcInput[]>([]);
// World-wide trait definitions carried in by an imported template
const traitCards = ref<TraitCardInput[]>([]);
const blueprintTip = ref('');

// AI one-sentence world draft generator state
const draftSeedPrompt = ref('');
const draftFillEmptyOnly = ref(false);
const draftGenerating = ref(false);
const draftStatusKind = ref<'none' | 'ok' | 'error' | 'info'>('none');
const draftStatusText = ref('');
const draftSeedExamples: readonly string[] = [
  '大旱三年的运河盐城，漕帮与新任寒门知州暗斗',
  '边关停战后的旧驿镇，逃兵与胡商暗藏旧朝秘账',
  '秋闱前夜的江南书院镇，科场舞弊与世家旧怨交织',
];

interface DraftFormSnapshot {
  chaos: ChaosLevel;
  supernatural: 'none' | 'low';
  showCustom: boolean;
  premise: string;
  longBackground: string;
  dynastyName: string;
  factions: string;
  customs: string;
  collectiveEthos: string;
  initialGroups: InitialGroupInput[];
  toneOverride: string;
  centralConflict: string;
  narrativeScale: NarrativeScale | '';
  narrativeTaboos: string;
  rumor1: string;
  rumor2: string;
  keyNpcs: KeyNpcInput[];
  traitCards: TraitCardInput[];
}

const draftUndoSnapshot = ref<DraftFormSnapshot | null>(null);
let draftAbortCtrl: AbortController | null = null;
let draftReqSeq = 0;

function captureDraftSnapshot(): DraftFormSnapshot {
  return {
    chaos: chaos.value,
    supernatural: supernatural.value,
    showCustom: showCustom.value,
    premise: premise.value,
    longBackground: longBackground.value,
    dynastyName: dynastyName.value,
    factions: factions.value,
    customs: customs.value,
    collectiveEthos: collectiveEthos.value,
    initialGroups: initialGroups.value.map((g) => ({
      ...g,
      sharedTraits: [...g.sharedTraits],
    })),
    toneOverride: toneOverride.value,
    centralConflict: centralConflict.value,
    narrativeScale: narrativeScale.value,
    narrativeTaboos: narrativeTaboos.value,
    rumor1: rumor1.value,
    rumor2: rumor2.value,
    keyNpcs: keyNpcs.value.map((k) => ({
      ...k,
      traits: [...k.traits],
      traitCards: k.traitCards ? k.traitCards.map((tc) => ({ ...tc })) : undefined,
    })),
    traitCards: traitCards.value.map((tc) => ({ ...tc })),
  };
}

function applyGeneratedDraft(draft: GeneratedWorldDraft, fillEmptyOnly: boolean) {
  const pickText = (cur: string, next: string) => (fillEmptyOnly && cur.trim() ? cur : next);

  if (!fillEmptyOnly) {
    chaos.value = draft.recommendedChaos;
    supernatural.value = draft.recommendedSupernatural;
    narrativeScale.value = draft.recommendedScale;
    traitCards.value = [];
  } else if (!narrativeScale.value) {
    narrativeScale.value = draft.recommendedScale;
  }

  dynastyName.value = pickText(dynastyName.value, draft.dynastyName);
  premise.value = pickText(premise.value, draft.premise);
  longBackground.value = pickText(longBackground.value, draft.longBackground);
  customs.value = pickText(customs.value, draft.customs);
  collectiveEthos.value = pickText(collectiveEthos.value, draft.collectiveEthos);
  centralConflict.value = pickText(centralConflict.value, draft.centralConflict);
  toneOverride.value = pickText(toneOverride.value, draft.toneOverride);

  if (!fillEmptyOnly || initialGroups.value.length === 0) {
    initialGroups.value = draft.initialGroups.map((g) => ({
      ...g,
      sharedTraits: [...g.sharedTraits],
    }));
  }
  const groupNamesText = initialGroups.value.map((g) => g.name).join('、');
  factions.value = pickText(factions.value, groupNamesText);

  if (!fillEmptyOnly || keyNpcs.value.length === 0) {
    keyNpcs.value = draft.keyNpcs.map((k) => ({
      ...k,
      traits: [...k.traits],
    }));
  }

  if (!fillEmptyOnly) {
    rumor1.value = draft.rumors[0] ?? '';
    rumor2.value = draft.rumors[1] ?? '';
  } else {
    const existingRumors = new Set([rumor1.value.trim(), rumor2.value.trim()].filter(Boolean));
    const unusedRumors = draft.rumors.filter((r) => r.trim() && !existingRumors.has(r.trim()));
    if (!rumor1.value.trim() && unusedRumors.length > 0) {
      rumor1.value = unusedRumors.shift()!;
    }
    if (!rumor2.value.trim() && unusedRumors.length > 0) {
      rumor2.value = unusedRumors.shift()!;
    }
  }

  addingGroup.value = false;
  addingKeyNpc.value = false;
  showCustom.value = true;
}

function cancelWorldDraft(silent = false) {
  draftReqSeq++;
  if (draftAbortCtrl) {
    draftAbortCtrl.abort();
    draftAbortCtrl = null;
  }
  if (draftGenerating.value) {
    draftGenerating.value = false;
    if (!silent) {
      draftStatusKind.value = 'info';
      draftStatusText.value = '已取消本次世界观草稿生成。';
    }
  }
  cancelBgExpand(silent);
}

const bgExpanding = ref(false);
let bgExpandReqSeq = 0;
let bgExpandAbortCtrl: AbortController | null = null;

function cancelBgExpand(silent = false) {
  bgExpandReqSeq++;
  if (bgExpandAbortCtrl) {
    bgExpandAbortCtrl.abort();
    bgExpandAbortCtrl = null;
  }
  if (bgExpanding.value) {
    bgExpanding.value = false;
    if (!silent) {
      draftStatusKind.value = 'info';
      draftStatusText.value = '已取消长背景扩写。';
    }
  }
}

function buildSeedFromBibleForm(): string {
  const parts: string[] = [];
  if (premise.value.trim()) parts.push(premise.value.trim());
  if (dynastyName.value.trim()) parts.push(`朝代：${dynastyName.value.trim()}`);
  if (factions.value.trim()) parts.push(`势力：${factions.value.trim()}`);
  if (centralConflict.value.trim()) parts.push(`矛盾：${centralConflict.value.trim()}`);
  if (customs.value.trim()) parts.push(`风貌：${customs.value.trim()}`);
  if (parts.length === 0 && longBackground.value.trim()) {
    parts.push(longBackground.value.trim().slice(0, WORLD_DRAFT_SEED_LIMIT));
  }
  if (parts.length === 0 && draftSeedPrompt.value.trim()) {
    return draftSeedPrompt.value.trim().slice(0, WORLD_DRAFT_SEED_LIMIT);
  }
  if (parts.length === 0) {
    const preset = store.eraPack.value.presets.find((p) => p.id === selectedPresetId.value);
    if (preset) {
      return `${preset.dynastyName}${preset.regionName}：${preset.tagline}（势力：${preset.factions.join('、')}）`.slice(
        0,
        WORLD_DRAFT_SEED_LIMIT,
      );
    }
    return `${store.eraPack.value.name}：${store.eraPack.value.description}`.slice(
      0,
      WORLD_DRAFT_SEED_LIMIT,
    );
  }
  return parts.join('；').slice(0, WORLD_DRAFT_SEED_LIMIT);
}

async function handleAssistFullBibleFromForm() {
  if (draftGenerating.value) {
    cancelWorldDraft();
    return;
  }
  if (!store.aiReady.value || store.busy.value) return;
  const derivedSeed = buildSeedFromBibleForm();
  if (!draftSeedPrompt.value.trim()) {
    draftSeedPrompt.value = derivedSeed;
  }
  await handleGenerateWorldDraft(derivedSeed);
}

async function handleExpandLongBackground() {
  if (bgExpanding.value) {
    cancelBgExpand();
    return;
  }
  if (!store.aiReady.value || store.busy.value) return;

  const mySeq = ++bgExpandReqSeq;
  const ctrl = new AbortController();
  bgExpandAbortCtrl = ctrl;
  bgExpanding.value = true;
  draftStatusKind.value = 'info';
  draftStatusText.value = '正在请 AI 结合已填设定撰写 / 扩写社会长背景…';

  try {
    const preset = store.eraPack.value.presets.find((p) => p.id === selectedPresetId.value);
    const res = await assistWorldBibleWithAi(
      {
        mode: 'expand_background',
        pack: store.eraPack.value,
        chaos: chaos.value,
        supernatural: supernatural.value,
        existing: {
          dynastyName: dynastyName.value.trim() || preset?.dynastyName,
          premise: premise.value.trim() || draftSeedPrompt.value.trim() || preset?.tagline,
          longBackground: longBackground.value.trim() || undefined,
          factions:
            factions.value.trim() ||
            initialGroups.value.map((g) => g.name).join('、') ||
            preset?.factions.join('、'),
          customs: customs.value.trim() || preset?.customs,
          collectiveEthos: collectiveEthos.value.trim() || undefined,
          centralConflict: centralConflict.value.trim() || undefined,
          toneOverride: toneOverride.value.trim() || undefined,
          narrativeTaboos: narrativeTaboos.value.trim() || undefined,
        },
      },
      store.aiConfig.value,
      { signal: ctrl.signal },
    );

    if (mySeq !== bgExpandReqSeq || ctrl.signal.aborted || res.cancelled) return;
    if (res.usedFallback || !res.patch) {
      draftStatusKind.value = 'error';
      draftStatusText.value = res.fallbackReason ?? 'AI 扩写长背景失败，请稍后重试。';
      return;
    }

    draftUndoSnapshot.value = captureDraftSnapshot();
    longBackground.value = res.patch.longBackground;
    draftStatusKind.value = 'ok';
    draftStatusText.value = '已由 AI 扩写「社会长背景设定」，你可继续自由修改或点击撤销。';
  } catch (err) {
    if (mySeq !== bgExpandReqSeq || ctrl.signal.aborted) return;
    draftStatusKind.value = 'error';
    draftStatusText.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (mySeq === bgExpandReqSeq) {
      bgExpanding.value = false;
      if (bgExpandAbortCtrl === ctrl) {
        bgExpandAbortCtrl = null;
      }
    }
  }
}

async function handleGenerateWorldDraft(overrideSeed?: string) {
  if (draftGenerating.value) {
    cancelWorldDraft();
    return;
  }
  if (!store.aiReady.value || store.busy.value) return;
  const seedText = (overrideSeed ?? draftSeedPrompt.value).trim();
  if (!seedText) {
    draftStatusKind.value = 'error';
    draftStatusText.value = '请先输入一句话世界观构想，或点击下方灵感示例。';
    return;
  }

  const mySeq = ++draftReqSeq;
  const ctrl = new AbortController();
  draftAbortCtrl = ctrl;
  draftGenerating.value = true;
  draftStatusKind.value = 'info';
  draftStatusText.value = '正在请 AI 构思朝代、背景、特色群体与关键人物…';

  try {
    const res = await generateWorldDraftWithAi(
      {
        seedPrompt: seedText,
        pack: store.eraPack.value,
        preferredChaos: chaos.value,
        preferredSupernatural: supernatural.value,
        preferredScale: narrativeScale.value || undefined,
      },
      store.aiConfig.value,
      { signal: ctrl.signal },
    );

    if (mySeq !== draftReqSeq || ctrl.signal.aborted || res.cancelled) {
      return;
    }

    if (res.usedFallback || !res.draft) {
      draftStatusKind.value = 'error';
      draftStatusText.value = res.fallbackReason ?? 'AI 生成世界观草稿失败，请稍后重试。';
      return;
    }

    draftUndoSnapshot.value = captureDraftSnapshot();
    applyGeneratedDraft(res.draft, draftFillEmptyOnly.value);
    draftStatusKind.value = 'ok';
    draftStatusText.value =
      '已生成世界观草稿，以下所有内容均可自由修改，亦可导出为模板复用。';
  } catch (err) {
    if (mySeq !== draftReqSeq || ctrl.signal.aborted) return;
    draftStatusKind.value = 'error';
    draftStatusText.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (mySeq === draftReqSeq) {
      draftGenerating.value = false;
      if (draftAbortCtrl === ctrl) {
        draftAbortCtrl = null;
      }
    }
  }
}

const showBibleChat = ref(false);
const bibleChatTurns = ref<WorldBibleChatTurn[]>([]);

const currentBibleFormSnapshot = computed<WorldBibleFormSnapshot>(() => ({
  chaos: chaos.value,
  supernatural: supernatural.value,
  premise: premise.value,
  longBackground: longBackground.value,
  dynastyName: dynastyName.value,
  factions: factions.value,
  customs: customs.value,
  collectiveEthos: collectiveEthos.value,
  toneOverride: toneOverride.value,
  centralConflict: centralConflict.value,
  narrativeScale: narrativeScale.value,
  narrativeTaboos: narrativeTaboos.value,
  initialGroups: initialGroups.value,
  keyNpcs: keyNpcs.value,
  rumors: [rumor1.value, rumor2.value].filter((r) => r.trim().length > 0),
}));

function handleApplyBibleChatPatch(patch: WorldBibleFormPatch, fillEmptyOnly: boolean) {
  draftUndoSnapshot.value = captureDraftSnapshot();
  const pickText = (cur: string, next: string | undefined) => {
    if (!next) return cur;
    return fillEmptyOnly && cur.trim() ? cur : next;
  };

  if (!fillEmptyOnly) {
    if (patch.recommendedChaos) chaos.value = patch.recommendedChaos;
    if (patch.recommendedSupernatural) supernatural.value = patch.recommendedSupernatural;
    if (patch.recommendedScale) narrativeScale.value = patch.recommendedScale;
  } else if (!narrativeScale.value && patch.recommendedScale) {
    narrativeScale.value = patch.recommendedScale;
  }

  dynastyName.value = pickText(dynastyName.value, patch.dynastyName);
  premise.value = pickText(premise.value, patch.premise);
  longBackground.value = pickText(longBackground.value, patch.longBackground);
  customs.value = pickText(customs.value, patch.customs);
  collectiveEthos.value = pickText(collectiveEthos.value, patch.collectiveEthos);
  centralConflict.value = pickText(centralConflict.value, patch.centralConflict);
  toneOverride.value = pickText(toneOverride.value, patch.toneOverride);
  narrativeTaboos.value = pickText(narrativeTaboos.value, patch.narrativeTaboos);

  if (patch.initialGroups && patch.initialGroups.length > 0 && (!fillEmptyOnly || initialGroups.value.length === 0)) {
    initialGroups.value = patch.initialGroups.map((g) => ({
      ...g,
      sharedTraits: [...g.sharedTraits],
    }));
    const namesText = initialGroups.value.map((g) => g.name).join('、');
    factions.value = pickText(factions.value, namesText);
  }
  if (patch.keyNpcs && patch.keyNpcs.length > 0 && (!fillEmptyOnly || keyNpcs.value.length === 0)) {
    keyNpcs.value = patch.keyNpcs.map((k) => ({
      ...k,
      traits: [...k.traits],
    }));
  }
  if (patch.rumors && patch.rumors.length > 0) {
    if (!fillEmptyOnly) {
      rumor1.value = patch.rumors[0] ?? rumor1.value;
      if (patch.rumors[1]) rumor2.value = patch.rumors[1];
    } else {
      const existing = new Set([rumor1.value.trim(), rumor2.value.trim()].filter(Boolean));
      const unused = patch.rumors.filter((r) => r.trim() && !existing.has(r.trim()));
      if (!rumor1.value.trim() && unused.length > 0) rumor1.value = unused.shift()!;
      if (!rumor2.value.trim() && unused.length > 0) rumor2.value = unused.shift()!;
    }
  }

  addingGroup.value = false;
  addingKeyNpc.value = false;
  showCustom.value = true;
  showBibleChat.value = false;
  draftStatusKind.value = 'ok';
  draftStatusText.value = '已按你与 AI 商定的方案自动填入「世界书与故事设定」，仍可自由修改或一键撤销。';
}

function handleUndoWorldDraft() {
  const snap = draftUndoSnapshot.value;
  if (!snap) return;
  chaos.value = snap.chaos;
  supernatural.value = snap.supernatural;
  showCustom.value = snap.showCustom;
  premise.value = snap.premise;
  longBackground.value = snap.longBackground;
  dynastyName.value = snap.dynastyName;
  factions.value = snap.factions;
  customs.value = snap.customs;
  collectiveEthos.value = snap.collectiveEthos;
  initialGroups.value = snap.initialGroups;
  toneOverride.value = snap.toneOverride;
  centralConflict.value = snap.centralConflict;
  narrativeScale.value = snap.narrativeScale;
  narrativeTaboos.value = snap.narrativeTaboos;
  rumor1.value = snap.rumor1;
  rumor2.value = snap.rumor2;
  keyNpcs.value = snap.keyNpcs;
  traitCards.value = snap.traitCards;
  draftUndoSnapshot.value = null;
  draftStatusKind.value = 'info';
  draftStatusText.value = '已撤销本次 AI 生成，恢复原有表单内容。';
}

watch(
  () => store.aiReady.value,
  (ready) => {
    if (!ready) cancelWorldDraft(true);
  },
);

onUnmounted(() => {
  cancelWorldDraft(true);
});
// The same limits a setting template is held to on import, so a setup built here can always be exported
const formLimits = {
  longBackground: CODEX_LIMITS.longBackground,
  collectiveEthos: CODEX_LIMITS.collectiveEthos,
  toneOverride: CODEX_LIMITS.toneOverride,
  centralConflict: CODEX_LIMITS.centralConflict,
  narrativeTaboos: CODEX_LIMITS.narrativeTaboos,
  groupName: CODEX_LIMITS.groupName,
  groupDescription: CODEX_LIMITS.groupDescription,
  groupAttitudeNote: CODEX_LIMITS.groupAttitudeNote,
  keyNpcName: 20,
  keyNpcOccupation: 20,
  keyNpcAppearance: 80,
  keyNpcGoal: 80,
  keyNpcSecret: 100,
};

function hasTabooTag(tag: string): boolean {
  return narrativeTaboos.value.includes(tag);
}

function toggleTabooTag(tag: string) {
  const parts = narrativeTaboos.value
    .split(/[；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const idx = parts.indexOf(tag);
  if (idx !== -1) {
    parts.splice(idx, 1);
  } else {
    parts.push(tag);
  }
  narrativeTaboos.value = parts.join('；').slice(0, formLimits.narrativeTaboos);
}

// Inline form for adding a key NPC
const addingKeyNpc = ref(false);
const knName = ref('');
const knGender = ref<'male' | 'female'>('male');
const knAge = ref(34);
const knClass = ref<SocialClass>('gentry');
const knOccupation = ref('');
const knLocationHint = ref<'city' | 'town' | 'village'>('city');
const knGroupName = ref('');
const knAppearance = ref('');
const knTraitsText = ref('');
const knGoal = ref('');
const knSecret = ref('');

const socialClassOptions: SocialClass[] = [
  'destitute',
  'peasant',
  'artisan',
  'scholar',
  'merchant',
  'gentry',
];

onMounted(async () => {
  try {
    await store.refreshSlots(() => { upgradingSlots.value = true; });
    slotsReady.value = true;
  } catch {
    store.errorMessage.value = '无法读取本地存档，请检查浏览器存储权限后刷新页面。';
  }
});

function selectPreset(presetId: string) {
  selectedPresetId.value = presetId;
  const preset = store.eraPack.value.presets.find((p) => p.id === presetId);
  if (preset) {
    chaos.value = preset.defaultChaos;
  }
}

function randomizeSeed() {
  seed.value = `dashishu-${Math.floor(Math.random() * 900000 + 100000)}`;
}

function splitList(text: string): string[] {
  return text
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function seedGroupsFromPreset() {
  const preset = store.eraPack.value.presets.find((p) => p.id === selectedPresetId.value);
  if (!preset) return;
  const existingNames = new Set(initialGroups.value.map((g) => g.name));
  const locHints: Array<'city' | 'town' | 'village'> = ['city', 'town', 'village'];
  preset.factions.forEach((fac, idx) => {
    if (existingNames.has(fac)) return;
    initialGroups.value.push({
      name: fac,
      sharedTraits: suggestTraitsForGroupName(fac),
      locationHint: locHints[idx % locHints.length],
    });
  });
}

function addInitialGroupItem() {
  const name = grpName.value.trim().slice(0, CODEX_LIMITS.groupName);
  if (!name) return;
  if (initialGroups.value.some((g) => g.name === name)) return;
  const traits = Array.from(
    new Set(
      splitList(grpTraitsText.value)
        .map((t) => t.slice(0, CODEX_LIMITS.groupTraitLength))
        .filter(Boolean),
    ),
  ).slice(0, CODEX_LIMITS.groupTraitCount);
  initialGroups.value.push({
    name,
    sharedTraits: traits.length > 0 ? traits : suggestTraitsForGroupName(name),
    description: grpDesc.value.trim().slice(0, CODEX_LIMITS.groupDescription) || undefined,
    attitudeNote: grpAttitude.value.trim().slice(0, CODEX_LIMITS.groupAttitudeNote) || undefined,
    locationHint: grpLocHint.value,
  });
  grpName.value = '';
  grpTraitsText.value = '';
  grpDesc.value = '';
  grpAttitude.value = '';
  grpLocHint.value = 'all';
  addingGroup.value = false;
}

function removeInitialGroupItem(index: number) {
  initialGroups.value.splice(index, 1);
}

function addKeyNpcItem() {
  if (keyNpcs.value.length >= CODEX_LIMITS.blueprintKeyNpcs) return;
  const name = knName.value.trim().slice(0, formLimits.keyNpcName);
  if (!name) return;
  const rawAge = Number(knAge.value);
  const roundedAge = Number.isFinite(rawAge) ? Math.round(rawAge) : 30;
  const traits = Array.from(
    new Set(
      splitList(knTraitsText.value)
        .map((t) => t.slice(0, CODEX_LIMITS.traitName))
        .filter(Boolean),
    ),
  ).slice(0, 4);
  keyNpcs.value.push({
    name,
    gender: knGender.value,
    age: Math.max(14, Math.min(85, roundedAge)),
    socialClass: knClass.value,
    occupation: knOccupation.value.trim().slice(0, formLimits.keyNpcOccupation) || '地方要人',
    locationHint: knLocationHint.value,
    groupName: knGroupName.value.trim().slice(0, CODEX_LIMITS.groupName) || undefined,
    appearance: knAppearance.value.trim().slice(0, formLimits.keyNpcAppearance) || '眉目深沉，举止稳重。',
    traits,
    goal: knGoal.value.trim().slice(0, formLimits.keyNpcGoal) || '借乱局稳住基业。',
    secret: knSecret.value.trim().slice(0, formLimits.keyNpcSecret) || '暗藏一桩不为人知的旧事。',
  });
  knName.value = '';
  knOccupation.value = '';
  knGroupName.value = '';
  knAppearance.value = '';
  knTraitsText.value = '';
  knGoal.value = '';
  knSecret.value = '';
  addingKeyNpc.value = false;
}

function removeKeyNpcItem(index: number) {
  keyNpcs.value.splice(index, 1);
}

function removeTraitCardItem(index: number) {
  traitCards.value.splice(index, 1);
}

function buildCustomPayload() {
  const rumors = [rumor1.value.trim(), rumor2.value.trim()].filter(Boolean);
  const hasCustom =
    premise.value.trim() ||
    longBackground.value.trim() ||
    dynastyName.value.trim() ||
    factions.value.trim() ||
    customs.value.trim() ||
    collectiveEthos.value.trim() ||
    initialGroups.value.length > 0 ||
    toneOverride.value.trim() ||
    centralConflict.value.trim() ||
    narrativeScale.value ||
    narrativeTaboos.value.trim() ||
    keyNpcs.value.length > 0 ||
    traitCards.value.length > 0 ||
    rumors.length > 0;

  if (!hasCustom) return undefined;

  return {
    premise: premise.value.trim(),
    longBackground: longBackground.value.trim().slice(0, formLimits.longBackground) || undefined,
    dynastyName: dynastyName.value.trim() || undefined,
    factions: factions.value.trim() || undefined,
    customs: customs.value.trim() || undefined,
    collectiveEthos: collectiveEthos.value.trim().slice(0, formLimits.collectiveEthos) || undefined,
    initialGroups: initialGroups.value.length > 0 ? [...initialGroups.value] : undefined,
    toneOverride: toneOverride.value.trim().slice(0, formLimits.toneOverride) || undefined,
    centralConflict: centralConflict.value.trim().slice(0, formLimits.centralConflict) || undefined,
    narrativeScale: narrativeScale.value || undefined,
    narrativeTaboos: narrativeTaboos.value.trim().slice(0, formLimits.narrativeTaboos) || undefined,
    keyNpcs: keyNpcs.value.length > 0 ? [...keyNpcs.value] : undefined,
    traitCards: traitCards.value.length > 0 ? [...traitCards.value] : undefined,
    rumors: rumors.length > 0 ? rumors : undefined,
  };
}

function handleExportBlueprint() {
  const payload = {
    ...(buildCustomPayload() ?? { premise: '' }),
    chaos: chaos.value,
    supernatural: supernatural.value,
  };
  const json = exportWorldBlueprintJson(payload);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dashishu-world-blueprint.json`;
  a.click();
  URL.revokeObjectURL(url);
  blueprintTip.value = '已导出世界设定模板 JSON。';
}

async function handleImportBlueprint(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  cancelWorldDraft(true);
  try {
    const parsed = parseWorldBlueprintJson(await file.text());
    if (parsed.chaos) chaos.value = parsed.chaos;
    if (parsed.supernatural) supernatural.value = parsed.supernatural;
    premise.value = parsed.premise ?? '';
    longBackground.value = parsed.longBackground ?? '';
    dynastyName.value = parsed.dynastyName ?? '';
    factions.value = parsed.factions ?? '';
    customs.value = parsed.customs ?? '';
    collectiveEthos.value = parsed.collectiveEthos ?? '';
    initialGroups.value = parsed.initialGroups ? [...parsed.initialGroups] : [];
    toneOverride.value = parsed.toneOverride ?? '';
    centralConflict.value = parsed.centralConflict ?? '';
    narrativeScale.value = parsed.narrativeScale ?? '';
    narrativeTaboos.value = parsed.narrativeTaboos ?? '';
    keyNpcs.value = parsed.keyNpcs ? [...parsed.keyNpcs] : [];
    traitCards.value = parsed.traitCards ? [...parsed.traitCards] : [];
    rumor1.value = parsed.rumors?.[0] ?? '';
    rumor2.value = parsed.rumors?.[1] ?? '';
    addingGroup.value = false;
    addingKeyNpc.value = false;
    draftUndoSnapshot.value = null;
    draftStatusKind.value = 'none';
    draftStatusText.value = '';
    showCustom.value = true;
    blueprintTip.value = '已成功导入世界设定模板！';
  } catch (err) {
    blueprintTip.value = err instanceof Error ? err.message : String(err);
  } finally {
    input.value = '';
  }
}

async function handleImportEraPack(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  cancelWorldDraft(true);
  try {
    const res = store.importCustomEraPackJson(await file.text());
    if (!res.ok || !res.pack) {
      eraPackTipKind.value = 'error';
      eraPackTip.value = res.error ?? '时代包导入失败。';
      return;
    }
    const firstPreset = res.pack.presets[0];
    if (firstPreset) {
      selectedPresetId.value = firstPreset.id;
      chaos.value = firstPreset.defaultChaos;
    }
    eraPackTipKind.value = 'ok';
    eraPackTip.value = `已载入自定义时代包「${res.pack.name}」（${res.pack.presets.length} 个背景、${res.pack.questArchetypes.length} 类委托、${res.pack.worldEvents.length} 条世界事件）。`;
  } finally {
    input.value = '';
  }
}

function handleResetEraPack() {
  cancelWorldDraft(true);
  store.resetDefaultEraPack();
  const firstPreset = store.eraPack.value.presets[0];
  if (firstPreset) {
    selectedPresetId.value = firstPreset.id;
    chaos.value = firstPreset.defaultChaos;
  }
  supernatural.value = getEraPackDefaultSupernatural(store.eraPack.value.id);
  eraPackTipKind.value = 'ok';
  eraPackTip.value = `已切回内置默认时代包「${store.eraPack.value.name}」。`;
}

function handleSelectBuiltinEra(eraId: string) {
  if (!eraId || eraId === '__custom__') return;
  cancelWorldDraft(true);
  const loaded = store.selectBuiltinEraPack(eraId);
  const firstPreset = loaded.presets[0];
  if (firstPreset) {
    selectedPresetId.value = firstPreset.id;
    chaos.value = firstPreset.defaultChaos;
  }
  supernatural.value = getEraPackDefaultSupernatural(loaded.id);
  eraPackTipKind.value = 'ok';
  eraPackTip.value = `已切换官方时代包「${loaded.name}」（${loaded.presets.length} 个背景、${loaded.questArchetypes.length} 类委托）。`;
}

function handleApplyWorkshopPack(pack: EraPack) {
  cancelWorldDraft(true);
  store.setEraPack(pack, true);
  const firstPreset = pack.presets[0];
  if (firstPreset) {
    selectedPresetId.value = firstPreset.id;
    chaos.value = firstPreset.defaultChaos;
  }
  eraPackTipKind.value = 'ok';
  eraPackTip.value = `已启用自制时代包「${pack.name}」（可直接开启新世界）。`;
}

const mapPreview = computed(() =>
  previewWorldMap(
    {
      seed: seed.value.trim() || 'default-seed',
      eraId: store.eraPack.value.id,
      presetId: selectedPresetId.value,
      chaos: chaos.value,
      supernatural: supernatural.value,
      locationCount: Math.max(5, Math.floor(Number(locationCount.value) || 9)),
      customBackground: dynastyName.value.trim() ? { premise: premise.value, dynastyName: dynastyName.value } : undefined,
    },
    store.eraPack.value,
  ),
);

const previewLocById = computed(
  () => new Map(mapPreview.value.map.locations.map((l) => [l.id, l])),
);

watch(
  () => mapPreview.value.map.locations.map((l) => l.id).join(','),
  () => {
    if (startLocationId.value && !previewLocById.value.has(startLocationId.value)) {
      startLocationId.value = '';
    }
  },
);

async function handleCreate(quick = false) {
  if (!slotsReady.value) return;
  cancelWorldDraft(true);
  await store.startNewWorld(selectedSlot.value, {
    seed: seed.value.trim() || 'default-seed',
    eraId: store.eraPack.value.id,
    presetId: selectedPresetId.value,
    chaos: chaos.value,
    supernatural: supernatural.value,
    ironman: ironman.value,
    locationCount: Math.max(5, Math.floor(Number(locationCount.value) || 9)),
    startLocationId: startLocationId.value || undefined,
    startAsAdult: quick || startAsAdult.value,
    customBackground: buildCustomPayload(),
  });
}

async function handleImportFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const target = selectedSlot.value;
  try {
    const text = await file.text();
    await store.importSaveIntoSlot(target, text);
  } catch {
    store.errorMessage.value = '无法读取存档文件，请检查文件后重试。';
  } finally {
    input.value = '';
  }
}
</script>

<template>
  <div class="setup-page">
    <header class="setup-header">
      <h1 class="serif">大世书</h1>
      <p class="muted">单机文字跑团 · 持久世界与代际留痕（支持 DeepSeek / 本地千问与离线模板）</p>
      <div style="margin-top: 0.6rem; display: flex; justify-content: center; gap: 0.6rem; align-items: center;">
        <span class="badge" :class="store.aiReady.value ? 'crit_success' : ''">
          {{ store.aiStatusLabel.value }}
        </span>
        <button type="button" @click="showAiModal = true">AI 接口与流式设置</button>
      </div>
      <p v-if="store.launcherNotice.value" class="muted launcher-note">{{ store.launcherNotice.value }}</p>
    </header>

    <div class="card worlds-banner" style="border-left: 4px solid var(--jade)">
      <div>
        <strong class="serif">演化世界</strong>
        <div class="muted">从空白规则或当前世界包开始。自由行动，观察个体与环境的长期变化。</div>
      </div>
      <button class="jade" @click="emit('worlds')">世界书与演化模拟</button>
    </div>

    <div v-if="lastPlayedSlotMeta" class="card resume-last-banner">
      <div>
        <span class="badge crit_success">上次游玩</span>
        <strong class="serif" style="margin-left: 0.45rem; font-size: 1.05rem;">
          {{ lastPlayedSlotMeta.worldTitle }}
        </strong>
        <span class="muted" style="margin-left: 0.5rem;">
          第 {{ lastPlayedSlotMeta.generation }} 世 · {{ lastPlayedSlotMeta.characterName }} · {{ lastPlayedSlotMeta.year }}年（{{ lastPlayedSlotMeta.slotId }}）
        </span>
      </div>
      <button
        type="button"
        class="primary"
        :disabled="store.busy.value"
        @click="store.loadSlot(lastPlayedSlotMeta.slotId)"
      >
        继续上次世界
      </button>
    </div>

    <div v-else-if="slotsReady && store.slots.value.length === 0" class="card resume-last-banner">
      <div>
        <strong class="serif">初入此世</strong>
        <div class="muted">从成年开始，选一个心愿，再向身边的人打听消息。也可以在下方自定出身与世道。</div>
      </div>
      <button type="button" class="primary" :disabled="store.busy.value" @click="handleCreate(true)">
        快速开始 · 成年入世
      </button>
    </div>

    <div v-if="store.worldIntroStreaming.value || store.worldIntroStreamText.value" class="card" style="margin-bottom: 1rem; border-color: var(--gold); background: var(--bg-warm-banner);">
      <strong class="serif">正在以 AI 扩写开篇世界志…</strong>
      <p style="margin: 0.4rem 0 0; white-space: pre-line;">{{ store.worldIntroStreamText.value }}<span v-if="store.worldIntroStreaming.value">▍</span></p>
    </div>

    <div v-if="store.errorMessage.value" class="error-banner">
      {{ store.errorMessage.value }}
    </div>

    <div class="setup-grid">
      <!-- 已有存档 -->
      <section class="card">
        <h2 class="serif">已有世界存档</h2>
        <p class="muted">每个槽位保存一整座持久世界（含历代生平、留痕与地图探索）。</p>

        <div v-if="!slotsReady" class="empty-slots muted" role="status">
          {{ upgradingSlots ? '正在升级存档，请关闭其他打开旧版《大世书》的标签页。本页会自动继续。' : '正在读取本地存档…' }}
        </div>
        <div v-else-if="store.slots.value.length === 0" class="empty-slots muted">
          暂无存档，可以新建一座世界或导入 JSON 存档文件。
        </div>

        <ul v-else class="slot-list">
          <li v-for="slot in store.slots.value" :key="slot.slotId" class="slot-item">
            <div>
              <strong>{{ slot.worldTitle }}</strong>
              <span class="badge" style="margin-left: 0.4rem;">{{ slot.slotId }}</span>
              <div class="muted">
                第 {{ slot.generation }} 世 · {{ slot.characterName }} · {{ slot.year }}年
              </div>
            </div>
            <div class="slot-actions">
              <button class="primary" :disabled="store.busy.value" @click="store.loadSlot(slot.slotId)">继续</button>
              <button class="danger" :disabled="store.busy.value" @click="store.deleteSlot(slot.slotId)">删除</button>
            </div>
          </li>
        </ul>

        <div class="import-box">
          <label class="muted">导入世界存档 · {{ selectedSlot }} {{ selectedWorld ? '将覆盖已有世界' : '空槽位' }}</label>
          <input type="file" accept=".json,application/json" :disabled="!slotsReady || store.busy.value" @change="handleImportFile" />
        </div>

        <div v-if="store.backups.value.length" class="import-box">
          <strong class="serif">最近备份</strong>
          <span class="muted">每个槽位保留一份被覆盖或删除的进度。恢复时，槽内现有进度会转为备份。</span>
          <ul class="slot-list">
            <li v-for="backup in store.backups.value" :key="backup.slotId" class="slot-item">
              <div>
                <strong>{{ backup.worldTitle }}</strong>
                <span class="badge">{{ backup.slotId }}</span>
                <div class="muted">第 {{ backup.generation }} 世 · {{ backup.characterName }} · {{ backup.year }}年</div>
                <small class="muted">{{ new Date(backup.updatedAt).toLocaleString('zh-CN') }}</small>
              </div>
              <button type="button" :disabled="store.busy.value" @click="store.restoreBackup(backup.slotId)">
                恢复备份
              </button>
            </li>
          </ul>
        </div>
      </section>

      <!-- 新建世界 -->
      <section class="card">
        <h2 class="serif">新建世界</h2>

        <div class="field">
          <label>存档槽位（共 6 个槽位）</label>
          <select v-model="selectedSlot" aria-label="存档槽位" :disabled="!slotsReady || store.busy.value">
            <option v-for="slot in slotOptions" :key="slot.id" :value="slot.id">
              {{ slot.label }}
            </option>
          </select>
          <small v-if="selectedWorld" class="slot-warning">此槽已有世界，新建或导入将覆盖当前进度。</small>
        </div>

        <div class="field">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
            <label>时代包</label>
            <div style="display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap;">
              <button
                type="button"
                style="padding: 0.2rem 0.55rem; font-size: 0.78rem;"
                @click="showEraWorkshop = true"
              >
                自制时代包工坊
              </button>
              <label class="file-btn">
                导入时代包 (.json)
                <input type="file" accept=".json,application/json" style="display: none;" @change="handleImportEraPack" />
              </label>
              <button
                v-if="store.isCustomEraPack.value"
                type="button"
                style="padding: 0.2rem 0.5rem; font-size: 0.78rem;"
                @click="handleResetEraPack"
              >
                切回默认包
              </button>
            </div>
          </div>
          <select
            aria-label="选择时代包"
            :value="store.isCustomEraPack.value ? '__custom__' : store.eraPack.value.id"
            @change="handleSelectBuiltinEra(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="era in BUILTIN_ERA_LIST" :key="era.id" :value="era.id">
              {{ era.name }} — {{ era.tagline }}
            </option>
            <option v-if="store.isCustomEraPack.value" value="__custom__">
              [自定义] {{ store.eraPack.value.name }}
            </option>
          </select>
          <div class="era-pill">
            <strong>{{ store.eraPack.value.name }}</strong>
            <span v-if="store.isCustomEraPack.value" class="badge crit_success" style="margin-left: 0.4rem;">自定义时代包</span>
            <div class="muted" style="font-size: 0.82rem; margin-top: 0.15rem;">
              {{ store.eraPack.value.description }}
            </div>
          </div>
          <div
            v-if="eraPackTip"
            :class="eraPackTipKind === 'error' ? 'error-banner' : 'muted'"
            style="font-size: 0.82rem; margin: 0;"
          >
            {{ eraPackTip }}
          </div>
        </div>

        <div class="field">
          <label>超自然程度</label>
          <div class="chaos-row">
            <button
              type="button"
              :class="{ primary: supernatural === 'none' }"
              @click="supernatural = 'none'"
            >
              无 · 写实古代
            </button>
            <button
              type="button"
              :class="{ primary: supernatural === 'low' }"
              @click="supernatural = 'low'"
            >
              低魔志怪
            </button>
          </div>
          <div class="muted" style="font-size: 0.8rem;">
            {{
              supernatural === 'none'
                ? '完全写实，严禁法术、妖魔与修仙。'
                : '以写实为主，允许偶发志怪异闻、民间秘术与诡谲传闻（仍严格遵守程序骰点裁定）。'
            }}
          </div>
        </div>

        <div class="field">
          <label>现成预设背景卡</label>
          <div class="preset-list">
            <button
              v-for="preset in store.eraPack.value.presets"
              :key="preset.id"
              type="button"
              class="preset-card"
              :class="{ selected: selectedPresetId === preset.id }"
              @click="selectPreset(preset.id)"
            >
              <strong class="serif">{{ preset.name }}</strong>
              <span class="muted">{{ preset.tagline }}</span>
            </button>
          </div>
        </div>

        <div class="field">
          <label>世道混乱程度</label>
          <div class="chaos-row">
            <button type="button" :class="{ primary: chaos === 'peaceful' }" @click="chaos = 'peaceful'">太平</button>
            <button type="button" :class="{ primary: chaos === 'unrest' }" @click="chaos = 'unrest'">时有战乱</button>
            <button type="button" :class="{ primary: chaos === 'chaotic' }" @click="chaos = 'chaotic'">乱世</button>
          </div>
        </div>

        <div class="field">
          <label>回退规则（悔棋 vs 铁人）</label>
          <div class="chaos-row">
            <button type="button" :class="{ primary: !ironman }" @click="ironman = false">
              轻松模式（可悔棋最近 3 步）
            </button>
            <button type="button" :class="{ primary: ironman }" @click="ironman = true">
              铁人模式（落子无悔）
            </button>
          </div>
        </div>

        <div class="field">
          <label>世界随机种子与地图预览（先看地图，点击任意地点可选落脚起点）</label>
          <div style="display: flex; gap: 0.45rem; flex-wrap: wrap; align-items: center;">
            <input v-model="seed" style="flex: 1; min-width: 140px;" />
            <button type="button" @click="randomizeSeed">换一张地图</button>
            <label style="display: inline-flex; align-items: center; gap: 0.28rem; font-size: 0.82rem; font-weight: 400;">
              地点数
              <input
                v-model.number="locationCount"
                type="number"
                min="5"
                step="1"
                style="width: 64px; padding: 0.22rem 0.35rem;"
              />
            </label>
          </div>
          <div style="display: flex; gap: 0.3rem; flex-wrap: wrap; margin-top: 0.2rem;">
            <button
              v-for="cnt in [9, 12, 15, 20]"
              :key="cnt"
              type="button"
              class="preset-pill"
              :class="{ active: locationCount === cnt }"
              @click="locationCount = cnt"
            >
              {{ cnt }} 地
            </button>
            <span class="muted" style="font-size: 0.76rem; align-self: center;">（可自填更大数量，不设上限）</span>
          </div>

          <div class="map-preview-box">
            <svg viewBox="0 0 480 280" class="map-preview-svg" role="img" aria-label="世界地图预览">
              <rect width="480" height="280" rx="6" style="fill: var(--bg-warm-banner)" />
              <line
                v-for="(rd, idx) in mapPreview.map.roads"
                :key="idx"
                :x1="previewLocById.get(rd.fromId)?.x ?? 0"
                :y1="previewLocById.get(rd.fromId)?.y ?? 0"
                :x2="previewLocById.get(rd.toId)?.x ?? 0"
                :y2="previewLocById.get(rd.toId)?.y ?? 0"
                stroke="var(--border-strong)"
                stroke-width="1.6"
                stroke-dasharray="4 3"
              />
              <g
                v-for="loc in mapPreview.map.locations"
                :key="loc.id"
                class="preview-node"
                :transform="`translate(${loc.x}, ${loc.y})`"
                @click="startLocationId = startLocationId === loc.id ? '' : loc.id"
              >
                <circle
                  v-if="startLocationId === loc.id"
                  r="14"
                  fill="none"
                  stroke="var(--crimson)"
                  stroke-width="2.2"
                />
                <circle
                  :r="loc.kind === 'city' ? 10 : loc.kind === 'town' ? 8 : 6.5"
                  :fill="
                    loc.kind === 'city'
                      ? 'var(--crimson)'
                      : loc.kind === 'town'
                        ? 'var(--gold)'
                        : loc.kind === 'village'
                          ? 'var(--jade)'
                          : 'var(--slate)'
                  "
                  :opacity="loc.kind === 'wilderness' ? 0.72 : 0.95"
                />
                <text
                  y="18"
                  text-anchor="middle"
                  class="preview-node-txt"
                >
                  {{ loc.name }}
                </text>
              </g>
            </svg>
            <div class="map-preview-foot">
              <span class="muted" style="font-size: 0.78rem;">
                当前起点：<strong>{{ startLocationId ? previewLocById.get(startLocationId)?.name : '随机城镇出生' }}</strong>
                （共 {{ mapPreview.map.locations.length }} 处地点 · {{ mapPreview.map.roads.length }} 条商道）
              </span>
              <button
                v-if="startLocationId"
                type="button"
                style="padding: 0.1rem 0.45rem; font-size: 0.75rem;"
                @click="startLocationId = ''"
              >
                改回随机
              </button>
            </div>
          </div>
        </div>

        <div class="field">
          <label>开局阶段（从幼年成长 vs 成年直接跑图）</label>
          <div class="chaos-row">
            <button type="button" :class="{ primary: !startAsAdult }" @click="startAsAdult = false">
              从幼年成长开始（4 轮身世掷骰）
            </button>
            <button type="button" :class="{ primary: startAsAdult }" @click="startAsAdult = true">
              成年直接出发（落地即逛大地图、遇 NPC 与支线）
            </button>
          </div>
        </div>

        <div class="ai-draft-panel">
          <div class="ai-draft-head">
            <strong class="serif">AI 一句话生成世界观</strong>
            <span class="muted" style="font-size: 0.78rem;">
              {{ draftSeedPrompt.length }}/{{ WORLD_DRAFT_SEED_LIMIT }} 字
            </span>
          </div>
          <textarea
            v-model="draftSeedPrompt"
            rows="2"
            :maxlength="WORLD_DRAFT_SEED_LIMIT"
            :disabled="draftGenerating || store.busy.value"
            placeholder="写一句话描述你想玩的世道、地理与暗线，AI 将生成可逐项编辑的完整世界观草稿……"
          ></textarea>
          <div class="draft-examples">
            <span class="muted" style="font-size: 0.76rem; align-self: center;">灵感：</span>
            <button
              v-for="example in draftSeedExamples"
              :key="example"
              type="button"
              class="preset-pill"
              :disabled="draftGenerating || store.busy.value"
              @click="draftSeedPrompt = example"
            >
              {{ example }}
            </button>
          </div>
          <div class="ai-draft-controls">
            <label class="draft-check">
              <input
                v-model="draftFillEmptyOnly"
                type="checkbox"
                :disabled="draftGenerating || store.busy.value"
              />
              <span>仅补充空白项（默认覆盖当前自定义草稿）</span>
            </label>
            <button
              type="button"
              :class="draftGenerating ? 'danger' : 'primary'"
              :disabled="!draftGenerating && (!store.aiReady.value || store.busy.value || !draftSeedPrompt.trim())"
              @click="handleGenerateWorldDraft()"
            >
              {{ draftGenerating ? '生成中…（取消）' : 'AI 生成世界观草稿' }}
            </button>
          </div>
          <div v-if="!store.aiReady.value" class="muted" style="font-size: 0.8rem;">
            先在上方 AI 设置中开启 DeepSeek 或本地模型即可使用。
          </div>
          <div
            v-if="draftStatusText && !showCustom"
            class="draft-status-banner"
            :class="`status-${draftStatusKind}`"
          >
            <span>{{ draftStatusText }}</span>
            <button
              v-if="draftUndoSnapshot"
              type="button"
              style="padding: 0.16rem 0.5rem; font-size: 0.78rem; white-space: nowrap;"
              @click="handleUndoWorldDraft"
            >
              撤销本次生成（恢复原表单）
            </button>
          </div>
        </div>

        <div class="field">
          <div style="display: flex; gap: 0.45rem; flex-wrap: wrap;">
            <button type="button" style="flex: 1;" @click="showCustom = !showCustom">
              {{
                showCustom
                  ? '收起世界书与故事设定'
                  : '+ 自定义长背景 / 群体性格划分 / 关键人物 / 故事走向（可选）'
              }}
            </button>
            <button
              type="button"
              class="gold"
              :disabled="store.busy.value"
              title="和 AI 多轮聊天商量长背景、群体、关键人物与故事走向，定稿后一键帮你填进表单"
              @click="showBibleChat = true"
            >
              💬 问 AI 商量并填入
            </button>
          </div>
        </div>

        <div v-if="showCustom" class="custom-box">
          <div
            v-if="draftStatusText && showCustom"
            class="draft-status-banner"
            :class="`status-${draftStatusKind}`"
            style="margin-bottom: 0.65rem;"
          >
            <span>{{ draftStatusText }}</span>
            <button
              v-if="draftUndoSnapshot"
              type="button"
              style="padding: 0.16rem 0.5rem; font-size: 0.78rem; white-space: nowrap;"
              @click="handleUndoWorldDraft"
            >
              撤销本次 AI 帮写
            </button>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap; margin-bottom: 0.55rem;">
            <strong class="serif">世界书与故事设定</strong>
            <div style="display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap;">
              <button
                type="button"
                class="primary"
                style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
                :disabled="store.busy.value"
                title="打开对话窗口和 AI 来回商量设定，确定后直接帮你填进下面表单"
                @click="showBibleChat = true"
              >
                💬 问 AI 商量并填入
              </button>
              <button
                type="button"
                :class="draftGenerating ? 'danger' : 'gold'"
                style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
                :disabled="!draftGenerating && (!store.aiReady.value || store.busy.value || bgExpanding)"
                :title="store.aiReady.value ? '根据你已填内容（或当前预设）由 AI 一键补写整套世界书、势力与关键人物' : '请先在上方 AI 设置中开启 AI'"
                @click="handleAssistFullBibleFromForm"
              >
                {{ draftGenerating ? 'AI 帮写中…（取消）' : '✨ AI 帮写全套设定' }}
              </button>
              <button type="button" style="padding: 0.2rem 0.5rem; font-size: 0.8rem;" @click="handleExportBlueprint">
                导出模板
              </button>
              <label class="file-btn">
                导入模板
                <input type="file" accept=".json,application/json" style="display: none;" @change="handleImportBlueprint" />
              </label>
            </div>
          </div>
          <p v-if="!store.aiReady.value" class="muted" style="margin: 0 0 0.55rem; font-size: 0.78rem;">
            提示：在顶部「AI 接口与流式设置」开启 DeepSeek 或本地模型后，可直接点「✨ AI 帮写全套设定」或「✨ AI 扩写长背景」帮你写世界书。
          </p>
          <p v-if="blueprintTip" class="muted" style="margin: 0 0 0.55rem; font-size: 0.84rem;">{{ blueprintTip }}</p>

          <div class="field">
            <label>一句话梗概</label>
            <textarea v-model="premise" rows="2" placeholder="例：连年大雪封关，盐引尽归藩镇把持……"></textarea>
          </div>
          <div class="field">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
              <label>社会长背景设定（支持多段：朝廷格局、阶层压迫、民生经济、历史渊源）</label>
              <button
                type="button"
                :class="bgExpanding ? 'danger' : 'gold'"
                style="padding: 0.16rem 0.52rem; font-size: 0.78rem;"
                :disabled="!bgExpanding && (!store.aiReady.value || store.busy.value || draftGenerating)"
                :title="store.aiReady.value ? '根据已填梗概/朝代/势力，让 AI 撰写或扩写 350~750 字多段社会长背景' : '请先在上方开启 AI 设置'"
                @click="handleExpandLongBackground"
              >
                {{ bgExpanding ? '扩写中…（取消）' : '✨ AI 扩写长背景' }}
              </button>
            </div>
            <textarea
              v-model="longBackground"
              rows="6"
              :maxlength="formLimits.longBackground"
              placeholder="可写几百到上千字详尽世界观设定；建世界后会成为故事与 AI 的持久设定底座，局内也可随时修改……"
            ></textarea>
            <div class="muted" style="margin: 0; font-size: 0.8rem;">
              {{ longBackground.length }}/{{ formLimits.longBackground }} 字，全部会作为 AI 的设定底座
            </div>
          </div>
          <div class="field">
            <label>朝代/世界名</label>
            <input v-model="dynastyName" placeholder="留空则沿用预设朝代名" />
          </div>
          <div class="field">
            <label>核心势力（顿号或逗号分隔，开局会自动生成可编辑的群体特征卡）</label>
            <input v-model="factions" placeholder="例：铁衣卫、河帮、青云书院" />
          </div>
          <div class="field">
            <label>风貌或规矩</label>
            <input v-model="customs" placeholder="例：入城须验路引，夜半禁行" />
          </div>

          <hr style="border: none; border-top: 1px dashed var(--border); margin: 0.75rem 0;" />

          <div class="field">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
              <label>按人物群体划分性格（{{ initialGroups.length }} 个群体，不同群体各自拥有独立性格，不再全员同质）</label>
              <div style="display: flex; gap: 0.35rem;">
                <button
                  type="button"
                  style="padding: 0.18rem 0.5rem; font-size: 0.78rem;"
                  @click="seedGroupsFromPreset"
                >
                  带入预设势力
                </button>
                <button
                  v-if="!addingGroup"
                  type="button"
                  style="padding: 0.18rem 0.5rem; font-size: 0.78rem;"
                  @click="addingGroup = true"
                >
                  + 添加群体
                </button>
              </div>
            </div>
            <p class="muted" style="margin: 0; font-size: 0.8rem;">
              未自定义时，预设势力会按各自的营生吸纳成员，并各有一套群体性格；其余人物按「寒门/农家/匠户/书香/商贾/士绅」的阶层性情取性格。
            </p>

            <div v-for="(g, idx) in initialGroups" :key="idx" class="kn-item">
              <div>
                <strong>{{ g.name }}</strong>
                <span class="badge" style="margin-left: 0.3rem;">
                  {{ g.locationHint === 'city' ? '州城' : g.locationHint === 'town' ? '集镇' : g.locationHint === 'village' ? '村落' : '全境' }}
                </span>
                <div class="muted" style="font-size: 0.82rem;">
                  专属性格：{{ g.sharedTraits.join('、') }}
                </div>
              </div>
              <button type="button" class="danger" style="padding: 0.15rem 0.45rem; font-size: 0.78rem;" @click="removeInitialGroupItem(idx)">删</button>
            </div>

            <div v-if="addingGroup" class="kn-form">
              <div class="kn-row">
                <input v-model="grpName" :maxlength="formLimits.groupName" placeholder="群体名（如：清河州衙、漕帮、青云书院）" style="flex: 1;" />
                <select v-model="grpLocHint">
                  <option value="all">全境</option>
                  <option value="city">州城</option>
                  <option value="town">集镇</option>
                  <option value="village">村落</option>
                </select>
              </div>
              <input v-model="grpTraitsText" placeholder="该群体专属性格词（顿号分隔，单项≤16字，如：严苛盘查、看重权势）" />
              <input v-model="grpDesc" :maxlength="formLimits.groupDescription" placeholder="群体习俗与行事风格（可选）" />
              <input v-model="grpAttitude" :maxlength="formLimits.groupAttitudeNote" placeholder="对外态度备注（可选）" />
              <div style="display: flex; gap: 0.45rem;">
                <button type="button" class="primary" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addInitialGroupItem">确认添加群体</button>
                <button type="button" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addingGroup = false">取消</button>
              </div>
            </div>
          </div>

          <div v-if="traitCards.length > 0" class="field">
            <label>通用特质定义（{{ traitCards.length }} 条，随模板带入，对全世人物生效）</label>
            <p class="muted" style="margin: 0; font-size: 0.8rem;">
              这些是模板里玩家写过的特质词条；进游戏后可在「世界书 / 卡片」里继续增删。
            </p>
            <div v-for="(tc, idx) in traitCards" :key="idx" class="kn-item">
              <div>
                <strong>【{{ tc.name }}】</strong>
                <div class="muted" style="font-size: 0.82rem;">{{ tc.summary }}</div>
              </div>
              <button type="button" class="danger" style="padding: 0.15rem 0.45rem; font-size: 0.78rem;" @click="removeTraitCardItem(idx)">删</button>
            </div>
          </div>

          <div class="field">
            <label>时代社会大风气（宏观环境描述，{{ collectiveEthos.length }}/{{ formLimits.collectiveEthos }} 字）</label>
            <textarea
              v-model="collectiveEthos"
              rows="2"
              :maxlength="formLimits.collectiveEthos"
              placeholder="例：北境连年兵荒，官民互不信任，各派系皆划地自保"
            ></textarea>
          </div>

          <hr style="border: none; border-top: 1px dashed var(--border); margin: 0.75rem 0;" />

          <div class="field">
            <label>叙事尺度（控制 AI 叙述的克制/写实/冷峻程度）</label>
            <div class="chaos-row">
              <button
                v-for="sk in scaleKeys"
                :key="sk"
                type="button"
                :class="{ primary: narrativeScale === sk }"
                :title="NARRATIVE_SCALE_OPTIONS[sk].description"
                @click="narrativeScale = narrativeScale === sk ? '' : sk"
              >
                {{ NARRATIVE_SCALE_OPTIONS[sk].label }}
              </button>
            </div>
            <div v-if="narrativeScale" class="muted" style="font-size: 0.8rem;">
              {{ NARRATIVE_SCALE_OPTIONS[narrativeScale].description }}
            </div>
          </div>
          <div class="field">
            <label>叙事文风基调（留空用默认古风，{{ toneOverride.length }}/{{ formLimits.toneOverride }} 字）</label>
            <input
              v-model="toneOverride"
              :maxlength="formLimits.toneOverride"
              placeholder="例：史记列传冷峻写实 / 市井世情讽刺 / 江湖快意恩仇"
            />
          </div>
          <div class="field">
            <label>核心矛盾 / 时代暗线（{{ centralConflict.length }}/{{ formLimits.centralConflict }} 字）</label>
            <textarea
              v-model="centralConflict"
              rows="2"
              :maxlength="formLimits.centralConflict"
              placeholder="例：北境盐税翻倍，州府与河帮暗中争夺私盐密账，三年内必起兵戈"
            ></textarea>
          </div>
          <div class="field">
            <label>叙事偏好与避雷禁区（{{ narrativeTaboos.length }}/{{ formLimits.narrativeTaboos }} 字）</label>
            <div class="taboo-presets">
              <button
                v-for="tag in TABOO_PRESET_TAGS"
                :key="tag"
                type="button"
                class="preset-pill"
                :class="{ active: hasTabooTag(tag) }"
                @click="toggleTabooTag(tag)"
              >
                {{ hasTabooTag(tag) ? '✓ ' : '+ ' }}{{ tag }}
              </button>
            </div>
            <textarea
              v-model="narrativeTaboos"
              rows="2"
              :maxlength="formLimits.narrativeTaboos"
              placeholder="点击上方快捷标签或自填，例：少写无脑打杀，多写利益权衡与人情两难"
            ></textarea>
          </div>

          <hr style="border: none; border-top: 1px dashed var(--border); margin: 0.75rem 0;" />

          <div class="field">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <label>关键人物设定（{{ keyNpcs.length }}/{{ CODEX_LIMITS.blueprintKeyNpcs }} 位，会直接生成为地图上可交互的真实人物）</label>
              <button
                v-if="keyNpcs.length < CODEX_LIMITS.blueprintKeyNpcs && !addingKeyNpc"
                type="button"
                style="padding: 0.18rem 0.5rem; font-size: 0.8rem;"
                @click="addingKeyNpc = true"
              >
                + 添加关键人物
              </button>
            </div>

            <div v-for="(kn, idx) in keyNpcs" :key="idx" class="kn-item">
              <div>
                <strong>{{ kn.name }}</strong>
                <span class="badge" style="margin-left: 0.3rem;">{{ SOCIAL_CLASS_LABELS[kn.socialClass] }}·{{ kn.occupation }}</span>
                <span v-if="kn.groupName" class="badge" style="margin-left: 0.3rem;">{{ kn.groupName }}</span>
                <div class="muted" style="font-size: 0.82rem;">
                  性格：{{ kn.traits.join('、') || '沉稳' }} ｜ 所图：{{ kn.goal
                  }}<template v-if="kn.traitCards?.length"> ｜ 已带 {{ kn.traitCards.length }} 张特质卡</template>
                </div>
              </div>
              <button type="button" class="danger" style="padding: 0.15rem 0.45rem; font-size: 0.78rem;" @click="removeKeyNpcItem(idx)">删</button>
            </div>

            <div v-if="addingKeyNpc" class="kn-form">
              <div class="kn-row">
                <input v-model="knName" :maxlength="formLimits.keyNpcName" placeholder="姓名（必填）" />
                <select v-model="knGender">
                  <option value="male">男</option>
                  <option value="female">女</option>
                </select>
                <input v-model.number="knAge" type="number" min="14" max="85" placeholder="年龄" style="width: 72px;" />
              </div>
              <div class="kn-row">
                <select v-model="knClass">
                  <option v-for="sc in socialClassOptions" :key="sc" :value="sc">{{ SOCIAL_CLASS_LABELS[sc] }}</option>
                </select>
                <input v-model="knOccupation" :maxlength="formLimits.keyNpcOccupation" placeholder="身份/营生（如：盐运使、游方郎中）" />
                <select v-model="knLocationHint">
                  <option value="city">州城</option>
                  <option value="town">集镇</option>
                  <option value="village">村落</option>
                </select>
              </div>
              <input v-model="knGroupName" :maxlength="formLimits.groupName" placeholder="所属群体/势力（可选，自动建群体卡）" />
              <input v-model="knAppearance" :maxlength="formLimits.keyNpcAppearance" placeholder="外貌一句话" />
              <input v-model="knTraitsText" placeholder="个人特质（顿号分隔，自动生成特质描述卡）" />
              <input v-model="knGoal" :maxlength="formLimits.keyNpcGoal" placeholder="当下所图/目标" />
              <input v-model="knSecret" :maxlength="formLimits.keyNpcSecret" placeholder="隐秘/软肋" />
              <div style="display: flex; gap: 0.45rem;">
                <button type="button" class="primary" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addKeyNpcItem">确认添加</button>
                <button type="button" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addingKeyNpc = false">取消</button>
              </div>
            </div>
          </div>

          <div class="field">
            <label>传闻一 / 传闻二</label>
            <input v-model="rumor1" placeholder="传闻一（将写入开局事实与传说录）" style="margin-bottom: 0.4rem;" />
            <input v-model="rumor2" placeholder="传闻二（可选）" />
          </div>
        </div>

        <button class="primary" style="width: 100%; margin-top: 0.6rem;" :disabled="!slotsReady || store.busy.value" @click="handleCreate()">
          {{ store.busy.value ? '正在建立世界…' : '开启新世界并随机出生' }}
        </button>
      </section>
    </div>

    <AiSettingsModal v-if="showAiModal" @close="showAiModal = false" />
    <EraPackWorkshopModal
      v-if="showEraWorkshop"
      @worlds="emit('worlds', $event)"
      @close="showEraWorkshop = false"
      @apply-pack="handleApplyWorkshopPack"
    />
    <WorldBibleChatDrawer
      v-if="showBibleChat"
      :current-form="currentBibleFormSnapshot"
      :turns="bibleChatTurns"
      @close="showBibleChat = false"
      @update:turns="bibleChatTurns = $event"
      @apply-patch="handleApplyBibleChatPatch"
    />
  </div>
</template>

<style scoped>
.setup-page {
  max-width: 1040px;
  margin: 0 auto;
  padding: 2rem 1.2rem 3rem;
}
.setup-header {
  text-align: center;
  margin-bottom: 1.5rem;
}
.setup-header h1 {
  margin: 0;
  font-size: 2.2rem;
}
.launcher-note {
  margin: 0.5rem 0 0;
  font-size: 0.9rem;
}
.resume-last-banner, .worlds-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.8rem;
  flex-wrap: wrap;
  margin-bottom: 1rem;
  border-color: var(--gold);
  background: var(--bg-warm-banner);
}
.setup-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  gap: 1.2rem;
}
.slot-warning { color: var(--crimson); }
.map-preview-box {
  margin-top: 0.35rem;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  overflow: hidden;
  background: var(--bg-panel);
}
.map-preview-svg {
  width: 100%;
  height: auto;
  display: block;
  user-select: none;
}
.preview-node {
  cursor: pointer;
}
.preview-node-txt {
  font-size: 10px;
  fill: var(--ink-primary);
  paint-order: stroke;
  stroke: var(--bg-warm-banner);
  stroke-width: 2.5px;
}
.map-preview-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
  padding: 0.3rem 0.55rem;
  border-top: 1px solid var(--border);
}
@media (max-width: 820px) {
  .setup-grid {
    grid-template-columns: 1fr;
  }
}
.slot-list {
  list-style: none;
  padding: 0;
  margin: 0.8rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.slot-item {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  overflow-wrap: anywhere;
  justify-content: space-between;
  align-items: center;
  padding: 0.65rem 0.8rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel);
}
.slot-actions {
  display: flex;
  gap: 0.45rem;
}
.empty-slots {
  padding: 1.2rem;
  border: 1px dashed var(--border-strong);
  border-radius: 6px;
  text-align: center;
  margin: 0.8rem 0;
}
.import-box {
  margin-top: 1rem;
  padding-top: 0.8rem;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin-bottom: 0.85rem;
}
.field label {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--ink-secondary);
}
.preset-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.preset-card {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.65rem 0.8rem;
}
.preset-card.selected {
  border-color: var(--ink-primary);
  background: var(--bg-accent);
}
.chaos-row {
  display: flex;
  gap: 0.5rem;
}
.chaos-row button {
  flex: 1;
}
.custom-box {
  padding: 0.8rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel);
  margin-bottom: 0.8rem;
}
.era-pill {
  padding: 0.5rem 0.7rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.file-btn {
  display: inline-block;
  padding: 0.2rem 0.55rem;
  font-size: 0.8rem;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: var(--bg-card);
  cursor: pointer;
}
.kn-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.6rem;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: 6px;
  margin-bottom: 0.4rem;
}
.kn-form {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.65rem;
  background: var(--bg-warm-banner);
  border: 1px solid var(--gold);
  border-radius: 6px;
}
.kn-row {
  display: flex;
  gap: 0.4rem;
}
.kn-row > * {
  flex: 1;
}
.taboo-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.preset-pill {
  padding: 0.14rem 0.5rem;
  font-size: 0.78rem;
  border-radius: 999px;
}
.preset-pill.active {
  border-color: var(--ink-primary);
  background: var(--bg-accent);
  font-weight: 600;
}
.ai-draft-panel {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.7rem 0.8rem;
  margin-bottom: 0.85rem;
  border: 1px solid var(--gold);
  border-radius: 6px;
  background: var(--bg-warm-banner);
}
.ai-draft-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
}
.draft-examples {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.ai-draft-controls {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.draft-check {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.8rem;
  color: var(--ink-secondary);
  cursor: pointer;
}
.draft-status-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  padding: 0.4rem 0.6rem;
  border-radius: 5px;
  font-size: 0.82rem;
}
.draft-status-banner.status-ok {
  background: #eef6ee;
  border: 1px solid #9dc49d;
  color: #244f24;
}
.draft-status-banner.status-error {
  background: #fdf0ee;
  border: 1px solid #d98a7c;
  color: #8f2d1e;
}
.draft-status-banner.status-info {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  color: var(--ink-secondary);
}
</style>
