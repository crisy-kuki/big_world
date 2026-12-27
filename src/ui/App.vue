<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import type { EraPack } from '@/types/era';
import WorldSetupView from '@/ui/components/WorldSetupView.vue';
import { initUiPrefsOnStartup } from '@/ui/prefs/uiPrefs';
import { useGameStore } from '@/ui/store/useGameStore';

initUiPrefsOnStartup();

const DeathOverlayView = defineAsyncComponent(() => import('@/ui/components/DeathOverlayView.vue'));
const InfancyView = defineAsyncComponent(() => import('@/ui/components/InfancyView.vue'));
const MainGameView = defineAsyncComponent(() => import('@/ui/components/MainGameView.vue'));

const store = useGameStore();
const SimulationHub = defineAsyncComponent(() => import('@/ui/sim/SimulationHub.vue'));
const simulation = ref(location.hash === '#worlds');
const workshopPack = ref<EraPack>();
function syncPage() { simulation.value = location.hash === '#worlds'; }
function openWorlds(pack?: EraPack) {
  workshopPack.value = pack;
  location.hash = 'worlds';
  syncPage();
}
function closeWorlds() {
  history.replaceState(null, '', location.pathname + location.search);
  syncPage();
}

onMounted(() => {
  window.addEventListener('hashchange', syncPage);
  void store.applyLauncherLocalAi();
});
onUnmounted(() => window.removeEventListener('hashchange', syncPage));
</script>

<template>
  <SimulationHub v-if="simulation" :pack="workshopPack ?? store.eraPack.value" @close="closeWorlds" />
  <WorldSetupView v-else-if="!store.worldSave.value" @worlds="openWorlds" />
  <InfancyView v-else-if="store.worldSave.value.phase === 'infancy'" />
  <DeathOverlayView v-else-if="store.worldSave.value.phase === 'death_settlement'" />
  <MainGameView v-else @worlds="openWorlds" />
  <button v-if="!simulation && store.worldSave.value && ['infancy','death_settlement'].includes(store.worldSave.value.phase)"
    style="position:fixed;right:.8rem;top:.8rem;z-index:1100" @click="openWorlds()">演化世界分支</button>
</template>
