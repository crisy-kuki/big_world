<script setup lang="ts">
import { computed, ref } from 'vue';
import { getDriftedLegendText } from '@/engine/deathAndLegacy';
import { useGameStore } from '@/ui/store/useGameStore';

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useGameStore();
const tab = ref<'biographies' | 'legends' | 'saves'>('biographies');
const notice = ref<string | null>(null);

const save = computed(() => store.worldSave.value!);

const renderedLegends = computed(() =>
  [...save.value.legends].reverse().map((leg) => ({
    ...leg,
    displayText:
      store.legendStreamMap.value[leg.id] ||
      leg.aiDriftedText ||
      getDriftedLegendText(leg, save.value.year, store.eraPack.value),
    isDrifted: save.value.year - leg.year >= 15,
  })),
);
const polishingId = ref<string | null>(null);

async function handlePolishBio(bioId: string) {
  polishingId.value = bioId;
  try {
    await store.polishBiographyById(bioId);
  } finally {
    polishingId.value = null;
  }
}

async function handlePolishLegend(legId: string) {
  polishingId.value = legId;
  try {
    await store.polishLegendById(legId);
  } finally {
    polishingId.value = null;
  }
}

function handleExport() {
  const json = store.exportCurrentSave();
  if (!json) return;
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dashishu-${save.value.worldTitle.replace(/\s+/g, '')}-gen${save.value.generation}.json`;
  a.click();
  URL.revokeObjectURL(url);
  notice.value = '已导出世界存档 JSON 文件。';
}

async function handleImport(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const text = await file.text();
  await store.importSaveIntoSlot(store.currentSlotId.value, text);
  if (!store.errorMessage.value) {
    notice.value = '存档导入成功，已恢复该世界。';
  }
  input.value = '';
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card card">
      <header class="modal-header">
        <div class="tabs">
          <button :class="{ primary: tab === 'biographies' }" @click="tab = 'biographies'">
            历代生平（{{ save.biographies.length }}）
          </button>
          <button :class="{ primary: tab === 'legends' }" @click="tab = 'legends'">
            传说录（{{ save.legends.length }}）
          </button>
          <button :class="{ primary: tab === 'saves' }" @click="tab = 'saves'">
            存档与导出
          </button>
        </div>
        <button @click="emit('close')">关闭</button>
      </header>

      <div v-if="notice" class="sub-box" style="border-color: var(--jade); color: var(--jade);">
        {{ notice }}
      </div>
      <div v-if="store.errorMessage.value" class="error-banner">
        {{ store.errorMessage.value }}
      </div>

      <div v-if="tab === 'biographies'">
        <p v-if="save.biographies.length === 0" class="muted">尚无先人故去，此为第一世。</p>
        <article v-for="bio in [...save.biographies].reverse()" :key="bio.id" class="sub-box">
          <div style="display: flex; justify-content: space-between;">
            <strong class="serif">第 {{ bio.generation }} 世 · {{ bio.name }}</strong>
            <span class="muted">{{ bio.birthYear }}—{{ bio.deathYear }}年</span>
          </div>
          <p style="margin: 0.35rem 0; white-space: pre-line;">
            {{ store.bioStreamMap.value[bio.id] || bio.aiPolishedSummary || bio.summary }}
            <span v-if="polishingId === bio.id">▍</span>
          </p>
          <div v-if="store.aiReady.value" style="margin-top: 0.3rem;">
            <button
              style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
              :disabled="polishingId !== null"
              @click="handlePolishBio(bio.id)"
            >
              {{ polishingId === bio.id ? '流式润色中…' : bio.aiPolishedSummary ? '重新润色小传' : 'AI 流式润色小传' }}
            </button>
          </div>
        </article>
      </div>

      <div v-else-if="tab === 'legends'">
        <p class="muted">往事随光阴流转，十五年以上的旧闻在坊间口耳相传中会逐渐走样。</p>
        <article v-for="leg in renderedLegends" :key="leg.id" class="sub-box">
          <div style="display: flex; justify-content: space-between;">
            <strong class="serif">{{ leg.title }}</strong>
            <span class="badge">{{ leg.year }}年{{ leg.isDrifted ? ' · 已走样' : '' }}</span>
          </div>
          <p style="margin: 0.35rem 0 0; white-space: pre-line;">
            {{ leg.displayText }}<span v-if="polishingId === leg.id">▍</span>
          </p>
          <div v-if="store.aiReady.value" style="margin-top: 0.35rem;">
            <button
              style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
              :disabled="polishingId !== null"
              @click="handlePolishLegend(leg.id)"
            >
              {{ polishingId === leg.id ? '流式改写中…' : leg.aiDriftedText ? '重新坊间改写' : 'AI 流式坊间改写' }}
            </button>
          </div>
        </article>
      </div>

      <div v-else>
        <div class="sub-box">
          <strong>当前槽位：{{ store.currentSlotId.value }}</strong>
          <p class="muted">世界种子：{{ save.seed }} · 存档版本 v{{ save.schemaVersion }}</p>
          <div style="display: flex; flex-wrap: wrap; gap: 0.6rem; margin-top: 0.5rem;">
            <button class="primary" @click="handleExport">导出当前世界存档 (.json)</button>
            <button @click="store.exitToTitle()">返回标题切换槽位</button>
          </div>
        </div>

        <div class="sub-box">
          <strong>从文件导入存档（覆盖当前槽位 {{ store.currentSlotId.value }}）</strong>
          <p class="muted">导入前会自动校验格式与迁移旧版本；损坏文件将被拒绝且不破坏现有存档。</p>
          <input type="file" accept=".json,application/json" @change="handleImport" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(25, 20, 15, 0.55);
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  z-index: 50;
}
.modal-card {
  width: min(760px, 96vw);
  max-height: 86vh;
  overflow-y: auto;
}
.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 0.7rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 0.9rem;
}
.tabs {
  display: flex;
  gap: 0.45rem;
}
.sub-box {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.65rem 0.85rem;
  margin-bottom: 0.65rem;
}
</style>
