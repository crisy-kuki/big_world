<script setup lang="ts">
import { onMounted, ref } from 'vue';
import AiSettingsModal from '@/ui/components/AiSettingsModal.vue';
import { useGameStore } from '@/ui/store/useGameStore';
import type { ChaosLevel } from '@/types/world';

const store = useGameStore();
const showAiModal = ref(false);

const selectedSlot = ref('slot_1');
const selectedPresetId = ref(store.eraPack.value.presets[0]?.id ?? 'stable_county');
const chaos = ref<ChaosLevel>(store.eraPack.value.presets[0]?.defaultChaos ?? 'peaceful');
const seed = ref(`dashishu-${Math.floor(Math.random() * 90000 + 10000)}`);

const showCustom = ref(false);
const premise = ref('');
const dynastyName = ref('');
const factions = ref('');
const customs = ref('');
const rumor1 = ref('');
const rumor2 = ref('');

onMounted(() => {
  store.refreshSlots();
});

function selectPreset(presetId: string) {
  selectedPresetId.value = presetId;
  const preset = store.eraPack.value.presets.find((p) => p.id === presetId);
  if (preset) {
    chaos.value = preset.defaultChaos;
  }
}

function randomizeSeed() {
  seed.value = `dashishu-${Math.floor(Math.random() * 900000 + 100000)}`;
}

async function handleCreate() {
  const rumors = [rumor1.value.trim(), rumor2.value.trim()].filter(Boolean);
  const hasCustom =
    premise.value.trim() ||
    dynastyName.value.trim() ||
    factions.value.trim() ||
    customs.value.trim() ||
    rumors.length > 0;

  await store.startNewWorld(selectedSlot.value, {
    seed: seed.value.trim() || 'default-seed',
    eraId: store.eraPack.value.id,
    presetId: selectedPresetId.value,
    chaos: chaos.value,
    customBackground: hasCustom
      ? {
          premise: premise.value.trim(),
          dynastyName: dynastyName.value.trim() || undefined,
          factions: factions.value.trim() || undefined,
          customs: customs.value.trim() || undefined,
          rumors: rumors.length > 0 ? rumors : undefined,
        }
      : undefined,
  });
}

async function handleImportFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const text = await file.text();
  await store.importSaveIntoSlot(selectedSlot.value, text);
  input.value = '';
}
</script>

