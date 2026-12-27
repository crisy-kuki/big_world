<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import {
  extractWorldBibleFromChat,
  sendWorldBibleChatTurn,
  WORLD_BIBLE_CHAT_INPUT_LIMIT,
  type WorldBibleChatTurn,
  type WorldBibleFormPatch,
  type WorldBibleFormSnapshot,
} from '@/ai/worldBibleChat';
import { useGameStore } from '@/ui/store/useGameStore';

const props = defineProps<{
  currentForm: WorldBibleFormSnapshot;
  turns: WorldBibleChatTurn[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'update:turns', turns: WorldBibleChatTurn[]): void;
  (e: 'apply-patch', patch: WorldBibleFormPatch, fillEmptyOnly: boolean): void;
}>();

const store = useGameStore();
const inputText = ref('');
const sending = ref(false);
const streamingReply = ref('');
const applying = ref(false);
const fillEmptyOnly = ref(false);
const statusNote = ref('');
const statusKind = ref<'info' | 'error' | 'ok'>('info');
const logRef = ref<HTMLElement | null>(null);

let chatAbort: AbortController | null = null;
let applyAbort: AbortController | null = null;

const starterPrompts = [
  '帮我一起构思一个有张力的朝代背景与核心矛盾',
  '帮我设计 3 个性格鲜明、互相牵制的地方群体',
  '结合我已填的内容，帮我构思 2 位关键人物与隐秘',
  '帮我定一下叙事文风基调和 2 条开局传闻',
];

const hasAssistantReply = computed(() => props.turns.some((t) => t.role === 'assistant'));

function scrollToBottom() {
  void nextTick(() => {
    if (logRef.value) {
      logRef.value.scrollTop = logRef.value.scrollHeight;
    }
  });
}

watch(
  () => [props.turns.length, streamingReply.value.length],
  () => scrollToBottom(),
);

function cancelAll(silent = false) {
  if (chatAbort) {
    chatAbort.abort();
    chatAbort = null;
  }
  if (applyAbort) {
    applyAbort.abort();
    applyAbort = null;
  }
  if (sending.value) {
    sending.value = false;
    streamingReply.value = '';
    if (!silent) {
      statusKind.value = 'info';
      statusNote.value = '已取消本次提问。';
    }
  }
  if (applying.value) {
    applying.value = false;
    if (!silent) {
      statusKind.value = 'info';
      statusNote.value = '已取消整理填入。';
    }
  }
}

