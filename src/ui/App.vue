<script setup lang="ts">
import InfancyView from '@/ui/components/InfancyView.vue';
import WorldSetupView from '@/ui/components/WorldSetupView.vue';
import { useGameStore } from '@/ui/store/useGameStore';

const store = useGameStore();
</script>

<template>
  <WorldSetupView v-if="!store.worldSave.value" />
  <InfancyView v-else-if="store.worldSave.value.phase === 'infancy'" />
  <main v-else style="max-width: 760px; margin: 2rem auto; padding: 1.5rem;" class="card">
    <h2 class="serif">已成年 · {{ store.activeCharacter.value?.name }}</h2>
    <p>{{ store.activeCharacter.value?.backgroundCard?.originSummary }}</p>
    <p class="muted">成年主界面将于后续任务接入。</p>
    <button @click="store.exitToTitle()">返回标题</button>
  </main>
</template>
