<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { DEFAULT_PROFILES, toActiveAiConfig, withLauncherPreference } from '@/ai/aiConfigStore';
import { fetchAvailableModels, testAiConnection } from '@/ai/openaiClient';
import type { AiConnectionTestResult, AiPresetId, AiStoredSettings } from '@/types/ai';
import { useGameStore } from '@/ui/store/useGameStore';

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useGameStore();
const draft = reactive<AiStoredSettings>(JSON.parse(JSON.stringify(store.aiSettings.value)));
const showKey = ref(false);
const testing = ref(false);
const testResult = ref<AiConnectionTestResult | null>(null);
const loadingModels = ref(false);
const modelList = ref<string[]>([]);
const modelError = ref<string | null>(null);

let fetchSeq = 0;
let testSeq = 0;
let fetchAbort: AbortController | null = null;
let testAbort: AbortController | null = null;

function cancelPendingChecks() {
  fetchSeq++;
  testSeq++;
  fetchAbort?.abort();
  fetchAbort = null;
  testAbort?.abort();
  testAbort = null;
  loadingModels.value = false;
  testing.value = false;
}

onBeforeUnmount(cancelPendingChecks);

const activeProfile = computed(() => draft.profiles[draft.activePreset]);

const presetLabels: Record<AiPresetId, { name: string; hint: string }> = {
  deepseek: {
    name: 'DeepSeek 云端',
    hint: '推荐 deepseek-chat，需填本机 API Key，速度稳、文风佳',
  },
  local_qwen: {
    name: '本地千问 (Qwen)',
    hint: '默认 Ollama 地址 127.0.0.1:11434/v1，默认关闭思考链；本地模型首次调用要先加载，超时默认给到 3 分钟',
  },
  custom: {
    name: '自定义兼容端点',
    hint: '支持局域网其他显卡机器、LM Studio、vLLM 或任意 OpenAI 兼容接口',
  },
};

function selectPreset(id: AiPresetId) {
  cancelPendingChecks();
  draft.activePreset = id;
  testResult.value = null;
  modelList.value = [];
  modelError.value = null;
}

async function handleFetchModels() {
  fetchAbort?.abort();
  const mySeq = ++fetchSeq;
  const controller = new AbortController();
  fetchAbort = controller;
  loadingModels.value = true;
  modelError.value = null;
  modelList.value = [];
  try {
    const cfg = toActiveAiConfig({ ...draft, enabled: true });
    const list = await fetchAvailableModels(cfg, { signal: controller.signal });
    if (mySeq !== fetchSeq || controller.signal.aborted) return;
    modelList.value = list;
    if (list.length === 0) {
      modelError.value = '接口返回了空的模型列表，请手动输入模型名。';
    }
  } catch (err) {
    if (mySeq !== fetchSeq || controller.signal.aborted) return;
    modelError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (mySeq === fetchSeq) {
      loadingModels.value = false;
      fetchAbort = null;
    }
  }
}

async function handleTest() {
  testAbort?.abort();
  const mySeq = ++testSeq;
  const controller = new AbortController();
  testAbort = controller;
  testing.value = true;
  testResult.value = null;
  try {
    const cfg = toActiveAiConfig({ ...draft, enabled: true });
    const res = await testAiConnection(cfg, { signal: controller.signal });
    if (mySeq !== testSeq || controller.signal.aborted) return;
    testResult.value = res;
  } finally {
    if (mySeq === testSeq) {
      testing.value = false;
      testAbort = null;
    }
  }
}