async function handleSend(presetText?: string) {
  if (sending.value) {
    cancelAll();
    return;
  }
  const msg = (presetText ?? inputText.value).trim();
  if (!msg || !store.aiReady.value || applying.value) return;

  const ctrl = new AbortController();
  chatAbort = ctrl;
  sending.value = true;
  streamingReply.value = '';
  statusNote.value = '';
  const historyBefore = [...props.turns];
  const safeUserText = msg.replace(/<\/?\s*player_question\b[^>]*>/gi, '').trim().slice(0, WORLD_BIBLE_CHAT_INPUT_LIMIT);
  const withUser: WorldBibleChatTurn[] = [...historyBefore, { role: 'user', text: safeUserText }];
  emit('update:turns', withUser);
  if (!presetText) inputText.value = '';

  try {
    const res = await sendWorldBibleChatTurn(
      {
        userMessage: safeUserText,
        history: historyBefore,
        currentForm: props.currentForm,
        pack: store.eraPack.value,
      },
      store.aiConfig.value,
      {
        signal: ctrl.signal,
        onDelta: (chunk) => {
          if (ctrl.signal.aborted) return;
          streamingReply.value += chunk;
        },
      },
    );

    if (ctrl.signal.aborted || res.cancelled) {
      // Roll back the unanswered user bubble if aborted before getting a reply
      emit('update:turns', historyBefore);
      return;
    }
    if (res.usedFallback || !res.reply) {
      emit('update:turns', historyBefore);
      statusKind.value = 'error';
      statusNote.value = res.fallbackReason ?? 'AI 暂时未能回应，请稍后重试。';
      return;
    }

    emit('update:turns', [...withUser, { role: 'assistant', text: res.reply }]);
  } catch (err) {
    if (!ctrl.signal.aborted) {
      emit('update:turns', historyBefore);
      statusKind.value = 'error';
      statusNote.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (chatAbort === ctrl) {
      chatAbort = null;
      sending.value = false;
      streamingReply.value = '';
    }
  }
}

async function handleConfirmApply() {
  if (applying.value) {
    cancelAll();
    return;
  }
  if (!store.aiReady.value || !hasAssistantReply.value || sending.value) return;

  const ctrl = new AbortController();
  applyAbort = ctrl;
  applying.value = true;
  statusKind.value = 'info';
  statusNote.value = '正在按你们商定的方案整理为结构化设定并填入表单…';

  try {
    const res = await extractWorldBibleFromChat(
      {
        history: props.turns,
        currentForm: props.currentForm,
        pack: store.eraPack.value,
      },
      store.aiConfig.value,
      { signal: ctrl.signal },
    );

    if (ctrl.signal.aborted || res.cancelled) return;
    if (res.usedFallback || !res.patch) {
      statusKind.value = 'error';
      statusNote.value = res.fallbackReason ?? '整理商定稿失败，请重试。';
      return;
    }

    emit('apply-patch', res.patch, fillEmptyOnly.value);
  } catch (err) {
    if (!ctrl.signal.aborted) {
      statusKind.value = 'error';
      statusNote.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (applyAbort === ctrl) {
      applyAbort = null;
      applying.value = false;
    }
  }
}

function handleClearTurns() {
  if (sending.value || applying.value) return;
  emit('update:turns', []);
  statusNote.value = '';
}

function onInputKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void handleSend();
  }
}

