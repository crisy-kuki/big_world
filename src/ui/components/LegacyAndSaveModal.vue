<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { EVENT_LOG_TYPE_LABELS, SEASON_LABELS } from '@/engine/constants';
import { buildChronicleMarkdown } from '@/engine/chronicleExport';
import { getDriftedLegendText } from '@/engine/deathAndLegacy';
import {
  buildWorldTimeline,
  TIMELINE_CATEGORY_LABELS,
  type TimelineCategory,
} from '@/engine/timelineBuilder';
import { downloadBiographyCardPng } from '@/ui/canvas/biographyCardPng';
import { ALL_SAVE_SLOTS } from '@/ui/prefs/uiPrefs';
import { useGameStore } from '@/ui/store/useGameStore';
import type { Biography } from '@/types/world';

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useGameStore();
const tab = ref<'biographies' | 'timeline' | 'legends' | 'eventlog' | 'saves'>('biographies');
const timelineFilter = ref<TimelineCategory>('all');
const timelineCategories: TimelineCategory[] = ['all', 'war', 'disaster', 'people', 'legacy'];
const logFilter = ref<'all' | 'rolls' | 'changes'>('all');
const notice = ref<string | null>(null);

const save = computed(() => store.worldSave.value!);
const otherSlots = computed(() =>
  ALL_SAVE_SLOTS.filter((id) => id !== store.currentSlotId.value).map((slotId) => {
    const existing = store.slots.value.find((s) => s.slotId === slotId);
    return {
      slotId,
      empty: !existing,
      label: existing
        ? `${slotId} · ${store.slotLabel(existing)}（将覆盖）`
        : `${slotId}（空槽位）`,
    };
  }),
);
const forkTargetSlot = ref('');

watch(otherSlots, (list) => {
  if (!list.some((s) => s.slotId === forkTargetSlot.value)) {
    forkTargetSlot.value = (list.find((s) => s.empty) ?? list[0])?.slotId ?? '';
  }
}, { immediate: true });

async function handleForkSave() {
  if (!forkTargetSlot.value || forkTargetSlot.value === store.currentSlotId.value) return;
  const target = forkTargetSlot.value;
  notice.value = null;
  const ok = await store.forkSaveToSlot(target);
  if (ok) {
    notice.value = `已将当前世界分支另存至 ${target}，可随时从标题页切换体验不同走向。`;
    forkTargetSlot.value = otherSlots.value.find((s) => s.empty)?.slotId ?? target;
  }
}
const timelineGroups = computed(() => buildWorldTimeline(save.value, timelineFilter.value, 'desc'));

const filteredEventLogs = computed(() => {
  const list = [...save.value.eventLog].reverse();
  if (logFilter.value === 'rolls') {
    return list.filter((e) => e.type === 'roll_started' || e.type === 'roll_resolved');
  }
  if (logFilter.value === 'changes') {
    return list.filter((e) => e.type !== 'roll_started' && e.type !== 'roll_resolved');
  }
  return list;
});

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
const anyPolishing = computed(
  () =>
    Object.keys(store.polishingBioIds.value).length > 0 ||
    Object.keys(store.polishingLegendIds.value).length > 0,
);

async function handlePolishBio(bioId: string) {
  await store.polishBiographyById(bioId);
}

async function handlePolishLegend(legId: string) {
  await store.polishLegendById(legId);
}

function handleExportBioPng(bio: Biography) {
  const ok = downloadBiographyCardPng(bio, save.value);
  if (ok) {
    notice.value = `已导出【第 ${bio.generation} 世 · ${bio.name}】宣纸纪念图 (.png)。`;
  }
}

