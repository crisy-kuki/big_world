<script setup lang="ts">
import { computed } from 'vue';
import { DOMAIN_LABELS, SOCIAL_CLASS_LABELS } from '@/engine/constants';
import RollConfirmBar from '@/ui/components/RollConfirmBar.vue';
import { useGameStore } from '@/ui/store/useGameStore';
import type { WorldDomain } from '@/types/world';

const store = useGameStore();
const domains: WorldDomain[] = ['weather', 'war', 'wildlife', 'health'];

const save = computed(() => store.worldSave.value!);
const pc = computed(() => store.activeCharacter.value!);
const infancy = computed(() => save.value.infancyState!);
const age = computed(() => save.value.year - pc.value.birthYear);
</script>

<template>
  <div class="infancy-page">
    <header class="infancy-topbar">
      <div>
        <span class="badge">第 {{ save.generation }} 世 · 幼年期</span>
        <strong class="serif" style="margin-left: 0.6rem;">{{ save.worldTitle }}</strong>
      </div>
      <div style="display: flex; gap: 0.5rem;">
        <button
          v-if="save.generation >= 2 && !save.pendingRoll"
          class="gold"
          @click="store.infancySkip()"
        >
          跳过幼年期（自动结算身世卡）
        </button>
        <button @click="store.exitToTitle()">返回标题</button>
      </div>
    </header>

    <div v-if="store.errorMessage.value" class="error-banner">
      {{ store.errorMessage.value }}
    </div>

    <section class="card infancy-status">
      <div>
        <h2 class="serif" style="margin: 0 0 0.25rem;">{{ pc.name }}（{{ age }} 岁）</h2>
        <div class="muted">
          出身：{{ SOCIAL_CLASS_LABELS[pc.socialClass] }} ·
          家境：{{ '★'.repeat(infancy.familyWealth) }}{{ '☆'.repeat(5 - infancy.familyWealth) }} ·
          命运点：{{ pc.fatePoints }} ·
          第 {{ infancy.round }} / {{ infancy.totalRounds }} 轮
        </div>
      </div>
      <div v-if="pc.conditions.length > 0" class="muted">
        旧伤/病根：{{ pc.conditions.map((c) => c.name).join('、') }}
      </div>
    </section>

    <section class="card infancy-story">
      <h3 class="serif" style="margin-top: 0;">当下处境</h3>
      <p style="white-space: pre-line;">{{ infancy.lastRoundText }}</p>

      <div v-if="infancy.highlights.length > 0" class="highlights">
        <span class="muted">幼年记事：</span>
        <span v-for="(h, idx) in infancy.highlights" :key="idx" class="badge">{{ h }}</span>
      </div>
    </section>

    <RollConfirmBar
      v-if="save.pendingRoll"
      :pending-roll="save.pendingRoll"
      :fate-points="pc.fatePoints"
      @resolve="store.resolveRoll"
    />

    <section v-else class="card">
      <template v-if="infancy.pendingChoicePrompt && infancy.pendingChoiceOptions">
        <h3 class="serif" style="margin-top: 0;">{{ infancy.pendingChoicePrompt }}</h3>
        <div class="choice-grid">
          <button
            v-for="opt in infancy.pendingChoiceOptions"
            :key="opt.id"
            class="primary"
            @click="store.infancyChoose(opt.domain, opt.id)"
          >
            {{ opt.label }}（掷 {{ DOMAIN_LABELS[opt.domain] }}）
          </button>
        </div>
      </template>

      <template v-else>
        <h3 class="serif" style="margin-top: 0;">择一领域掷骰，观大环境之变</h3>
        <p class="muted">幼年尚不能自主，掷骰将决定这一阶段天地、世道、生灵或体魄的走势（幼年不会致死）。</p>
        <div class="domain-grid">
          <button
            v-for="d in domains"
            :key="d"
            @click="store.infancyChoose(d)"
          >
            <strong>{{ DOMAIN_LABELS[d] }}</strong>
          </button>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.infancy-page {
  max-width: 820px;
  margin: 0 auto;
  padding: 1.5rem 1.2rem 3rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.infancy-topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.infancy-status {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.6rem;
}
.highlights {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
  margin-top: 0.8rem;
  padding-top: 0.6rem;
  border-top: 1px solid var(--border);
}
.domain-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 0.7rem;
}
.domain-grid button {
  padding: 0.9rem;
}
.choice-grid {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
</style>
