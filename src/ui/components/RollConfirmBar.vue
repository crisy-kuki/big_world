<script setup lang="ts">
import {
  ATTRIBUTE_LABELS,
  DIFFICULTY_LABELS,
  ROLL_TIER_LABELS,
  SKILL_LABELS,
} from '@/engine/constants';
import type { PendingRoll } from '@/types/world';

const props = defineProps<{
  pendingRoll: PendingRoll;
  fatePoints: number;
}>();

const emit = defineEmits<{
  (e: 'resolve', decision: 'accept' | 'reroll' | 'shift_tier'): void;
}>();
</script>

<template>
  <section class="roll-bar card">
    <div class="roll-header">
      <div>
        <strong class="serif">{{ props.pendingRoll.label }}</strong>
        <span class="muted" style="margin-left: 0.6rem;">
          {{ ATTRIBUTE_LABELS[props.pendingRoll.attribute] }}
          <template v-if="props.pendingRoll.skill">
            + {{ SKILL_LABELS[props.pendingRoll.skill] }}
          </template>
          · {{ DIFFICULTY_LABELS[props.pendingRoll.difficulty] }}（DC {{ props.pendingRoll.dc }}）
        </span>
      </div>
      <span class="badge" :class="props.pendingRoll.tier">
        {{ ROLL_TIER_LABELS[props.pendingRoll.tier] }}
      </span>
    </div>

    <div class="roll-numbers">
      <span>掷骰：<strong>d20 = {{ props.pendingRoll.rawD20 }}</strong></span>
      <span>修正：<strong>{{ props.pendingRoll.modifier >= 0 ? `+${props.pendingRoll.modifier}` : props.pendingRoll.modifier }}</strong></span>
      <span>总计：<strong>{{ props.pendingRoll.total }}</strong> / DC {{ props.pendingRoll.dc }}</span>
      <span class="muted">当前命运点：{{ props.fatePoints }}</span>
    </div>

    <p class="roll-preview">{{ props.pendingRoll.preview[props.pendingRoll.tier] }}</p>

    <div class="roll-actions">
      <button class="primary" @click="emit('resolve', 'accept')">确认结果</button>
      <button
        class="gold"
        :disabled="!props.pendingRoll.canUseFate || props.fatePoints <= 0"
        @click="emit('resolve', 'reroll')"
      >
        耗 1 命运点 · 重掷一次
      </button>
      <button
        class="gold"
        :disabled="!props.pendingRoll.canUseFate || props.fatePoints <= 0 || props.pendingRoll.tier === 'crit_success'"
        @click="emit('resolve', 'shift_tier')"
      >
        耗 1 命运点 · 结果升一档
      </button>
    </div>
  </section>
</template>

<style scoped>
.roll-bar {
  border-color: var(--gold);
  background: #fdf9ef;
}
.roll-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.45rem;
}
.roll-numbers {
  display: flex;
  flex-wrap: wrap;
  gap: 1.1rem;
  font-size: 0.92rem;
  margin-bottom: 0.4rem;
}
.roll-preview {
  margin: 0.3rem 0 0.75rem;
  color: var(--ink-secondary);
  font-size: 0.92rem;
}
.roll-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}
</style>
