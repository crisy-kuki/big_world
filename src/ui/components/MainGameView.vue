<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  ATTRIBUTE_LABELS,
  DIFFICULTY_LABELS,
  ROLL_TIER_LABELS,
  SEASON_LABELS,
  SKILL_LABELS,
  SOCIAL_CLASS_LABELS,
} from '@/engine/constants';
import type { SceneAction } from '@/types/scene';
import AiSettingsModal from '@/ui/components/AiSettingsModal.vue';
import CharacterPanels from '@/ui/components/CharacterPanels.vue';
import LegacyAndSaveModal from '@/ui/components/LegacyAndSaveModal.vue';
import LocalMapCanvas from '@/ui/components/LocalMapCanvas.vue';
import RollConfirmBar from '@/ui/components/RollConfirmBar.vue';
import WorldCodexModal from '@/ui/components/WorldCodexModal.vue';
import WorldMapCanvas from '@/ui/components/WorldMapCanvas.vue';
import { useGameStore } from '@/ui/store/useGameStore';

const store = useGameStore();
const mapMode = ref<'world' | 'local'>('world');
const showCharPanel = ref(false);
const showLegacyModal = ref(false);
const showAiModal = ref(false);
const showCodexModal = ref(false);

function openCodex() {
  store.clearUnreadCodex();
  showCodexModal.value = true;
}
const freeInputText = ref('');
const logContainerRef = ref<HTMLElement | null>(null);

const save = computed(() => store.worldSave.value!);
const pc = computed(() => store.activeCharacter.value!);
const scene = computed(() => store.currentScene.value!);
const age = computed(() => save.value.year - pc.value.birthYear);
const hpPercent = computed(() => Math.max(0, Math.min(100, Math.round((pc.value.hp / pc.value.maxHp) * 100))));
const actionsLocked = computed(
  () => save.value.pendingRoll !== null || save.value.phase === 'passing_years' || store.freeActionBusy.value,
);
const canUseFreeInput = computed(
  () => store.aiReady.value && save.value.phase === 'adult' && !actionsLocked.value,
);

async function handleSubmitFreeInput() {
  const txt = freeInputText.value.trim();
  if (!txt || !canUseFreeInput.value) return;
  const ok = await store.submitFreeAction(txt);
  if (ok) freeInputText.value = '';
}

watch(
  () => save.value.narrativeLog.length,
  async () => {
    await nextTick();
    if (logContainerRef.value) {
      logContainerRef.value.scrollTop = logContainerRef.value.scrollHeight;
    }
  },
);

function actionTag(action: SceneAction): string {
  const parts: string[] = [];
  if (action.skill) parts.push(SKILL_LABELS[action.skill]);
  else if (action.attribute) parts.push(ATTRIBUTE_LABELS[action.attribute]);
  if (action.difficulty) parts.push(DIFFICULTY_LABELS[action.difficulty]);
  if (action.costMoney) parts.push(`${action.costMoney}钱`);
  if (action.costDays) parts.push(`${action.costDays}日`);
  return parts.join('·');
}

async function handleAction(action: SceneAction) {
  if (action.disabled || actionsLocked.value) return;
  if (action.kind === 'accept_quest') {
    await store.dispatch({ type: 'ACCEPT_QUEST', offer: action.payload.offer as never });
  } else if (action.kind === 'quest') {
    await store.dispatch({
      type: 'QUEST_OPTION',
      questId: String(action.payload.questId),
      optionId: String(action.payload.optionId),
    });
  } else if (action.kind === 'combat') {
    await store.dispatch({ type: 'COMBAT_ACTION', stance: action.payload.stance as never });
  } else if (action.kind === 'aftermath') {
    await store.dispatch({ type: 'AFTERMATH_ACTION', verb: action.payload.verb as never });
  } else if (action.kind === 'trace') {
    await store.dispatch({
      type: 'INTERACT_TRACE',
      traceId: String(action.payload.traceId),
      verb: action.payload.verb as never,
    });
  } else if (action.kind === 'rest') {
    await store.dispatch({ type: 'REST' });
  } else if (action.kind === 'heal') {
    await store.dispatch({ type: 'HEAL' });
  } else if (action.kind === 'odd_job') {
    await store.dispatch({ type: 'ODD_JOB' });
  } else if (action.kind === 'passing_years') {
    await store.dispatch({ type: 'START_PASSING_YEARS' });
  }
}
</script>