function handleExportChronicle() {
  const md = buildChronicleMarkdown(save.value, store.eraPack.value);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dashishu-编年史-${save.value.worldTitle.replace(/\s+/g, '')}-gen${save.value.generation}.md`;
  a.click();
  URL.revokeObjectURL(url);
  notice.value = '已导出《历代编年史》Markdown 文件。';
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
  notice.value = null;
  try {
    const text = await file.text();
    const ok = await store.importSaveIntoSlot(store.currentSlotId.value, text);
    if (ok) {
      notice.value = '存档导入成功，已恢复该世界。';
    }
  } finally {
    input.value = '';
  }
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
          <button :class="{ primary: tab === 'timeline' }" @click="tab = 'timeline'">
            百年时间轴
          </button>
          <button :class="{ primary: tab === 'legends' }" @click="tab = 'legends'">
            传说录（{{ save.legends.length }}）
          </button>
          <button :class="{ primary: tab === 'eventlog' }" @click="tab = 'eventlog'">
            骰点与因果（{{ save.eventLog.length }}）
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
      <div v-else-if="store.aiNotice.value" class="sub-box" style="border-color: var(--gold); background: var(--bg-highlight); color: var(--btn-gold-text); display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;">
        <span>AI 提示：{{ store.aiNotice.value }}</span>
        <button style="padding: 0.1rem 0.45rem; font-size: 0.78rem;" @click="store.clearAiNotice()">知道了</button>
      </div>

      <div v-if="tab === 'biographies'">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-bottom: 0.65rem; flex-wrap: wrap;">
          <span class="muted">汇总历代生平、重要世事与坊间传说，可一键留存文字编年史。</span>
          <button class="gold" style="padding: 0.22rem 0.65rem; font-size: 0.82rem;" @click="handleExportChronicle">
            导出本世 / 历代编年史 (.md)
          </button>
        </div>
        <p v-if="save.biographies.length === 0" class="muted">尚无先人故去，此为第一世。</p>
        <article v-for="bio in [...save.biographies].reverse()" :key="bio.id" class="sub-box">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
            <div>
              <strong class="serif">第 {{ bio.generation }} 世 · {{ bio.name }}</strong>
              <span v-if="bio.retired" class="badge crit_success" style="margin-left: 0.35rem;">功成归隐</span>
              <span v-if="bio.epithet" class="badge" style="margin-left: 0.35rem;">{{ bio.epithet }}</span>
            </div>
            <span class="muted">{{ bio.birthYear }}—{{ bio.deathYear }}年</span>
          </div>
          <p v-if="bio.eulogy" class="muted" style="margin: 0.2rem 0 0; font-size: 0.84rem; font-style: italic;">
            「{{ bio.eulogy }}」
          </p>
          <p style="margin: 0.35rem 0; white-space: pre-line;">
            {{ store.bioStreamMap.value[bio.id] || bio.aiPolishedSummary || bio.summary }}
            <span v-if="store.polishingBioIds.value[bio.id]">▍</span>
          </p>
          <div style="display: flex; flex-wrap: wrap; gap: 0.45rem; margin-top: 0.35rem;">
            <button
              class="gold"
              style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
              @click="handleExportBioPng(bio)"
            >
              导出宣纸纪念图 (.png)
            </button>
            <button
              v-if="store.aiReady.value"
              style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
              :disabled="anyPolishing"
              @click="handlePolishBio(bio.id)"
            >
              {{ store.polishingBioIds.value[bio.id] ? '流式润色中…' : bio.aiPolishedSummary ? '重新润色小传' : 'AI 流式润色小传' }}
            </button>
          </div>
        </article>
      </div>

      <div v-else-if="tab === 'timeline'">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 0.7rem;">
          <span class="muted">按年份聚合世界大事、历代生卒与重要传说。</span>
          <div style="display: flex; gap: 0.3rem; flex-wrap: wrap;">
            <button
              v-for="cat in timelineCategories"
              :key="cat"
              style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
              :class="{ primary: timelineFilter === cat }"
              @click="timelineFilter = cat"
            >
              {{ TIMELINE_CATEGORY_LABELS[cat] }}
            </button>
          </div>
        </div>
        <p v-if="timelineGroups.length === 0" class="muted">此分类下暂无可载入史册的纪年条目。</p>
        <div v-else class="timeline-list">
          <section v-for="group in timelineGroups" :key="group.year" class="timeline-year-block">
            <h4 class="serif timeline-year-head">{{ group.year }} 年</h4>
            <div v-for="item in group.items" :key="item.id" class="timeline-entry">
              <div style="display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">
                <span
                  class="badge"
                  :class="
                    item.category === 'war'
                      ? 'crit_failure'
                      : item.category === 'disaster'
                        ? 'failure'
                        : item.category === 'legacy'
                          ? 'crit_success'
                          : ''
                  "
                >
                  {{ item.badge }}
                </span>
                <strong style="font-size: 0.88rem;">{{ item.title }}</strong>
                <span v-if="item.locationName" class="muted" style="font-size: 0.78rem;">@ {{ item.locationName }}</span>
              </div>
              <p style="margin: 0.2rem 0 0; font-size: 0.86rem; color: var(--ink-secondary);">{{ item.detail }}</p>
            </div>
          </section>
        </div>
      </div>

      <div v-else-if="tab === 'legends'">
        <p class="muted">往事随光阴流转，十五年以上的旧闻在坊间口耳相传中会逐渐走样。</p>
        <article v-for="leg in renderedLegends" :key="leg.id" class="sub-box">
          <div style="display: flex; justify-content: space-between;">
            <strong class="serif">{{ leg.title }}</strong>
            <span class="badge">{{ leg.year }}年{{ leg.isDrifted ? ' · 已走样' : '' }}</span>
          </div>
          <p style="margin: 0.35rem 0 0; white-space: pre-line;">
            {{ leg.displayText }}<span v-if="store.polishingLegendIds.value[leg.id]">▍</span>
          </p>
          <div v-if="store.aiReady.value" style="margin-top: 0.35rem;">
            <button
              style="padding: 0.2rem 0.55rem; font-size: 0.8rem;"
              :disabled="anyPolishing"
              @click="handlePolishLegend(leg.id)"
            >
              {{ store.polishingLegendIds.value[leg.id] ? '流式改写中…' : leg.aiDriftedText ? '重新坊间改写' : 'AI 流式坊间改写' }}
            </button>
          </div>
        </article>
      </div>

      <div v-else-if="tab === 'eventlog'">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 0.65rem;">
          <span class="muted">所有程序掷骰、难度修正与世界因果变动均不可篡改地记入此卷（展示最近 120 条）。</span>
          <div style="display: flex; gap: 0.35rem;">
            <button
              style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
              :class="{ primary: logFilter === 'all' }"
              @click="logFilter = 'all'"
            >
              全部
            </button>
            <button
              style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
              :class="{ primary: logFilter === 'rolls' }"
              @click="logFilter = 'rolls'"
            >
              仅骰点
            </button>
            <button
              style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
              :class="{ primary: logFilter === 'changes' }"
              @click="logFilter = 'changes'"
            >
              因果与变动
            </button>
          </div>
        </div>
        <p v-if="filteredEventLogs.length === 0" class="muted">暂无对应记录。</p>
        <div v-else class="log-list">
          <div v-for="entry in filteredEventLogs.slice(0, 120)" :key="entry.id" class="log-row">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;">
              <span class="badge" :class="entry.type === 'roll_started' || entry.type === 'roll_resolved' ? 'success' : ''">
                {{ EVENT_LOG_TYPE_LABELS[entry.type] ?? entry.type }}
              </span>
              <span class="muted" style="font-size: 0.78rem;">
                #{{ entry.seq }} · {{ entry.year }}年{{ SEASON_LABELS[entry.season] }}第{{ entry.dayOfYear }}日
              </span>
            </div>
            <div style="font-size: 0.88rem; margin-top: 0.2rem;">{{ entry.summary }}</div>
          </div>
        </div>
      </div>

      <div v-else>
        <div class="sub-box">
          <strong>当前槽位：{{ store.currentSlotId.value }}</strong>
          <p class="muted">世界种子：{{ save.seed }} · 存档版本 v{{ save.schemaVersion }}</p>
          <div style="display: flex; flex-wrap: wrap; gap: 0.6rem; margin-top: 0.5rem;">
            <button class="primary" @click="handleExport">导出当前世界存档 (.json)</button>
            <button class="gold" @click="handleExportChronicle">导出历代编年史 (.md)</button>
            <button @click="store.exitToTitle()">返回标题切换槽位</button>
          </div>
        </div>

        <div class="sub-box">
          <strong>另存分支到其他槽位（重大抉择前备份）</strong>
          <p class="muted" style="margin: 0.25rem 0 0.5rem;">
            复制当前完整世界快照到另一个槽位，不离开当前进度。
          </p>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
            <select v-model="forkTargetSlot" aria-label="分支存档槽位" style="flex: 1; min-width: 0; max-width: 100%;">
              <option v-for="s in otherSlots" :key="s.slotId" :value="s.slotId">
                {{ s.label }}
              </option>
            </select>
            <button
              type="button"
              class="gold"
              :disabled="store.busy.value || store.dispatching.value || !forkTargetSlot || forkTargetSlot === store.currentSlotId.value"
              @click="handleForkSave"
            >
              另存分支至此槽位
            </button>
          </div>
        </div>

        <div class="sub-box">
          <strong>从文件导入存档（覆盖当前槽位 {{ store.currentSlotId.value }}）</strong>
          <p class="muted">导入前会先校验格式并迁移旧版本。原有进度可在标题页的「最近备份」中恢复。</p>
          <input type="file" accept=".json,application/json" :disabled="store.busy.value" @change="handleImport" />
        </div>
      </div>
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
.log-list {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.log-row {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.45rem 0.7rem;
}
.timeline-list {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}
.timeline-year-block {
  border-left: 3px solid var(--gold);
  padding-left: 0.75rem;
}
.timeline-year-head {
  margin: 0 0 0.35rem;
  font-size: 0.96rem;
  color: var(--ink-primary);
}
.timeline-entry {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.45rem 0.65rem;
  margin-bottom: 0.4rem;
}
</style>
