import { computed, ref } from 'vue';
import { createFixtureEraPack } from '@/data/ancient/fixture';
import { chooseInfancyDomain, commitInfancyRoll, skipInfancy, spawnNewborn } from '@/engine/infancy';
import { createWorld } from '@/engine/worldGen';
import { saveRepository, type SaveSlotMeta } from '@/storage/saveRepository';
import type { EraPack, WorldCreationConfig } from '@/types/era';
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

  async function refreshSlots() {
    slots.value = await saveRepository.listSlots();
  }

  async function persist(save: WorldSave) {
    worldSave.value = save;
    await saveRepository.saveSlot(currentSlotId.value, save);
    await refreshSlots();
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
    if (!worldSave.value) return;
    errorMessage.value = null;
    try {
      const next = chooseInfancyDomain(worldSave.value, domain, eraPack.value, choiceId);
      await persist(next);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function infancySkip() {
    if (!worldSave.value) return;
    errorMessage.value = null;
    try {
      const next = skipInfancy(worldSave.value, eraPack.value);
      await persist(next);
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function resolveRoll(decision: 'accept' | 'reroll' | 'shift_tier') {
    if (!worldSave.value || !worldSave.value.pendingRoll) return;
    errorMessage.value = null;
    try {
      const roll = worldSave.value.pendingRoll;
      if (roll.purpose === 'infancy') {
        const res = commitInfancyRoll(worldSave.value, roll.rollId, decision, eraPack.value);
        await persist(res.save);
      }
    } catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err);
    }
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

  function setEraPack(pack: EraPack) {
    eraPack.value = pack;
  }

  return {
    eraPack,
    currentSlotId,
    worldSave,
    activeCharacter,
    slots,
    errorMessage,
    busy,
    refreshSlots,
    persist,
    loadSlot,
    deleteSlot,
    startNewWorld,
    infancyChoose,
    infancySkip,
    resolveRoll,
    exportCurrentSave,
    importSaveIntoSlot,
    exitToTitle,
    setEraPack,
  };
}