<template>
  <div class="game-shell">
    <!-- 顶部栏 -->
    <header class="topbar">
      <div class="top-left">
        <strong class="serif">{{ save.worldTitle }}</strong>
        <span class="badge">{{ save.year }} 年 · {{ SEASON_LABELS[save.season] }}</span>
        <span class="badge">第 {{ save.generation }} 世</span>
        <span v-if="save.phase === 'combat'" class="badge crit_failure">交锋中</span>
        <span v-else-if="save.phase === 'aftermath'" class="badge failure">后事决断</span>
      </div>
      <div class="top-right">
        <button @click="showAiModal = true">
          AI：{{ store.aiStatusLabel.value }}
        </button>
        <button :class="{ gold: store.unreadCodexCards.value > 0 }" @click="openCodex">
          世界书 / 卡片
          <span v-if="store.unreadCodexCards.value > 0" class="badge crit_success" style="margin-left: 0.25rem;">
            +{{ store.unreadCodexCards.value }}
          </span>
        </button>
        <button @click="showCharPanel = true">角色 / 关系 / 委托</button>
        <button @click="showLegacyModal = true">历代 / 传说 / 存档</button>
      </div>
    </header>

    <div v-if="store.errorMessage.value" class="error-banner" style="margin: 0.4rem 1rem 0;">
      {{ store.errorMessage.value }}
    </div>
    <div v-else-if="store.aiNotice.value" class="ai-notice">
      <span>AI 降级提示：{{ store.aiNotice.value }}</span>
      <button style="padding: 0.12rem 0.5rem; font-size: 0.78rem;" @click="store.clearAiNotice()">知道了</button>
    </div>

    <!-- 中部两栏：左（地图 + 角色简况） / 右（滚动叙事记录） -->
    <div class="main-grid">
      <aside class="left-col">
        <section class="card map-card">
          <div class="map-tabs">
            <button
              :class="{ primary: mapMode === 'world' }"
              style="padding: 0.25rem 0.65rem; font-size: 0.84rem;"
              @click="mapMode = 'world'"
            >
              世界地图
            </button>
            <button
              :class="{ primary: mapMode === 'local' }"
              style="padding: 0.25rem 0.65rem; font-size: 0.84rem;"
              @click="mapMode = 'local'"
            >
              局部地图（{{ scene.locationName }}）
            </button>
          </div>

          <WorldMapCanvas
            v-if="mapMode === 'world'"
            :save="save"
            :disabled="actionsLocked || save.phase !== 'adult'"
            @zoom-local="mapMode = 'local'"
            @travel="(dest) => store.dispatch({ type: 'TRAVEL', destLocationId: dest })"
          />
          <LocalMapCanvas
            v-else
            :save="save"
            :disabled="actionsLocked || save.phase !== 'adult'"
            @back-world="mapMode = 'world'"
            @interact-building="(bid) => store.dispatch({ type: 'INTERACT_BUILDING', buildingId: bid })"
            @talk-npc="(nid, intent) => store.dispatch({ type: 'TALK_NPC', npcId: nid, intent })"
            @interact-trace="(tid, verb) => store.dispatch({ type: 'INTERACT_TRACE', traceId: tid, verb })"
          />
        </section>

        <section class="card char-brief">
          <div class="brief-head">
            <strong class="serif">{{ pc.name }}</strong>
            <span class="muted">{{ age }} 岁 · {{ SOCIAL_CLASS_LABELS[pc.socialClass] }}{{ pc.occupation }}</span>
          </div>

          <div class="hp-row">
            <span>健康 {{ pc.hp }} / {{ pc.maxHp }}</span>
            <div class="hp-bar">
              <div class="hp-fill" :style="{ width: `${hpPercent}%` }"></div>
            </div>
          </div>

          <div class="stats-row">
            <span>银钱：<strong>{{ pc.money }}</strong> 钱</span>
            <span>名声：<strong>{{ pc.reputation }}</strong></span>
            <span>命运点：<strong>{{ pc.fatePoints }}</strong></span>
          </div>

          <div v-if="pc.wish" class="wish-line">
            <span class="badge">{{ pc.wish.completed ? '夙愿已成' : '心愿' }}</span>
            <span>{{ pc.wish.title }}</span>
          </div>
        </section>
      </aside>

      <section class="right-col card">
        <div class="scene-banner">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;">
            <h2 class="serif" style="margin: 0 0 0.25rem;">{{ scene.heading }}</h2>
            <div v-if="store.sceneStreaming.value" style="display: flex; align-items: center; gap: 0.45rem;">
              <span class="badge success">AI 执笔中…</span>
              <button style="padding: 0.15rem 0.5rem; font-size: 0.78rem;" @click="store.skipSceneStream()">
                跳过等待
              </button>
            </div>
          </div>
          <p style="margin: 0; white-space: pre-line;">
            {{ scene.narration }}<span v-if="store.sceneStreaming.value" class="stream-cursor">▍</span>
          </p>
        </div>

        <div ref="logContainerRef" class="narrative-scroll">
          <div
            v-for="entry in save.narrativeLog.slice(-60)"
            :key="entry.id"
            class="nar-item"
            :class="entry.kind"
          >
            <span class="nar-date">{{ entry.year }}年{{ SEASON_LABELS[entry.season] }}</span>
            <span class="nar-text">{{ entry.text }}</span>
          </div>
        </div>
      </section>
    </div>

    <!-- 底部行动栏 / pendingRoll 确认条 / 流年结算条 -->
    <footer class="bottom-bar">
      <RollConfirmBar
        v-if="save.pendingRoll"
        :pending-roll="save.pendingRoll"
        :fate-points="pc.fatePoints"
        @resolve="store.resolveRoll"
      />

      <section v-else-if="save.phase === 'passing_years' && save.passingYearsState" class="card passing-bar">
        <div>
          <strong class="serif">流年已过（{{ save.passingYearsState.yearsAdvanced }} 年）</strong>
          <p class="muted" style="margin: 0.25rem 0 0;">
            {{ save.passingYearsState.eventsTriggered.length > 0 ? `期间风波：${save.passingYearsState.eventsTriggered.join('；')}` : '岁序更迭，风波暂息。' }}
          </p>
        </div>
        <button class="primary" @click="store.dispatch({ type: 'CONFIRM_PASSING_YEARS' })">
          继续前路
        </button>
      </section>

      <section v-else class="card action-dock">
        <div class="action-buttons">
          <button
            v-for="act in scene.actions"
            :key="act.id"
            :class="{ primary: act.kind === 'quest' || act.kind === 'combat' || act.kind === 'aftermath' }"
            :disabled="act.disabled"
            :title="act.disabled ? act.disabledReason : ''"
            @click="handleAction(act)"
          >
            <span>{{ act.label }}</span>
            <span v-if="actionTag(act)" class="act-tag">{{ actionTag(act) }}</span>
          </button>
        </div>

        <div class="free-input-row">
          <label class="muted" style="white-space: nowrap;">其他行动：</label>
          <input
            v-model="freeInputText"
            type="text"
            :disabled="!canUseFreeInput"
            :placeholder="
              store.aiReady.value
                ? save.phase === 'adult'
                  ? '输入你想采取的创意行动（例：悄悄割断马缰引开守卫）…'
                  : '当前特殊阶段请使用上方选项。'
                : '在顶栏「AI 设置」中启用 DeepSeek 或本地千问后可输入自由行动。'
            "
            style="flex: 1;"
            @keyup.enter="handleSubmitFreeInput"
          />
          <button
            v-if="store.freeActionBusy.value"
            type="button"
            @click="store.cancelFreeAction()"
          >
            解析中…（取消）
          </button>
          <button
            v-else
            type="button"
            class="gold"
            :disabled="!canUseFreeInput || !freeInputText.trim()"
            @click="handleSubmitFreeInput"
          >
            尝试此举
          </button>
          <div v-if="save.lastResolvedRoll" class="last-roll">
            <span class="badge" :class="save.lastResolvedRoll.tier">
              上回掷骰 {{ save.lastResolvedRoll.rawD20 }}
              ({{ save.lastResolvedRoll.total }}/{{ save.lastResolvedRoll.dc }})
              · {{ ROLL_TIER_LABELS[save.lastResolvedRoll.tier] }}
            </span>
          </div>
        </div>
      </section>
    </footer>

    <CharacterPanels
      v-if="showCharPanel"
      :save="save"
      @close="showCharPanel = false"
      @open-codex="showCharPanel = false; openCodex()"
    />
    <WorldCodexModal v-if="showCodexModal" @close="showCodexModal = false" />
    <LegacyAndSaveModal v-if="showLegacyModal" @close="showLegacyModal = false" />
    <AiSettingsModal v-if="showAiModal" @close="showAiModal = false" />
  </div>
