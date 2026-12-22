import { computed, ref } from 'vue';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { dispatchGameCommand } from '@/engine/gameController';
import { spawnNewborn } from '@/engine/infancy';
import { buildCurrentScene } from '@/engine/sceneEngine';
import { createWorld } from '@/engine/worldGen';
import { saveRepository, type SaveSlotMeta } from '@/storage/saveRepository';
import type { EraPack, WorldCreationConfig } from '@/types/era';
import type { GameCommand } from '@/types/scene';
import type { WorldDomain, WorldSave } from '@/types/world';

const eraPack = ref<EraPack>(createFixtureEraPack());
const currentSlotId = ref<string>('slot_1');
const worldSave = ref<WorldSave | null>(null);
const slots = ref<SaveSlotMeta[]>([]);
const errorMessage = ref<string | null>(null);
const busy = ref<boolean>(false);

export function useGameStore() {
  const activeCharacter = computed(() => {
    if (!worldSave.value) return null;
    return worldSave.value.characters[worldSave.value.activeCharacterId] ?? null;
  });

  const currentScene = computed(() => {
    if (!worldSave.value || !activeCharacter.value) return null;
    return buildCurrentScene(worldSave.value, eraPack.value);
  });

  async function refreshSlots() {
    slots.value = await saveRepository.listSlots();
  }

  async function persist(save: WorldSave) {
    worldSave.value = save;
    await saveRepository.saveSlot(currentSlotId.value, save);
    await refreshSlots();
  }

  async function dispatch(command: GameCommand) {
    if (!worldSave.value) return;
    errorMessage.value = null;
    try {
      const res = dispatchGameCommand(worldSave.value, command, eraPack.value);
      await persist(res.save);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function loadSlot(slotId: string) {
    errorMessage.value = null;
    busy.value = true;
    try {
      const loaded = await saveRepository.loadSlot(slotId);
      if (!loaded) {
        errorMessage.value = '该存档槽位为空。';
        return;
      }
      currentSlotId.value = slotId;
      worldSave.value = loaded;
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    } finally {
      busy.value = false;
    }
  }

  async function deleteSlot(slotId: string) {
    errorMessage.value = null;
    await saveRepository.deleteSlot(slotId);
    if (currentSlotId.value === slotId) {
      worldSave.value = null;
    }
    await refreshSlots();
  }

  async function startNewWorld(slotId: string, config: WorldCreationConfig) {
    errorMessage.value = null;
    busy.value = true;
    try {
      currentSlotId.value = slotId;
      let save = createWorld(config, eraPack.value);
      save = spawnNewborn(save, eraPack.value);
      await persist(save);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    } finally {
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
    worldSave.value = null;
    errorMessage.value = null;
  }

  function clearError() {
    errorMessage.value = null;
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
    refreshSlots,
    persist,
    dispatch,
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
    setEraPack,
  };
}