function handleSave() {
  cancelPendingChecks();
  const snapshot = JSON.parse(JSON.stringify(draft)) as AiStoredSettings;
  const rawTemp = Number(snapshot.temperature);
  snapshot.temperature = Number.isFinite(rawTemp) ? Math.max(0, Math.min(1.5, rawTemp)) : 0.7;
  for (const id of ['deepseek', 'local_qwen', 'custom'] as AiPresetId[]) {
    const p = snapshot.profiles[id];
    const rawMs = Number(p.idleTimeoutMs);
    p.idleTimeoutMs =
      Number.isFinite(rawMs) && rawMs > 0
        ? Math.max(3000, Math.min(300000, Math.round(rawMs)))
        : DEFAULT_PROFILES[id].idleTimeoutMs;
  }
  store.updateAiSettings(withLauncherPreference(snapshot));
  emit('close');
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card card">
      <header class="modal-header">
        <div>
          <h2 class="serif" style="margin: 0;">AI 叙事与接口设置</h2>
          <span class="muted">配置仅保存在本机浏览器 localStorage，绝不会写入世界存档或随导出泄露。</span>
        </div>
        <button @click="emit('close')">关闭</button>
      </header>

      <div class="toggle-row">
        <label class="switch-label">
          <input v-model="draft.enabled" type="checkbox" />
          <strong>启用 AI 叙事与自由行动层</strong>
        </label>
        <span class="badge" :class="draft.enabled ? 'crit_success' : ''">
          {{ draft.enabled ? 'AI 已开启' : '离线模板模式' }}
        </span>
      </div>

      <p class="muted launcher-hint">
        用「启动大世书.bat」打开游戏时会自动启用本机的本地模型；在这里关掉 AI、或改用其它接口并保存后，启动器就不再自动切换。
      </p>

      <div class="preset-grid">
        <button
          v-for="id in (['deepseek', 'local_qwen', 'custom'] as AiPresetId[])"
          :key="id"
          type="button"
          class="preset-btn"
          :class="{ selected: draft.activePreset === id }"
          @click="selectPreset(id)"
        >
          <strong class="serif">{{ presetLabels[id].name }}</strong>
          <span class="muted" style="font-size: 0.78rem;">{{ presetLabels[id].hint }}</span>
        </button>
      </div>

      <div class="form-box">
        <div class="field">
          <label>接口地址（OpenAI 兼容 Base URL）</label>
          <input
            v-model="activeProfile.baseUrl"
            placeholder="例如 https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1"
          />
        </div>

        <div class="field">
          <label>API Key（本地模型可留空）</label>
          <div style="display: flex; gap: 0.45rem;">
            <input
              v-model="activeProfile.apiKey"
              :type="showKey ? 'text' : 'password'"
              placeholder="sk-...（仅存本机浏览器）"
              style="flex: 1;"
            />
            <button type="button" @click="showKey = !showKey">{{ showKey ? '隐藏' : '显示' }}</button>
          </div>
        </div>

        <div class="field">
          <label>模型名称（Model）</label>
          <div style="display: flex; gap: 0.45rem;">
            <input
              v-model="activeProfile.model"
              placeholder="如 deepseek-chat / qwen2.5:7b / qwen3:4b"
              style="flex: 1;"
            />
            <button type="button" :disabled="loadingModels" @click="handleFetchModels">
              {{ loadingModels ? '拉取中…' : '拉取模型列表' }}
            </button>
          </div>
          <div v-if="modelError" class="muted" style="color: var(--crimson);">{{ modelError }}</div>
          <div v-if="modelList.length > 0" class="model-pills">
            <button
              v-for="m in modelList.slice(0, 14)"
              :key="m"
              type="button"
              class="pill-btn"
              :class="{ primary: activeProfile.model === m }"
              @click="activeProfile.model = m"
            >
              {{ m }}
            </button>
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label>超时（毫秒）</label>
            <input v-model.number="activeProfile.idleTimeoutMs" type="number" min="3000" max="300000" step="1000" />
            <span class="muted" style="font-size: 0.78rem;">流式输出时是“多久没有新字”的上限；设定扩写、人物丰富等整段返回的调用，以此为整次上限。</span>
          </div>
          <div class="field">
            <label>文风温度（0.2 稳重 ~ 1.0 灵动）</label>
            <input v-model.number="draft.temperature" type="number" min="0" max="1.5" step="0.1" />
          </div>
        </div>

        <div class="checks-grid">
          <label class="switch-label">
            <input v-model="activeProfile.useProxy" type="checkbox" />
            <span>通过本机代理转发（推荐，解决浏览器 CORS）</span>
          </label>
          <label class="switch-label">
            <input v-model="activeProfile.disableThinking" type="checkbox" />
            <span>关闭本地思考链（向 Ollama 发送 think:false 与 reasoning_effort:none）</span>
          </label>
          <label class="switch-label">
            <input v-model="draft.streamEnabled" type="checkbox" />
            <span>启用长文字 SSE 流式逐字输出</span>
          </label>
          <label class="switch-label">
            <input v-model="draft.autoSceneNarration" type="checkbox" />
            <span>重大转折自动流式润色当前幕叙述</span>
          </label>
        </div>
      </div>

      <div v-if="testResult" class="test-box" :class="testResult.ok ? 'ok' : 'fail'">
        <template v-if="testResult.ok">
          <strong>✓ 连通成功</strong>（耗时 {{ testResult.latencyMs }} ms）
          <div class="muted">模型回复：{{ testResult.reply }}</div>
        </template>
        <template v-else>
          <strong>✕ 连通失败</strong>（耗时 {{ testResult.latencyMs }} ms）
          <div>{{ testResult.error }}</div>
        </template>
      </div>

      <footer class="modal-footer">
        <button type="button" :disabled="testing" @click="handleTest">
          {{ testing ? '测试连通性中…' : '测试连通性' }}
        </button>
        <div style="display: flex; gap: 0.5rem;">
          <button type="button" @click="emit('close')">取消</button>
          <button type="button" class="primary" @click="handleSave">保存配置</button>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(25, 20, 15, 0.58);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  z-index: 60;
}
.modal-card {
  width: min(740px, 96vw);
  max-height: 90vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.8rem;
  padding-bottom: 0.65rem;
  border-bottom: 1px solid var(--border);
}
.toggle-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.65rem 0.85rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.switch-label {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
  font-size: 0.9rem;
}
.launcher-hint {
  margin: 0;
  font-size: 0.82rem;
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.55rem;
}
@media (max-width: 680px) {
  .preset-grid {
    grid-template-columns: 1fr;
  }
}
.preset-btn {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.65rem 0.75rem;
}
.preset-btn.selected {
  border-color: var(--ink-primary);
  background: var(--bg-accent);
}
.form-box {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.field label {
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--ink-secondary);
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}
.checks-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
  padding: 0.65rem 0.75rem;
  background: var(--bg-panel);
  border-radius: 6px;
}
@media (max-width: 680px) {
  .grid-2,
  .checks-grid {
    grid-template-columns: 1fr;
  }
}
.model-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-top: 0.3rem;
}
.pill-btn {
  padding: 0.2rem 0.55rem;
  font-size: 0.78rem;
}
.test-box {
  padding: 0.65rem 0.85rem;
  border-radius: 6px;
  font-size: 0.9rem;
}
.test-box.ok {
  background: #e2f3ea;
  border: 1px solid var(--jade);
  color: var(--jade);
}
.test-box.fail {
  background: #fbe6e4;
  border: 1px solid var(--crimson);
  color: var(--crimson);
}
.modal-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 0.65rem;
  border-top: 1px solid var(--border);
}
</style>
