<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import {
  ATTRIBUTE_LABELS,
  DIFFICULTY_LABELS,
  ROLL_TIER_LABELS,
  SKILL_LABELS,
} from '@/engine/constants';
import {
  playCritFailure,
  playCritSuccess,
  playDiceRoll,
  playPageTurn,
} from '@/ui/audio/soundEffects';
import type { PendingRoll } from '@/types/world';

const props = defineProps<{
  pendingRoll: PendingRoll;
  fatePoints: number;
  disabled?: boolean;
  innerVoice?: string | null;
}>();

const emit = defineEmits<{
  (e: 'resolve', decision: 'accept' | 'reroll' | 'shift_tier' | 'push', rollId: string): void;
}>();

// Brief guard when a new chained roll (e.g. near_death) replaces an older roll so a double-click cannot skip it
const rollCoolingDown = ref(false);
// Non-blocking 240ms dice settle animation state (can be skipped/acted upon immediately)
const settling = ref(true);
let cooldownTimer: ReturnType<typeof setTimeout> | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let critSfxTimer: ReturnType<typeof setTimeout> | undefined;

function startSettleAnim() {
  settling.value = true;
  clearTimeout(settleTimer);
  clearTimeout(critSfxTimer);
  playDiceRoll();
  const tier = props.pendingRoll.tier;
  if (tier === 'crit_success' || tier === 'crit_failure') {
    critSfxTimer = setTimeout(() => {
      if (tier === 'crit_success') playCritSuccess();
      else playCritFailure();
    }, 150);
  }
  settleTimer = setTimeout(() => {
    settling.value = false;
  }, 240);
}

startSettleAnim();

watch(
  () => props.pendingRoll.rollId,
  (nextId, prevId) => {
    startSettleAnim();
    if (prevId && nextId !== prevId) {
      rollCoolingDown.value = true;
      clearTimeout(cooldownTimer);
      cooldownTimer = setTimeout(() => {
        rollCoolingDown.value = false;
      }, 280);
    }
  },
);

onBeforeUnmount(() => {
  clearTimeout(cooldownTimer);
  clearTimeout(settleTimer);
  clearTimeout(critSfxTimer);
});

function trigger(decision: 'accept' | 'reroll' | 'shift_tier' | 'push') {
  if (props.disabled || rollCoolingDown.value) return;
  settling.value = false;
  if (decision === 'accept') {
    playPageTurn();
  }
  emit('resolve', decision, props.pendingRoll.rollId);
}
</script>

