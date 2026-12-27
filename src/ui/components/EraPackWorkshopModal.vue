<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { ERA_PACK_IDEA_LIMIT, generateEraPackDraftWithAi } from '@/ai/worldAndNpcAi';
import { eraPackSchema } from '@/data/eraPackSchema';
import { BUILTIN_ERA_LIST, loadBuiltinEraPackById } from '@/data/eraRegistry';
import { SOCIAL_CLASS_LABELS } from '@/engine/constants';
import { useGameStore } from '@/ui/store/useGameStore';
import type { SocialClass } from '@/types/character';
import type { EraPack } from '@/types/era';
import type { ChaosLevel } from '@/types/world';

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'apply-pack', pack: EraPack): void;
  (e: 'worlds', pack: EraPack): void;
}>();

const store = useGameStore();
const baseEraId = ref<string>(
  BUILTIN_ERA_LIST.some((e) => e.id === store.eraPack.value.id)
    ? store.eraPack.value.id
    : 'ancient',
);

function clonePack(pack: EraPack): EraPack {
  return JSON.parse(JSON.stringify(pack)) as EraPack;
}

const draftPack = ref<EraPack>(clonePack(store.eraPack.value));
if (BUILTIN_ERA_LIST.some((e) => e.id === draftPack.value.id)) {
  draftPack.value.id = `${draftPack.value.id}_custom`;
  draftPack.value.name = `${draftPack.value.name}·改`;
}

const activeTab = ref<'basic' | 'names' | 'presets' | 'content'>('basic');
const aiIdeaPrompt = ref('');
const aiBusy = ref(false);
const aiTip = ref('');
const aiTipError = ref(false);
let aiAbort: AbortController | null = null;
let aiSeq = 0;

const socialClasses: SocialClass[] = [
  'destitute',
  'peasant',
  'artisan',
  'scholar',
  'merchant',
  'gentry',
];