</template>

<style scoped>
.game-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  max-width: 1360px;
  margin: 0 auto;
  padding: 0.7rem 1rem 0.85rem;
  gap: 0.65rem;
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.top-left,
.top-right {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.main-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 420px 1fr;
  gap: 0.8rem;
}
@media (max-width: 960px) {
  .game-shell {
    height: auto;
    min-height: 100vh;
  }
  .main-grid {
    grid-template-columns: 1fr;
  }
}
.left-col {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  min-height: 0;
}
.map-card {
  padding: 0.75rem;
}
.map-tabs {
  display: flex;
  gap: 0.45rem;
  margin-bottom: 0.55rem;
}
.char-brief {
  padding: 0.8rem 0.95rem;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.brief-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.hp-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.86rem;
}
.hp-bar {
  flex: 1;
  height: 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 999px;
  overflow: hidden;
}
.hp-fill {
  height: 100%;
  background: var(--jade);
  transition: width 0.2s;
}
.stats-row {
  display: flex;
  justify-content: space-between;
  font-size: 0.88rem;
}
.wish-line {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.86rem;
  padding-top: 0.35rem;
  border-top: 1px dashed var(--border);
}
.right-col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0.9rem 1.1rem;
}
.scene-banner {
  padding-bottom: 0.75rem;
  margin-bottom: 0.75rem;
  border-bottom: 1px solid var(--border);
}
.narrative-scroll {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding-right: 0.3rem;
}
.nar-item {
  font-size: 0.93rem;
  line-height: 1.65;
  padding: 0.4rem 0.55rem;
  border-radius: 6px;
  background: var(--bg-panel);
  white-space: pre-line;
}
.nar-item.event {
  background: #f8efd9;
  border-left: 3px solid var(--gold);
}
.nar-item.dialogue {
  background: #edf3f5;
  border-left: 3px solid var(--slate);
}
.nar-item.system {
  background: transparent;
  color: var(--ink-secondary);
  font-size: 0.86rem;
}
.nar-date {
  font-size: 0.78rem;
  color: var(--ink-muted);
  margin-right: 0.55rem;
}
.action-dock {
  padding: 0.75rem 0.95rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.action-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.act-tag {
  margin-left: 0.4rem;
  font-size: 0.78rem;
  opacity: 0.82;
}
.free-input-row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  flex-wrap: wrap;
}
.passing-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  background: #fdf9ef;
  border-color: var(--gold);
}
.ai-notice {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.75rem;
  background: #f8efd9;
  border: 1px solid var(--gold);
  border-radius: 6px;
  font-size: 0.85rem;
  color: #6b470c;
}
.stream-cursor {
  display: inline-block;
  color: var(--gold);
  margin-left: 2px;
}
</style>