onBeforeUnmount(() => cancelAll(true));
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card card chat-modal">
      <header class="chat-head">
        <div>
          <strong class="serif" style="font-size: 1.05rem;">💬 与 AI 商量世界书与故事设定</strong>
          <span class="badge" style="margin-left: 0.45rem;">{{ store.eraPack.value.name }}</span>
          <div class="muted" style="font-size: 0.8rem; margin-top: 0.15rem;">
            可以随时就长背景、群体性格、关键人物或故事走向和 AI 来回商量；确定好之后点下方「直接填入表单」即可自动回填，仍可逐项修改或撤销。
          </div>
        </div>
        <div style="display: flex; gap: 0.35rem; flex-shrink: 0;">
          <button
            v-if="turns.length > 0"
            type="button"
            style="padding: 0.2rem 0.5rem; font-size: 0.78rem;"
            :disabled="sending || applying"
            @click="handleClearTurns"
          >
            清空对话
          </button>
          <button type="button" @click="emit('close')">关闭</button>
        </div>
      </header>

      <div v-if="!store.aiReady.value" class="error-banner" style="margin: 0.5rem 0 0; font-size: 0.84rem;">
        当前未启用 AI，请先在建世界页顶部「AI 接口与流式设置」中开启 DeepSeek 或本地模型后再使用共创对话。
      </div>

      <div ref="logRef" class="chat-log">
        <div v-if="turns.length === 0 && !streamingReply" class="chat-welcome">
          <p class="muted" style="margin: 0 0 0.5rem; font-size: 0.86rem;">
            已读取你当前表单里填写的内容作为参考。你可以直接提问，或点下面的话题开聊：
          </p>
          <div class="starter-chips">
            <button
              v-for="sp in starterPrompts"
              :key="sp"
              type="button"
              class="starter-chip"
              :disabled="!store.aiReady.value || sending || applying"
              @click="handleSend(sp)"
            >
              {{ sp }}
            </button>
          </div>
        </div>

        <div
          v-for="(turn, idx) in turns"
          :key="idx"
          class="chat-bubble"
          :class="turn.role"
        >
          <div class="bubble-role">
            {{ turn.role === 'user' ? '你' : 'AI 设定顾问' }}
          </div>
          <div class="bubble-text">{{ turn.text }}</div>
        </div>

        <div v-if="sending" class="chat-bubble assistant">
          <div class="bubble-role">AI 设定顾问（思考中…）</div>
          <div class="bubble-text">{{ streamingReply || '正在构思回复…' }}<span class="stream-cursor">▍</span></div>
        </div>
      </div>

      <div
        v-if="statusNote"
        class="status-bar"
        :class="`status-${statusKind}`"
      >
        {{ statusNote }}
      </div>

      <div class="chat-input-area">
        <textarea
          v-model="inputText"
          rows="2"
          :maxlength="WORLD_BIBLE_CHAT_INPUT_LIMIT"
          :disabled="!store.aiReady.value || sending || applying"
          placeholder="把你的想法、疑惑或修改意见告诉 AI（Enter 发送，Shift+Enter 换行）…"
          @keydown="onInputKeyDown"
        ></textarea>
        <div class="chat-input-ops">
          <span class="muted" style="font-size: 0.76rem;">
            {{ inputText.length }}/{{ WORLD_BIBLE_CHAT_INPUT_LIMIT }} 字
          </span>
          <button
            type="button"
            :class="sending ? 'danger' : 'primary'"
            :disabled="!sending && (!store.aiReady.value || applying || !inputText.trim())"
            @click="handleSend()"
          >
            {{ sending ? '回复中…（取消）' : '发送提问' }}
          </button>
        </div>
      </div>

      <footer class="chat-apply-bar">
        <label class="apply-check">
          <input v-model="fillEmptyOnly" type="checkbox" :disabled="applying || sending" />
          <span>仅补充空白项（保留我已写的内容）</span>
        </label>
        <button
          type="button"
          :class="applying ? 'danger' : 'gold'"
          :disabled="!applying && (!store.aiReady.value || !hasAssistantReply || sending)"
          @click="handleConfirmApply"
        >
          {{ applying ? '正在整理填入…（取消）' : '✅ 商量好了，直接填入表单' }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: var(--modal-backdrop);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  z-index: 65;
}
.chat-modal {
  width: min(740px, 96vw);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.chat-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.6rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid var(--border);
}
.chat-log {
  flex: 1;
  min-height: 220px;
  max-height: 44vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.45rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.chat-welcome {
  padding: 0.4rem 0.25rem;
}
.starter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.starter-chip {
  font-size: 0.8rem;
  padding: 0.25rem 0.58rem;
  border-radius: 999px;
  text-align: left;
}
.chat-bubble {
  padding: 0.5rem 0.7rem;
  border-radius: 6px;
  max-width: 92%;
  white-space: pre-wrap;
  line-height: 1.55;
  font-size: 0.88rem;
}
.chat-bubble.user {
  align-self: flex-end;
  background: var(--bg-dialogue);
  border: 1px solid var(--slate);
}
.chat-bubble.assistant {
  align-self: flex-start;
  background: var(--bg-card);
  border: 1px solid var(--border-strong);
}
.bubble-role {
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--ink-muted);
  margin-bottom: 0.18rem;
}
.bubble-text {
  color: var(--ink-primary);
}
.status-bar {
  padding: 0.35rem 0.6rem;
  border-radius: 5px;
  font-size: 0.82rem;
}
.status-bar.status-info {
  background: var(--bg-panel);
  color: var(--ink-secondary);
}
.status-bar.status-error {
  background: var(--error-bg);
  color: var(--crimson);
}
.status-bar.status-ok {
  background: var(--badge-crit-ok-bg);
  color: var(--jade);
}
.chat-input-area {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.chat-input-area textarea {
  width: 100%;
  resize: vertical;
  font-size: 0.88rem;
}
.chat-input-ops {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}
.chat-apply-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
  padding-top: 0.5rem;
  border-top: 1px dashed var(--border);
}
.apply-check {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.82rem;
  color: var(--ink-secondary);
  cursor: pointer;
}
</style>