function splitTokens(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[、,，\s\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

function splitLines(text: string): string[] {
  return text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const surnamesText = computed({
  get: () => draftPack.value.surnames.join('、'),
  set: (v: string) => {
    draftPack.value.surnames = splitTokens(v);
  },
});

const maleNamesText = computed({
  get: () => draftPack.value.givenNamesMale.join('、'),
  set: (v: string) => {
    draftPack.value.givenNamesMale = splitTokens(v);
  },
});

const femaleNamesText = computed({
  get: () => draftPack.value.givenNamesFemale.join('、'),
  set: (v: string) => {
    draftPack.value.givenNamesFemale = splitTokens(v);
  },
});

function getOccText(cls: SocialClass): string {
  return draftPack.value.occupationsByClass[cls].join('、');
}

function setOccText(cls: SocialClass, val: string) {
  draftPack.value.occupationsByClass[cls] = splitTokens(val);
}

function loadBaseTemplate(id: string) {
  if (aiAbort) {
    aiSeq++;
    aiAbort.abort();
    aiAbort = null;
    aiBusy.value = false;
  }
  baseEraId.value = id;
  const loaded = clonePack(loadBuiltinEraPackById(id));
  loaded.id = `${loaded.id}_custom`;
  loaded.name = `${loaded.name}·改`;
  draftPack.value = loaded;
  aiTip.value = `已载入底本「${loadBuiltinEraPackById(id).name}」。`;
  aiTipError.value = false;
}

function addPresetCard() {
  const idx = draftPack.value.presets.length + 1;
  draftPack.value.presets.push({
    id: `custom_preset_${idx}`,
    name: `自定义背景 ${idx}`,
    tagline: '一方水土一方烟火，暗藏时局风波',
    dynastyName: '新纪元',
    regionName: '新州郡',
    summary: '此处商旅往来、势力交错，待你亲历其中。',
    factions: ['地方官署', '本地行帮', '外来商队'],
    customs: '重契约、守乡约，凡事讲究先礼后兵。',
    rumors: ['近来旧城墙下常有人夜半挖土，似在寻一桩旧物。'],
    defaultChaos: 'unrest',
  });
}

function removePresetCard(index: number) {
  if (draftPack.value.presets.length <= 1) return;
  draftPack.value.presets.splice(index, 1);
}

function setPresetFactions(index: number, text: string) {
  draftPack.value.presets[index].factions = splitTokens(text);
}

function setPresetRumors(index: number, text: string) {
  draftPack.value.presets[index].rumors = splitLines(text);
}

function setPresetChaos(index: number, chaos: ChaosLevel) {
  draftPack.value.presets[index].defaultChaos = chaos;
}

const validationResult = computed(() => {
  const parsed = eraPackSchema.safeParse(draftPack.value);
  if (parsed.success) {
    return { valid: true as const, issues: [] as string[], pack: parsed.data as EraPack };
  }
  const issues = parsed.error.issues.slice(0, 6).map((iss) => {
    const path = iss.path.join('.') || '根节点';
    return `${path}：${iss.message}`;
  });
  return { valid: false as const, issues, pack: null };
});

async function handleAiGenerate() {
  if (aiBusy.value) {
    aiSeq++;
    aiAbort?.abort();
    aiAbort = null;
    aiBusy.value = false;
    aiTip.value = '已取消生成。';
    aiTipError.value = false;
    return;
  }
  if (!store.aiReady.value) return;
  const mySeq = ++aiSeq;
  const ctrl = new AbortController();
  aiAbort = ctrl;
  aiBusy.value = true;
  aiTip.value = '正在请 AI 生成时代包词表与首个预设草稿…';
  aiTipError.value = false;
  try {
    const res = await generateEraPackDraftWithAi(
      { ideaPrompt: aiIdeaPrompt.value, basePack: draftPack.value },
      store.aiConfig.value,
      { signal: ctrl.signal },
    );
    if (ctrl.signal.aborted || mySeq !== aiSeq || res.cancelled) return;
    if (res.usedFallback || !res.draft) {
      aiTip.value = res.fallbackReason ?? 'AI 生成失败。';
      aiTipError.value = true;
      return;
    }
    const d = res.draft;
    draftPack.value.name = d.name;
    draftPack.value.description = d.description;
    draftPack.value.startYear = d.startYear;
    draftPack.value.styleGuide.currencyUnit = d.currencyUnit;
    draftPack.value.styleGuide.tone = d.tone;
    draftPack.value.surnames = d.surnames;
    draftPack.value.givenNamesMale = d.givenNamesMale;
    draftPack.value.givenNamesFemale = d.givenNamesFemale;
    draftPack.value.occupationsByClass = d.occupationsByClass;
    if (draftPack.value.presets[0]) {
      draftPack.value.presets[0] = {
        ...draftPack.value.presets[0],
        ...d.preset,
      };
    }
    aiTip.value = '已由 AI 回填时代名、词表、营生与首张预设卡，请按需细改！';
    aiTipError.value = false;
  } finally {
    if (aiAbort === ctrl) {
      aiAbort = null;
      aiBusy.value = false;
    }
  }
}

function handleApply() {
  if (!validationResult.value.valid || !validationResult.value.pack) return;
  emit('apply-pack', clonePack(validationResult.value.pack));
  emit('close');
}

function handleExportJson() {
  if (!validationResult.value.valid || !validationResult.value.pack) return;
  const json = JSON.stringify(validationResult.value.pack, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `erapack-${validationResult.value.pack.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
  aiTip.value = `已导出标准 EraPack JSON（erapack-${validationResult.value.pack.id}.json）。`;
  aiTipError.value = false;
}

onUnmounted(() => {
  aiAbort?.abort();
});
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card workshop-modal">
      <header class="workshop-head">
        <div>
          <h2 class="serif" style="margin: 0;">自制时代包工坊</h2>
          <p class="muted" style="margin: 0.2rem 0 0; font-size: 0.84rem;">
            以内置时代包为底本，编辑词表、预设与事件条目，实时校验并直接开局或导出共享。
          </p>
        </div>
        <button type="button" @click="emit('close')">关闭</button>
      </header>

      <div class="workshop-top-bar">
        <div class="base-select-row">
          <label style="font-size: 0.84rem; font-weight: 600;">载入底本：</label>
          <select :value="baseEraId" @change="loadBaseTemplate(($event.target as HTMLSelectElement).value)">
            <option v-for="era in BUILTIN_ERA_LIST" :key="era.id" :value="era.id">
              {{ era.name }}
            </option>
          </select>
        </div>

        <div class="validation-pill" :class="validationResult.valid ? 'valid' : 'invalid'">
          <span v-if="validationResult.valid">✅ EraPack 结构校验通过</span>
          <span v-else>❌ 存在 {{ validationResult.issues.length }} 处校验问题</span>
        </div>
      </div>

      <div v-if="!validationResult.valid" class="error-banner" style="font-size: 0.8rem; margin-bottom: 0.6rem;">
        <div v-for="(iss, i) in validationResult.issues" :key="i">• {{ iss }}</div>
      </div>

      <!-- Optional AI one-sentence draft backfill -->
      <div class="ai-box">
        <div style="display: flex; gap: 0.45rem; flex-wrap: wrap; align-items: center;">
          <input
            v-model="aiIdeaPrompt"
            :maxlength="ERA_PACK_IDEA_LIMIT"
            placeholder="可选 · 输入一句话构想（如：蒸汽飞艇与齿轮行会林立的雾都港口），由 AI 回填词表与预设"
            style="flex: 1; min-width: 220px;"
            :disabled="!store.aiReady.value"
          />
          <button
            type="button"
            class="primary"
            :disabled="!store.aiReady.value || (!aiBusy && !aiIdeaPrompt.trim())"
            @click="handleAiGenerate"
          >
            {{ aiBusy ? '生成中…（取消）' : 'AI 生成词表草稿' }}
          </button>
        </div>
        <div v-if="!store.aiReady.value" class="muted" style="font-size: 0.78rem; margin-top: 0.25rem;">
          未启用 AI 时可全程手动编辑；开启 DeepSeek 或本地模型后可一句话辅助生成词表。
        </div>
        <div v-else-if="aiTip" :style="{ color: aiTipError ? 'var(--crimson)' : 'var(--ink-secondary)', fontSize: '0.8rem', marginTop: '0.25rem' }">
          {{ aiTip }}
        </div>
      </div>

      <nav class="tab-bar">
        <button type="button" @click="emit('worlds', clonePack(draftPack))">编辑演化规则</button>
        <button type="button" :class="{ active: activeTab === 'basic' }" @click="activeTab = 'basic'">基础信息</button>
        <button type="button" :class="{ active: activeTab === 'names' }" @click="activeTab = 'names'">人名与营生</button>
        <button type="button" :class="{ active: activeTab === 'presets' }" @click="activeTab = 'presets'">
          预设背景 ({{ draftPack.presets.length }})
        </button>
        <button type="button" :class="{ active: activeTab === 'content' }" @click="activeTab = 'content'">
          事件与委托 ({{ draftPack.worldEvents.length }}/{{ draftPack.questArchetypes.length }})
        </button>
      </nav>

      <div class="workshop-body">
        <div v-if="activeTab === 'basic'" class="form-grid">
          <div class="field-item">
            <label>时代包 ID（英文/下划线，保存识别用）</label>
            <input v-model="draftPack.id" maxlength="40" />
          </div>
          <div class="field-item">
            <label>时代包名称</label>
            <input v-model="draftPack.name" maxlength="32" />
          </div>
          <div class="field-item">
            <label>起始纪年（整数年份）</label>
            <input v-model.number="draftPack.startYear" type="number" />
          </div>
          <div class="field-item">
            <label>货币单位</label>
            <input v-model="draftPack.styleGuide.currencyUnit" maxlength="8" />
          </div>
          <div class="field-item full">
            <label>时代简介</label>
            <textarea v-model="draftPack.description" rows="2" maxlength="160" />
          </div>
          <div class="field-item full">
            <label>叙事文风指引</label>
            <input v-model="draftPack.styleGuide.tone" maxlength="80" />
          </div>
        </div>

        <div v-else-if="activeTab === 'names'" class="form-grid">
          <div class="field-item full">
            <label>姓氏表（顿号/逗号分隔，至少 5 个）</label>
            <textarea v-model="surnamesText" rows="2" />
          </div>
          <div class="field-item full">
            <label>男性名表（顿号/逗号分隔，至少 5 个）</label>
            <textarea v-model="maleNamesText" rows="2" />
          </div>
          <div class="field-item full">
            <label>女性名表（顿号/逗号分隔，至少 5 个）</label>
            <textarea v-model="femaleNamesText" rows="2" />
          </div>
          <div v-for="cls in socialClasses" :key="cls" class="field-item">
            <label>{{ SOCIAL_CLASS_LABELS[cls] }}营生（至少 1 个）</label>
            <input
              :value="getOccText(cls)"
              @input="setOccText(cls, ($event.target as HTMLInputElement).value)"
            />
          </div>
        </div>

        <div v-else-if="activeTab === 'presets'" class="preset-editor-list">
          <div v-for="(preset, idx) in draftPack.presets" :key="idx" class="sub-card">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.4rem;">
              <strong>预设 #{{ idx + 1 }} · {{ preset.name }}</strong>
              <button
                type="button"
                class="danger"
                style="padding: 0.15rem 0.5rem; font-size: 0.78rem;"
                :disabled="draftPack.presets.length <= 1"
                @click="removePresetCard(idx)"
              >
                移除
              </button>
            </div>
            <div class="form-grid">
              <div class="field-item">
                <label>预设名</label>
                <input v-model="preset.name" />
              </div>
              <div class="field-item">
                <label>默认混乱度</label>
                <select :value="preset.defaultChaos" @change="setPresetChaos(idx, ($event.target as HTMLSelectElement).value as ChaosLevel)">
                  <option value="peaceful">太平 (peaceful)</option>
                  <option value="unrest">动荡 (unrest)</option>
                  <option value="chaotic">乱世 (chaotic)</option>
                </select>
              </div>
              <div class="field-item">
                <label>朝代/纪年名</label>
                <input v-model="preset.dynastyName" />
              </div>
              <div class="field-item">
                <label>地域名</label>
                <input v-model="preset.regionName" />
              </div>
              <div class="field-item full">
                <label>一句话标语</label>
                <input v-model="preset.tagline" />
              </div>
              <div class="field-item full">
                <label>背景摘要</label>
                <textarea v-model="preset.summary" rows="2" />
              </div>
              <div class="field-item full">
                <label>初始势力（顿号/逗号分隔，至少 1 个）</label>
                <input
                  :value="preset.factions.join('、')"
                  @input="setPresetFactions(idx, ($event.target as HTMLInputElement).value)"
                />
              </div>
              <div class="field-item full">
                <label>风俗规矩</label>
                <input v-model="preset.customs" />
              </div>
              <div class="field-item full">
                <label>开局传闻（每行一条，至少 1 条）</label>
                <textarea
                  :value="preset.rumors.join('\n')"
                  rows="2"
                  @input="setPresetRumors(idx, ($event.target as HTMLTextAreaElement).value)"
                />
              </div>
            </div>
          </div>
          <button type="button" @click="addPresetCard">+ 新增预设背景卡</button>
        </div>

        <div v-else class="content-editor">
          <h4 class="serif" style="margin: 0 0 0.45rem;">委托原型（可改标题、摘要与赏银）</h4>
          <div v-for="q in draftPack.questArchetypes" :key="q.id" class="sub-card">
            <div class="form-grid">
              <div class="field-item">
                <label>标题模板（{{ q.id }}）</label>
                <input v-model="q.titleTemplate" />
              </div>
              <div class="field-item">
                <label>酬银 / 名声</label>
                <div style="display: flex; gap: 0.4rem;">
                  <input v-model.number="q.rewardMoney" type="number" min="0" style="width: 50%;" />
                  <input v-model.number="q.rewardReputation" type="number" style="width: 50%;" />
                </div>
              </div>
              <div class="field-item full">
                <label>委托简介</label>
                <input v-model="q.summaryTemplate" />
              </div>
            </div>
          </div>

          <h4 class="serif" style="margin: 0.85rem 0 0.45rem;">基础世界事件（前 8 条快编，其余保留底本）</h4>
          <div v-for="ev in draftPack.worldEvents.slice(0, 8)" :key="ev.id" class="sub-card">
            <div class="form-grid">
              <div class="field-item">
                <label>事件标题（{{ ev.domain }} · {{ ev.tier }}）</label>
                <input v-model="ev.title" />
              </div>
              <div class="field-item">
                <label>世界事实摘要</label>
                <input v-model="ev.factSummary" />
              </div>
              <div class="field-item full">
                <label>事件正文</label>
                <input v-model="ev.text" />
              </div>
            </div>
          </div>
        </div>
      </div>

      <footer class="workshop-foot">
        <button type="button" :disabled="!validationResult.valid" @click="handleExportJson">
          导出标准 EraPack JSON
        </button>
        <div style="display: flex; gap: 0.5rem;">
          <button type="button" @click="emit('close')">取消</button>
          <button type="button" class="primary" :disabled="!validationResult.valid" @click="handleApply">
            直接启用此时代包开局
          </button>
        </div>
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
  z-index: 60;
}
.workshop-modal {
  width: min(860px, 100%);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-card);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 1rem 1.2rem;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
}
.workshop-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.6rem;
  margin-bottom: 0.7rem;
}
.workshop-top-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
  margin-bottom: 0.6rem;
}
.base-select-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
}
.validation-pill {
  padding: 0.25rem 0.65rem;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 600;
}
.validation-pill.valid {
  background: var(--badge-crit-ok-bg);
  border: 1px solid var(--jade);
  color: var(--jade);
}
.validation-pill.invalid {
  background: var(--badge-crit-fail-bg);
  border: 1px solid var(--crimson);
  color: var(--crimson);
}
.ai-box {
  padding: 0.6rem 0.75rem;
  background: var(--bg-warm-banner);
  border: 1px solid var(--gold);
  border-radius: 6px;
  margin-bottom: 0.7rem;
}
.tab-bar {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
  margin-bottom: 0.65rem;
}
.tab-bar button.active {
  background: var(--btn-primary-bg);
  color: var(--btn-primary-text);
  border-color: var(--btn-primary-bg);
}
.workshop-body {
  flex: 1;
  overflow-y: auto;
  padding-right: 0.25rem;
  margin-bottom: 0.75rem;
}
.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.55rem;
}
@media (max-width: 640px) {
  .form-grid {
    grid-template-columns: 1fr;
  }
}
.field-item {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.field-item.full {
  grid-column: 1 / -1;
}
.field-item label {
  font-size: 0.8rem;
  color: var(--ink-secondary);
  font-weight: 600;
}
.sub-card {
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.65rem;
  background: var(--bg-panel);
  margin-bottom: 0.55rem;
}
.preset-editor-list,
.content-editor {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.workshop-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  border-top: 1px solid var(--border);
  padding-top: 0.65rem;
}
</style>