<template>
  <div class="setup-page">
    <header class="setup-header">
      <h1 class="serif">大世书</h1>
      <p class="muted">单机文字跑团 · 持久世界与代际留痕（支持 DeepSeek / 本地千问与离线模板）</p>
      <div style="margin-top: 0.6rem; display: flex; justify-content: center; gap: 0.6rem; align-items: center;">
        <span class="badge" :class="store.aiReady.value ? 'crit_success' : ''">
          {{ store.aiStatusLabel.value }}
        </span>
        <button type="button" @click="showAiModal = true">AI 接口与流式设置</button>
      </div>
    </header>

    <div v-if="store.worldIntroStreaming.value || store.worldIntroStreamText.value" class="card" style="margin-bottom: 1rem; border-color: var(--gold); background: #fdf9ef;">
      <strong class="serif">正在以 AI 扩写开篇世界志…</strong>
      <p style="margin: 0.4rem 0 0; white-space: pre-line;">{{ store.worldIntroStreamText.value }}<span v-if="store.worldIntroStreaming.value">▍</span></p>
    </div>

    <div v-if="store.errorMessage.value" class="error-banner">
      {{ store.errorMessage.value }}
    </div>

    <div class="setup-grid">
      <!-- 已有存档 -->
      <section class="card">
        <h2 class="serif">已有世界存档</h2>
        <p class="muted">每个槽位保存一整座持久世界（含历代生平、留痕与地图探索）。</p>

        <div v-if="store.slots.value.length === 0" class="empty-slots muted">
          暂无存档，可在右侧新建一座世界或导入 JSON 存档文件。
        </div>

        <ul v-else class="slot-list">
          <li v-for="slot in store.slots.value" :key="slot.slotId" class="slot-item">
            <div>
              <strong>{{ slot.worldTitle }}</strong>
              <span class="badge" style="margin-left: 0.4rem;">{{ slot.slotId }}</span>
              <div class="muted">
                第 {{ slot.generation }} 世 · {{ slot.characterName }} · {{ slot.year }}年
              </div>
            </div>
            <div class="slot-actions">
              <button class="primary" @click="store.loadSlot(slot.slotId)">继续</button>
              <button class="danger" @click="store.deleteSlot(slot.slotId)">删除</button>
            </div>
          </li>
        </ul>

        <div class="import-box">
          <label class="muted">导入世界存档（写入选中槽位 {{ selectedSlot }}）：</label>
          <input type="file" accept=".json,application/json" @change="handleImportFile" />
        </div>
      </section>

      <!-- 新建世界 -->
      <section class="card">
        <h2 class="serif">新建世界</h2>

        <div class="field">
          <label>存档槽位</label>
          <select v-model="selectedSlot">
            <option value="slot_1">槽位 1 (slot_1)</option>
            <option value="slot_2">槽位 2 (slot_2)</option>
            <option value="slot_3">槽位 3 (slot_3)</option>
          </select>
        </div>

        <div class="field">
          <label>时代包</label>
          <div class="era-pill">
            <strong>{{ store.eraPack.value.name }}</strong>
            <span class="muted">（超自然程度固定为：无）</span>
          </div>
        </div>

        <div class="field">
          <label>现成预设背景卡</label>
          <div class="preset-list">
            <button
              v-for="preset in store.eraPack.value.presets"
              :key="preset.id"
              type="button"
              class="preset-card"
              :class="{ selected: selectedPresetId === preset.id }"
              @click="selectPreset(preset.id)"
            >
              <strong class="serif">{{ preset.name }}</strong>
              <span class="muted">{{ preset.tagline }}</span>
            </button>
          </div>
        </div>

        <div class="field">
          <label>世道混乱程度</label>
          <div class="chaos-row">
            <button type="button" :class="{ primary: chaos === 'peaceful' }" @click="chaos = 'peaceful'">太平</button>
            <button type="button" :class="{ primary: chaos === 'unrest' }" @click="chaos = 'unrest'">时有战乱</button>
            <button type="button" :class="{ primary: chaos === 'chaotic' }" @click="chaos = 'chaotic'">乱世</button>
          </div>
        </div>

        <div class="field">
          <label>世界随机种子</label>
          <div style="display: flex; gap: 0.5rem;">
            <input v-model="seed" style="flex: 1;" />
            <button type="button" @click="randomizeSeed">随机</button>
          </div>
        </div>

        <div class="field">
          <button type="button" @click="showCustom = !showCustom">
            {{ showCustom ? '收起自定义背景' : '+ 添加轻量自定义背景（可选）' }}
          </button>
        </div>

        <div v-if="showCustom" class="custom-box">
          <div class="field">
            <label>一句话设定</label>
            <textarea v-model="premise" rows="2" placeholder="例：连年大雪封关，盐引尽归藩镇把持……"></textarea>
          </div>
          <div class="field">
            <label>朝代/世界名</label>
            <input v-model="dynastyName" placeholder="留空则沿用预设朝代名" />
          </div>
          <div class="field">
            <label>核心势力（顿号或逗号分隔）</label>
            <input v-model="factions" placeholder="例：铁衣卫、河帮、青云书院" />
          </div>
          <div class="field">
            <label>风貌或规矩</label>
            <input v-model="customs" placeholder="例：入城须验路引，夜半禁行" />
          </div>
          <div class="field">
            <label>传闻一 / 传闻二</label>
            <input v-model="rumor1" placeholder="传闻一（将写入开局事实与传说录）" style="margin-bottom: 0.4rem;" />
            <input v-model="rumor2" placeholder="传闻二（可选）" />
          </div>
        </div>

        <button class="primary" style="width: 100%; margin-top: 0.6rem;" :disabled="store.busy.value" @click="handleCreate">
          {{ store.busy.value ? '正在建立世界…' : '开启新世界并随机出生' }}
        </button>
      </section>
    </div>

    <AiSettingsModal v-if="showAiModal" @close="showAiModal = false" />
  </div>
</template>

<style scoped>
.setup-page {
  max-width: 1040px;
  margin: 0 auto;
  padding: 2rem 1.2rem 3rem;
}
.setup-header {
  text-align: center;
  margin-bottom: 1.5rem;
}
.setup-header h1 {
  margin: 0;
  font-size: 2.2rem;
}
.setup-grid {
  display: grid;
  grid-template-columns: 1fr 1.2fr;
  gap: 1.2rem;
}
@media (max-width: 820px) {
  .setup-grid {
    grid-template-columns: 1fr;
  }
}
.slot-list {
  list-style: none;
  padding: 0;
  margin: 0.8rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.slot-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.65rem 0.8rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel);
}
.slot-actions {
  display: flex;
  gap: 0.45rem;
}
.empty-slots {
  padding: 1.2rem;
  border: 1px dashed var(--border-strong);
  border-radius: 6px;
  text-align: center;
  margin: 0.8rem 0;
}
.import-box {
  margin-top: 1rem;
  padding-top: 0.8rem;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin-bottom: 0.85rem;
}
.field label {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--ink-secondary);
}
.preset-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.preset-card {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.65rem 0.8rem;
}
.preset-card.selected {
  border-color: var(--ink-primary);
  background: var(--bg-accent);
}
.chaos-row {
  display: flex;
  gap: 0.5rem;
}
.chaos-row button {
  flex: 1;
}
.custom-box {
  padding: 0.8rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-panel);
  margin-bottom: 0.8rem;
}
.era-pill {
  padding: 0.5rem 0.7rem;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
}
</style>
