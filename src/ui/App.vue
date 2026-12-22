<script setup lang="ts">
import DeathOverlayView from '@/ui/components/DeathOverlayView.vue';
import InfancyView from '@/ui/components/InfancyView.vue';
import MainGameView from '@/ui/components/MainGameView.vue';
import WorldSetupView from '@/ui/components/WorldSetupView.vue';
import { useGameStore } from '@/ui/store/useGameStore';

const store = useGameStore();
</script>

<template>
  <WorldSetupView v-if="!store.worldSave.value" />
  <InfancyView v-else-if="store.worldSave.value.phase === 'infancy'" />
  <DeathOverlayView v-else-if="store.worldSave.value.phase === 'death_settlement'" />
  <MainGameView v-else />
</template>
