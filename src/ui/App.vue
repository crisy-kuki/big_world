<script setup lang="ts">
import { defineAsyncComponent, onMounted } from 'vue';
import WorldSetupView from '@/ui/components/WorldSetupView.vue';
import { initUiPrefsOnStartup } from '@/ui/prefs/uiPrefs';
import { useGameStore } from '@/ui/store/useGameStore';

initUiPrefsOnStartup();

const DeathOverlayView = defineAsyncComponent(() => import('@/ui/components/DeathOverlayView.vue'));
const InfancyView = defineAsyncComponent(() => import('@/ui/components/InfancyView.vue'));
const MainGameView = defineAsyncComponent(() => import('@/ui/components/MainGameView.vue'));

const store = useGameStore();

onMounted(() => {
  void store.applyLauncherLocalAi();
});
</script>

<template>
  <WorldSetupView v-if="!store.worldSave.value" />
  <InfancyView v-else-if="store.worldSave.value.phase === 'infancy'" />
  <DeathOverlayView v-else-if="store.worldSave.value.phase === 'death_settlement'" />
  <MainGameView v-else />
</template>