<template>
  <section
    class="roll-bar card"
    :class="{
      'is-settling': settling,
      'is-crit-success': props.pendingRoll.tier === 'crit_success',
      'is-crit-failure': props.pendingRoll.tier === 'crit_failure',
    }"
  >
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
      <span class="badge roll-tier-badge" :class="[props.pendingRoll.tier, { pop: settling }]">
        {{ props.pendingRoll.tier === 'crit_success' ? '✦ ' : props.pendingRoll.tier === 'crit_failure' ? '✕ ' : '' }}{{ ROLL_TIER_LABELS[props.pendingRoll.tier] }}
      </span>
    </div>

    <div class="roll-numbers">
      <template v-if="props.pendingRoll.d20Rolls && props.pendingRoll.rollMode === 'advantage'">
        <span class="badge crit_success">优势 2d20 取高</span>
        <span>
          掷骰：<strong class="die-face" :class="{ settling }">({{ props.pendingRoll.d20Rolls[0] }}, {{ props.pendingRoll.d20Rolls[1] }} → {{ props.pendingRoll.rawD20 }})</strong>
        </span>
      </template>
      <template v-else-if="props.pendingRoll.d20Rolls && props.pendingRoll.rollMode === 'disadvantage'">
        <span class="badge crit_failure">劣势 2d20 取低</span>
        <span>
          掷骰：<strong class="die-face" :class="{ settling }">({{ props.pendingRoll.d20Rolls[0] }}, {{ props.pendingRoll.d20Rolls[1] }} → {{ props.pendingRoll.rawD20 }})</strong>
        </span>
      </template>
      <span v-else>掷骰：<strong class="die-face" :class="{ settling }">d20 = {{ props.pendingRoll.rawD20 }}</strong></span>
      <span>修正：<strong>{{ props.pendingRoll.modifier >= 0 ? `+${props.pendingRoll.modifier}` : props.pendingRoll.modifier }}</strong></span>
      <span>总计：<strong>{{ props.pendingRoll.total }}</strong> / DC {{ props.pendingRoll.dc }}</span>
      <span class="muted">当前命运点：{{ props.fatePoints }}</span>
    </div>

    <div
      v-if="
        (props.pendingRoll.advantageReasons && props.pendingRoll.advantageReasons.length > 0) ||
        (props.pendingRoll.disadvantageReasons && props.pendingRoll.disadvantageReasons.length > 0)
      "
      class="roll-notes"
    >
      <span class="muted">情境触发：</span>
      <span
        v-for="(reason, i) in props.pendingRoll.advantageReasons ?? []"
        :key="`adv_${i}`"
        class="badge crit_success"
      >
        优势 · {{ reason }}
      </span>
      <span
        v-for="(reason, i) in props.pendingRoll.disadvantageReasons ?? []"
        :key="`dis_${i}`"
        class="badge crit_failure"
      >
        劣势 · {{ reason }}
      </span>
      <span
        v-if="
          (props.pendingRoll.advantageReasons?.length ?? 0) > 0 &&
          (props.pendingRoll.disadvantageReasons?.length ?? 0) > 0
        "
        class="badge"
      >
        优劣相抵 → 平骰
      </span>
      <span
        v-if="props.pendingRoll.rollMode === 'disadvantage' && props.pendingRoll.context?.traitDisadvantage"
        class="badge"
      >
        顺从性格掣肘：直接确认可获 +1 命运点
      </span>
    </div>

    <div v-if="props.pendingRoll.contested" class="roll-contested">
      <span class="badge">对抗检定</span>
      <span>
        对手【{{ props.pendingRoll.contested.opponentName }}】：d20 =
        <strong>{{ props.pendingRoll.contested.opponentRawD20 }}</strong>
        {{ props.pendingRoll.contested.opponentModifier >= 0 ? `+${props.pendingRoll.contested.opponentModifier}` : props.pendingRoll.contested.opponentModifier }}
        = <strong>{{ props.pendingRoll.contested.opponentTotal }}</strong>（平局守方胜，你需 ≥ {{ props.pendingRoll.dc }}）
      </span>
    </div>

    <div
      v-if="props.pendingRoll.dcModifierNotes && props.pendingRoll.dcModifierNotes.length > 0"
      class="roll-notes"
    >
      <span class="muted">难度修正来源：</span>
      <span v-for="(note, i) in props.pendingRoll.dcModifierNotes" :key="i" class="badge">
        {{ note }}
      </span>
    </div>

    <p v-if="props.innerVoice" class="roll-inner-voice">{{ props.innerVoice }}</p>
    <p class="roll-preview">{{ props.pendingRoll.preview[props.pendingRoll.tier] }}</p>

    <div class="roll-actions">
      <button class="primary" :disabled="props.disabled || rollCoolingDown" @click="trigger('accept')">
        确认结果 <span class="kbd-hint">Enter</span>
      </button>
      <button
        v-if="
          props.pendingRoll.canPush &&
          !props.pendingRoll.pushed &&
          !props.pendingRoll.fateUsed &&
          props.pendingRoll.tier === 'failure'
        "
        class="danger"
        :disabled="props.disabled || rollCoolingDown"
        title="不消耗命运点硬搏重掷一次；若重掷仍失败则强制升级为大失败并额外受伤"
        @click="trigger('push')"
      >
        孤注一掷 · 0消耗重掷（再败升大失败）
      </button>
      <button
        class="gold"
        :disabled="props.disabled || rollCoolingDown || !props.pendingRoll.canUseFate || props.fatePoints <= 0"
        @click="trigger('reroll')"
      >
        耗 1 命运点 · 重掷一次
      </button>
      <button
        class="gold"
        :disabled="props.disabled || rollCoolingDown || !props.pendingRoll.canUseFate || props.fatePoints <= 0 || props.pendingRoll.tier === 'crit_success'"
        @click="trigger('shift_tier')"
      >
        耗 1 命运点 · 结果升一档
      </button>
    </div>
  </section>
</template>

<style scoped>
.roll-bar {
  border-color: var(--gold);
  background: var(--bg-warm-banner);
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.roll-bar.is-crit-success {
  border-color: var(--jade);
  background: var(--badge-crit-ok-bg);
  box-shadow: 0 0 0 2px rgba(44, 122, 75, 0.22);
}
.roll-bar.is-crit-failure {
  border-color: var(--crimson);
  background: var(--badge-crit-fail-bg);
  box-shadow: 0 0 0 2px rgba(158, 42, 32, 0.2);
}
.roll-bar.is-crit-failure.is-settling {
  animation: critShake 0.24s ease-out;
}
.die-face {
  display: inline-block;
  padding: 0 0.25rem;
  border-radius: 4px;
}
.die-face.settling {
  animation: diceSettle 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  background: rgba(204, 148, 32, 0.2);
}
.roll-tier-badge.pop {
  animation: badgePop 0.24s ease-out;
}
.kbd-hint {
  margin-left: 0.35rem;
  font-size: 0.72rem;
  opacity: 0.78;
}
@keyframes diceSettle {
  0% {
    transform: translateY(-4px) scale(1.18);
    opacity: 0.45;
  }
  65% {
    transform: translateY(1px) scale(0.96);
    opacity: 1;
  }
  100% {
    transform: translateY(0) scale(1);
  }
}
@keyframes badgePop {
  0% {
    transform: scale(0.82);
  }
  70% {
    transform: scale(1.08);
  }
  100% {
    transform: scale(1);
  }
}
@keyframes critShake {
  0%, 100% {
    transform: translateX(0);
  }
  25% {
    transform: translateX(-3px);
  }
  55% {
    transform: translateX(3px);
  }
  80% {
    transform: translateX(-1px);
  }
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
.roll-contested,
.roll-notes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.84rem;
  margin-bottom: 0.35rem;
  color: var(--ink-secondary);
}
.roll-inner-voice {
  margin: 0.25rem 0 0.3rem;
  padding: 0.26rem 0.55rem;
  border-left: 2px solid var(--slate);
  background: var(--bg-dialogue);
  color: var(--ink-secondary);
  font-size: 0.84rem;
  font-style: italic;
  border-radius: 0 4px 4px 0;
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
