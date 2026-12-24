<script setup lang="ts">
import { computed, ref } from 'vue';
import { SOCIAL_CLASS_LABELS } from '@/engine/constants';
import { useGameStore } from '@/ui/store/useGameStore';

const store = useGameStore();
const save = computed(() => store.worldSave.value!);
const ds = computed(() => save.value.deathSettlementState!);
const biography = computed(() => save.value.biographies.find((b) => b.id === ds.value.biographyId));
const showOriginalBio = ref(false);
const polishingBio = ref(false);

const displayedBioText = computed(() => {
  const bio = biography.value;
  if (!bio) return '';
  if (showOriginalBio.value) return bio.summary;
  const live = store.bioStreamMap.value[bio.id];
  return live || bio.aiPolishedSummary || bio.summary;
});

async function handlePolishBio() {
  if (!biography.value || polishingBio.value) return;
  polishingBio.value = true;
  showOriginalBio.value = false;
  try {
    await store.polishBiographyById(biography.value.id);
  } finally {
    polishingBio.value = false;
  }
}

const selectedCandidateId = ref<string>(ds.value.candidates[0]?.characterId ?? '');

async function handleTakeover() {
  if (!selectedCandidateId.value) return;
  await store.dispatch({ type: 'CHOOSE_TAKEOVER', candidateId: selectedCandidateId.value });
}

async function handleReincarnate() {
  await store.dispatch({ type: 'CHOOSE_REINCARNATE' });
}
</script>

<template>
  <div class="death-page">
    <section class="card">
      <span class="badge crit_failure">第 {{ save.generation }} 世 · 落幕</span>
      <h1 class="serif" style="margin: 0.4rem 0;">{{ biography?.name }} 逝于 {{ ds.year }} 年</h1>
      <p style="font-size: 1.02rem; white-space: pre-line;">
        {{ displayedBioText }}<span v-if="polishingBio">▍</span>
      </p>
      <div v-if="biography && store.aiReady.value" style="display: flex; gap: 0.5rem; margin-bottom: 0.5rem;">
        <button class="gold" :disabled="polishingBio" @click="handlePolishBio">
          {{ polishingBio ? 'AI 润色小传中…' : biography.aiPolishedSummary ? '重新流式润色小传' : 'AI 流式润色小传' }}
        </button>
        <button
          v-if="biography.aiPolishedSummary || store.bioStreamMap.value[biography.id]"
          @click="showOriginalBio = !showOriginalBio"
        >
          {{ showOriginalBio ? '查看 AI 小传' : '对照程序原录' }}
        </button>
      </div>

      <div v-if="ds.leftItems.length > 0" class="sub-box">
        <strong>留在原地的遗物：</strong>
        <span>{{ ds.leftItems.map((i) => i.name).join('、') }}</span>
      </div>

      <div v-if="biography && biography.highlights.length > 0" class="sub-box">
        <strong>生平记略：</strong>
        <ul style="margin: 0.35rem 0 0; padding-left: 1.2rem;">
          <li v-for="(h, i) in biography.highlights" :key="i" class="muted">{{ h }}</li>
        </ul>
      </div>
    </section>

    <section class="card">
      <h2 class="serif" style="margin-top: 0;">择一路续写此世</h2>
      <p class="muted">世界不会因一人之死归零。你的坟冢、遗物、未竟之托与传说都将留在这片土地上。</p>

      <h3 class="serif">方式一：接替附近人物（最多继承 1 点命运点，直面死者后事）</h3>
      <div class="cand-grid">
        <button
          v-for="cand in ds.candidates"
          :key="cand.characterId"
          type="button"
          class="cand-card"
          :class="{ selected: selectedCandidateId === cand.characterId }"
          @click="selectedCandidateId = cand.characterId"
        >
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <strong class="serif">{{ cand.name }}（{{ cand.age }}岁）</strong>
            <span class="badge">{{ SOCIAL_CLASS_LABELS[cand.socialClass] }}·{{ cand.occupation }}</span>
          </div>
          <div class="muted">
            关系：{{ cand.relationLabel }} · 距事发地 {{ cand.distanceDays }} 日路程
          </div>
          <div v-if="cand.troubleWarning" class="trouble-warn">
            ⚠ 换身即背麻烦：{{ cand.troubleWarning }}
          </div>
        </button>
      </div>

      <div class="death-actions">
        <button class="primary" :disabled="!selectedCandidateId" @click="handleTakeover">
          接替所选人物
        </button>
        <button class="jade" @click="handleReincarnate">
          方式二：在此世投胎（推后数年，最多继承 2 点命运点）
        </button>
        <button @click="store.exitToTitle()">
          方式三：重开一局（返回标题新建世界）
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.death-page {
  max-width: 880px;
  margin: 0 auto;
  padding: 1.8rem 1.2rem 3rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.sub-box {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.65rem 0.85rem;
  margin-top: 0.7rem;
}
.cand-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 0.7rem;
  margin-bottom: 1rem;
}
@media (max-width: 680px) {
  .cand-grid {
    grid-template-columns: 1fr;
  }
}
.cand-card {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 0.8rem;
}
.cand-card.selected {
  border-color: var(--ink-primary);
  background: var(--bg-accent);
}
.trouble-warn {
  font-size: 0.82rem;
  color: var(--crimson);
  background: #fbe8e6;
  padding: 0.3rem 0.45rem;
  border-radius: 4px;
}
.death-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
}
</style>
