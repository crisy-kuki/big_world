<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  applyNpcFreeChatOutcome,
  NPC_FREE_CHAT_LIMIT,
  NPC_FREE_CHAT_MAX_TURNS,
  sendNpcFreeChatWithAi,
  type NpcChatTurn,
} from '@/ai/npcChat';
import { SOCIAL_CLASS_LABELS } from '@/engine/constants';
import { useGameStore } from '@/ui/store/useGameStore';

const props = defineProps<{
  npcId: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useGameStore();
const save = computed(() => store.worldSave.value!);
const npc = computed(() => save.value.characters[props.npcId]);
const pc = computed(() => store.activeCharacter.value!);

const turns = ref<NpcChatTurn[]>([]);
const inputText = ref('');
const sending = ref(false);
const statusNote = ref('');
let abortCtrl: AbortController | null = null;

const playerTurnsUsed = computed(() => turns.value.filter((t) => t.role === 'player').length);
const turnsLeft = computed(() => Math.max(0, NPC_FREE_CHAT_MAX_TURNS - playerTurnsUsed.value));
const currentAffinity = computed(
  () => pc.value.relationships.find((r) => r.targetId === props.npcId)?.affinity ?? 0,
);

function cancelSend() {
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
  sending.value = false;
  statusNote.value = '已取消本次搭话。';
}

async function handleSend() {
  if (sending.value) {
    cancelSend();
    return;
  }
  const msg = inputText.value.trim();
  if (!msg || turnsLeft.value <= 0 || !store.aiReady.value || !npc.value) return;

  const ctrl = new AbortController();
  abortCtrl = ctrl;
  sending.value = true;
  statusNote.value = '';
  const snapshotSave = save.value;
  const saveId = snapshotSave.id;

  try {
    const res = await sendNpcFreeChatWithAi(
      snapshotSave,
      props.npcId,
      msg,
      turns.value,
      store.eraPack.value,
      store.aiConfig.value,
      { signal: ctrl.signal },
    );
    if (ctrl.signal.aborted || res.cancelled || store.worldSave.value?.id !== saveId) {
      return;
    }
    if (!res.outcome) {
      statusNote.value = res.fallbackReason ?? '对方一时未能作答。';
      return;
    }
    const safeMsg = msg.replace(/<\/?\s*player_utterance\b[^>]*>/gi, '').trim();
    turns.value = [
      ...turns.value,
      { role: 'player', text: safeMsg },
      {
        role: 'npc',
        text: res.outcome.reply,
        affinityDelta: res.outcome.affinityDelta,
        revealedClue: res.outcome.revealedClue,
      },
    ];
    inputText.value = '';
    if (res.fallbackReason) {
      statusNote.value = res.fallbackReason;
    }
    const latest = store.worldSave.value;
    if (latest && latest.id === saveId) {
      const updated = applyNpcFreeChatOutcome(latest, props.npcId, msg, res.outcome);
      await store.persist(updated);
    }
  } catch (err) {
    if (!ctrl.signal.aborted) {
      statusNote.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (abortCtrl === ctrl) {
      abortCtrl = null;
      sending.value = false;
    }
  }
}

onBeforeUnmount(() => {
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
});
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div v-if="npc" class="modal-card card chat-drawer">
      <header class="modal-header">
        <div>
          <strong class="serif" style="font-size: 1.05rem;">与「{{ npc.name }}」自由搭话</strong>
          <span class="badge" style="margin-left: 0.4rem;">
            {{ SOCIAL_CLASS_LABELS[npc.socialClass] }}·{{ npc.occupation }}
          </span>
          <span class="muted" style="margin-left: 0.45rem; font-size: 0.82rem;">
            当前好感 {{ currentAffinity }} · 剩余 {{ turnsLeft }}/{{ NPC_FREE_CHAT_MAX_TURNS }} 轮
          </span>
        </div>
        <button @click="emit('close')">关闭</button>
      </header>

      <div class="muted" style="font-size: 0.82rem; margin-bottom: 0.5rem;">
        性格：{{ npc.traits.join('、') || '沉稳' }} ｜ 自由对话仅限轻微好感变动（±5）或套出一条把柄线索，不会越权改写生死与银钱。
      </div>

      <div class="chat-log">
        <p v-if="turns.length === 0" class="muted" style="margin: 0.5rem 0;">
          {{ npc.name }}抬眼打量你：“不知阁下有何见教？”
        </p>
        <div
          v-for="(t, i) in turns"
          :key="i"
          class="chat-bubble"
          :class="t.role"
        >
          <div class="bubble-who">{{ t.role === 'player' ? pc.name : npc.name }}</div>
          <div class="bubble-text">{{ t.text }}</div>
          <div v-if="t.role === 'npc' && (t.affinityDelta || t.revealedClue)" class="bubble-meta">
            <span v-if="t.affinityDelta" class="badge" :class="t.affinityDelta > 0 ? 'crit_success' : 'crit_failure'">
              好感 {{ t.affinityDelta > 0 ? `+${t.affinityDelta}` : t.affinityDelta }}
            </span>
            <span v-if="t.revealedClue" class="badge crit_success">
              线索入账：{{ t.revealedClue }}
            </span>
          </div>
        </div>
      </div>

      <p v-if="statusNote" class="muted" style="margin: 0.35rem 0; font-size: 0.82rem;">
        {{ statusNote }}
      </p>

      <div class="chat-input-row">
        <input
          v-model="inputText"
          type="text"
          :maxlength="NPC_FREE_CHAT_LIMIT"
          :disabled="sending || turnsLeft <= 0 || !store.aiReady.value"
          :placeholder="
            turnsLeft <= 0
              ? '本次搭话已满 3 轮，请先关闭或改日再叙。'
              : `输入想说的话（限 ${NPC_FREE_CHAT_LIMIT} 字）…`
          "
          style="flex: 1;"
          @keydown.enter="handleSend"
        />
        <span class="muted" style="font-size: 0.76rem;">
          {{ inputText.length }}/{{ NPC_FREE_CHAT_LIMIT }}
        </span>
        <button
          type="button"
          :class="sending ? 'danger' : 'primary'"
          :disabled="!sending && (turnsLeft <= 0 || !inputText.trim() || !store.aiReady.value)"
          @click="handleSend"
        >
          {{ sending ? '回应中…（取消）' : '开口搭话' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(25, 20, 14, 0.55);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  z-index: 60;
}
.chat-drawer {
  width: min(580px, 95vw);
  max-height: 82vh;
  display: flex;
  flex-direction: column;
}
.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 0.5rem;
}
.chat-log {
  flex: 1;
  min-height: 180px;
  max-height: 46vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.6rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.chat-bubble {
  padding: 0.45rem 0.65rem;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg-card);
  max-width: 90%;
}
.chat-bubble.player {
  align-self: flex-end;
  background: #fdf9ef;
  border-color: var(--gold);
}
.chat-bubble.npc {
  align-self: flex-start;
}
.bubble-who {
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--ink-muted);
  margin-bottom: 0.15rem;
}
.bubble-text {
  font-size: 0.9rem;
  line-height: 1.5;
  white-space: pre-line;
}
.bubble-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-top: 0.3rem;
}
.chat-input-row {
  display: flex;
  gap: 0.45rem;
  align-items: center;
  margin-top: 0.65rem;
}
</style>
