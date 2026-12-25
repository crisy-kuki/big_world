<script setup lang="ts">
import { onMounted, ref } from 'vue';
import {
  exportWorldBlueprintJson,
  parseWorldBlueprintJson,
  suggestTraitsForGroupName,
} from '@/engine/codexEngine';
import { SOCIAL_CLASS_LABELS } from '@/engine/constants';
import AiSettingsModal from '@/ui/components/AiSettingsModal.vue';
import { useGameStore } from '@/ui/store/useGameStore';
import type { SocialClass } from '@/types/character';
import type { ChaosLevel, InitialGroupInput, KeyNpcInput } from '@/types/world';

const store = useGameStore();
const showAiModal = ref(false);

const selectedSlot = ref('slot_1');
const selectedPresetId = ref(store.eraPack.value.presets[0]?.id ?? 'stable_county');
const chaos = ref<ChaosLevel>(store.eraPack.value.presets[0]?.defaultChaos ?? 'peaceful');
const seed = ref(`dashishu-${Math.floor(Math.random() * 90000 + 10000)}`);

const showCustom = ref(false);
const premise = ref('');
const longBackground = ref('');
const dynastyName = ref('');
const factions = ref('');
const customs = ref('');
const collectiveEthos = ref('');
const initialGroups = ref<InitialGroupInput[]>([]);
const addingGroup = ref(false);
const grpName = ref('');
const grpTraitsText = ref('');
const grpDesc = ref('');
const grpAttitude = ref('');
const grpLocHint = ref<'city' | 'town' | 'village' | 'all'>('all');
const toneOverride = ref('');
const centralConflict = ref('');
const narrativeTaboos = ref('');
const rumor1 = ref('');
const rumor2 = ref('');
const keyNpcs = ref<KeyNpcInput[]>([]);
const blueprintTip = ref('');

// Inline form for adding a key NPC
const addingKeyNpc = ref(false);
const knName = ref('');
const knGender = ref<'male' | 'female'>('male');
const knAge = ref(34);
const knClass = ref<SocialClass>('gentry');
const knOccupation = ref('');
const knLocationHint = ref<'city' | 'town' | 'village'>('city');
const knGroupName = ref('');
const knAppearance = ref('');
const knTraitsText = ref('');
const knGoal = ref('');
const knSecret = ref('');

const socialClassOptions: SocialClass[] = [
  'destitute',
  'peasant',
  'artisan',
  'scholar',
  'merchant',
  'gentry',
];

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

function splitList(text: string): string[] {
  return text
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function seedGroupsFromPreset() {
  const preset = store.eraPack.value.presets.find((p) => p.id === selectedPresetId.value);
  if (!preset) return;
  const existingNames = new Set(initialGroups.value.map((g) => g.name));
  const locHints: Array<'city' | 'town' | 'village'> = ['city', 'town', 'village'];
  preset.factions.forEach((fac, idx) => {
    if (existingNames.has(fac)) return;
    initialGroups.value.push({
      name: fac,
      sharedTraits: suggestTraitsForGroupName(fac),
      locationHint: locHints[idx % locHints.length],
    });
  });
}

function addInitialGroupItem() {
  const name = grpName.value.trim();
  if (!name) return;
  const traits = splitList(grpTraitsText.value);
  initialGroups.value.push({
    name,
    sharedTraits: traits.length > 0 ? traits : suggestTraitsForGroupName(name),
    description: grpDesc.value.trim() || undefined,
    attitudeNote: grpAttitude.value.trim() || undefined,
    locationHint: grpLocHint.value,
  });
  grpName.value = '';
  grpTraitsText.value = '';
  grpDesc.value = '';
  grpAttitude.value = '';
  grpLocHint.value = 'all';
  addingGroup.value = false;
}

function removeInitialGroupItem(index: number) {
  initialGroups.value.splice(index, 1);
}

function addKeyNpcItem() {
  if (!knName.value.trim()) return;
  keyNpcs.value.push({
    name: knName.value.trim(),
    gender: knGender.value,
    age: Math.max(14, Math.min(85, Number(knAge.value) || 30)),
    socialClass: knClass.value,
    occupation: knOccupation.value.trim() || '地方要人',
    locationHint: knLocationHint.value,
    groupName: knGroupName.value.trim() || undefined,
    appearance: knAppearance.value.trim() || '眉目深沉，举止稳重。',
    traits: splitList(knTraitsText.value),
    goal: knGoal.value.trim() || '借乱局稳住基业。',
    secret: knSecret.value.trim() || '暗藏一桩不为人知的旧事。',
  });
  knName.value = '';
  knOccupation.value = '';
  knGroupName.value = '';
  knAppearance.value = '';
  knTraitsText.value = '';
  knGoal.value = '';
  knSecret.value = '';
  addingKeyNpc.value = false;
}

function removeKeyNpcItem(index: number) {
  keyNpcs.value.splice(index, 1);
}

function buildCustomPayload() {
  const rumors = [rumor1.value.trim(), rumor2.value.trim()].filter(Boolean);
  const hasCustom =
    premise.value.trim() ||
    longBackground.value.trim() ||
    dynastyName.value.trim() ||
    factions.value.trim() ||
    customs.value.trim() ||
    collectiveEthos.value.trim() ||
    initialGroups.value.length > 0 ||
    toneOverride.value.trim() ||
    centralConflict.value.trim() ||
    narrativeTaboos.value.trim() ||
    keyNpcs.value.length > 0 ||
    rumors.length > 0;

  if (!hasCustom) return undefined;

  return {
    premise: premise.value.trim(),
    longBackground: longBackground.value.trim() || undefined,
    dynastyName: dynastyName.value.trim() || undefined,
    factions: factions.value.trim() || undefined,
    customs: customs.value.trim() || undefined,
    collectiveEthos: collectiveEthos.value.trim() || undefined,
    initialGroups: initialGroups.value.length > 0 ? [...initialGroups.value] : undefined,
    toneOverride: toneOverride.value.trim() || undefined,
    centralConflict: centralConflict.value.trim() || undefined,
    narrativeTaboos: narrativeTaboos.value.trim() || undefined,
    keyNpcs: keyNpcs.value.length > 0 ? [...keyNpcs.value] : undefined,
    rumors: rumors.length > 0 ? rumors : undefined,
  };
}

function handleExportBlueprint() {
  const payload = buildCustomPayload() ?? { premise: '' };
  const json = exportWorldBlueprintJson(payload);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dashishu-world-blueprint.json`;
  a.click();
  URL.revokeObjectURL(url);
  blueprintTip.value = '已导出世界设定模板 JSON。';
}

async function handleImportBlueprint(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const parsed = parseWorldBlueprintJson(await file.text());
    premise.value = parsed.premise ?? '';
    longBackground.value = parsed.longBackground ?? '';
    dynastyName.value = parsed.dynastyName ?? '';
    factions.value = parsed.factions ?? '';
    customs.value = parsed.customs ?? '';
    collectiveEthos.value = parsed.collectiveEthos ?? '';
    initialGroups.value = parsed.initialGroups ? [...parsed.initialGroups] : [];
    toneOverride.value = parsed.toneOverride ?? '';
    centralConflict.value = parsed.centralConflict ?? '';
    narrativeTaboos.value = parsed.narrativeTaboos ?? '';
    keyNpcs.value = parsed.keyNpcs ? [...parsed.keyNpcs] : [];
    rumor1.value = parsed.rumors?.[0] ?? '';
    rumor2.value = parsed.rumors?.[1] ?? '';
    showCustom.value = true;
    blueprintTip.value = '已成功导入世界设定模板！';
  } catch (err) {
    blueprintTip.value = err instanceof Error ? err.message : String(err);
  } finally {
    input.value = '';
  }
}

async function handleCreate() {
  await store.startNewWorld(selectedSlot.value, {
    seed: seed.value.trim() || 'default-seed',
    eraId: store.eraPack.value.id,
    presetId: selectedPresetId.value,
    chaos: chaos.value,
    customBackground: buildCustomPayload(),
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
            {{
              showCustom
                ? '收起世界书与故事设定'
                : '+ 自定义长背景 / 群体性格划分 / 关键人物 / 故事走向（可选）'
            }}
          </button>
        </div>

        <div v-if="showCustom" class="custom-box">
          <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap; margin-bottom: 0.65rem;">
            <strong class="serif">世界书与故事设定</strong>
            <div style="display: flex; gap: 0.4rem; align-items: center;">
              <button type="button" style="padding: 0.2rem 0.5rem; font-size: 0.8rem;" @click="handleExportBlueprint">
                导出模板
              </button>
              <label class="file-btn">
                导入模板
                <input type="file" accept=".json,application/json" style="display: none;" @change="handleImportBlueprint" />
              </label>
            </div>
          </div>
          <p v-if="blueprintTip" class="muted" style="margin: 0 0 0.55rem; font-size: 0.84rem;">{{ blueprintTip }}</p>

          <div class="field">
            <label>一句话梗概</label>
            <textarea v-model="premise" rows="2" placeholder="例：连年大雪封关，盐引尽归藩镇把持……"></textarea>
          </div>
          <div class="field">
            <label>社会长背景设定（支持多段：朝廷格局、阶层压迫、民生经济、历史渊源）</label>
            <textarea
              v-model="longBackground"
              rows="4"
              placeholder="可写几百到上千字详尽世界观设定；建世界后会成为故事与 AI 的持久设定底座，局内也可随时修改……"
            ></textarea>
          </div>
          <div class="field">
            <label>朝代/世界名</label>
            <input v-model="dynastyName" placeholder="留空则沿用预设朝代名" />
          </div>
          <div class="field">
            <label>核心势力（顿号或逗号分隔，开局会自动生成可编辑的群体特征卡）</label>
            <input v-model="factions" placeholder="例：铁衣卫、河帮、青云书院" />
          </div>
          <div class="field">
            <label>风貌或规矩</label>
            <input v-model="customs" placeholder="例：入城须验路引，夜半禁行" />
          </div>

          <hr style="border: none; border-top: 1px dashed var(--border); margin: 0.75rem 0;" />

          <div class="field">
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
              <label>按人物群体划分性格（{{ initialGroups.length }} 个群体，不同群体各自拥有独立性格，不再全员同质）</label>
              <div style="display: flex; gap: 0.35rem;">
                <button
                  type="button"
                  style="padding: 0.18rem 0.5rem; font-size: 0.78rem;"
                  @click="seedGroupsFromPreset"
                >
                  带入预设势力
                </button>
                <button
                  v-if="!addingGroup"
                  type="button"
                  style="padding: 0.18rem 0.5rem; font-size: 0.78rem;"
                  @click="addingGroup = true"
                >
                  + 添加群体
                </button>
              </div>
            </div>
            <p class="muted" style="margin: 0; font-size: 0.8rem;">
              未自定义时，系统也会按「官府/帮派/书院/宗族/商行」与「寒门/农家/匠户/书香/商贾/士绅」自动分群赋予不同性格。
            </p>

            <div v-for="(g, idx) in initialGroups" :key="idx" class="kn-item">
              <div>
                <strong>{{ g.name }}</strong>
                <span class="badge" style="margin-left: 0.3rem;">
                  {{ g.locationHint === 'city' ? '州城' : g.locationHint === 'town' ? '集镇' : g.locationHint === 'village' ? '村落' : '全境' }}
                </span>
                <div class="muted" style="font-size: 0.82rem;">
                  专属性格：{{ g.sharedTraits.join('、') }}
                </div>
              </div>
              <button type="button" class="danger" style="padding: 0.15rem 0.45rem; font-size: 0.78rem;" @click="removeInitialGroupItem(idx)">删</button>
            </div>

            <div v-if="addingGroup" class="kn-form">
              <div class="kn-row">
                <input v-model="grpName" placeholder="群体名（如：清河州衙、漕帮、青云书院）" style="flex: 1;" />
                <select v-model="grpLocHint">
                  <option value="all">全境</option>
                  <option value="city">州城</option>
                  <option value="town">集镇</option>
                  <option value="village">村落</option>
                </select>
              </div>
              <input v-model="grpTraitsText" placeholder="该群体专属性格词（顿号分隔，如：严苛盘查、看重权势、戒备多疑）" />
              <input v-model="grpDesc" placeholder="群体习俗与行事风格（可选）" />
              <input v-model="grpAttitude" placeholder="对外态度备注（可选）" />
              <div style="display: flex; gap: 0.45rem;">
                <button type="button" class="primary" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addInitialGroupItem">确认添加群体</button>
                <button type="button" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addingGroup = false">取消</button>
              </div>
            </div>
          </div>

          <div class="field">
            <label>时代社会大风气（宏观环境描述，各群体具体性格以上方划分为准）</label>
            <textarea
              v-model="collectiveEthos"
              rows="2"
              placeholder="例：北境连年兵荒，官民互不信任，各派系皆划地自保"
            ></textarea>
          </div>

          <hr style="border: none; border-top: 1px dashed var(--border); margin: 0.75rem 0;" />

          <div class="field">
            <label>叙事文风基调（留空用默认古风）</label>
            <input v-model="toneOverride" placeholder="例：史记列传冷峻写实 / 市井世情讽刺 / 江湖快意恩仇" />
          </div>
          <div class="field">
            <label>核心矛盾 / 时代暗线（决定故事与委托的大方向）</label>
            <textarea
              v-model="centralConflict"
              rows="2"
              placeholder="例：北境盐税翻倍，州府与河帮暗中争夺私盐密账，三年内必起兵戈"
            ></textarea>
          </div>
          <div class="field">
            <label>叙事偏好与禁区</label>
            <input v-model="narrativeTaboos" placeholder="例：少写无脑打杀，多写利益权衡与人情两难；不要轻易大团圆" />
          </div>

          <hr style="border: none; border-top: 1px dashed var(--border); margin: 0.75rem 0;" />

          <div class="field">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <label>关键人物设定（{{ keyNpcs.length }}/5 位，会直接生成为地图上可交互的真实人物）</label>
              <button
                v-if="keyNpcs.length < 5 && !addingKeyNpc"
                type="button"
                style="padding: 0.18rem 0.5rem; font-size: 0.8rem;"
                @click="addingKeyNpc = true"
              >
                + 添加关键人物
              </button>
            </div>

            <div v-for="(kn, idx) in keyNpcs" :key="idx" class="kn-item">
              <div>
                <strong>{{ kn.name }}</strong>
                <span class="badge" style="margin-left: 0.3rem;">{{ SOCIAL_CLASS_LABELS[kn.socialClass] }}·{{ kn.occupation }}</span>
                <span v-if="kn.groupName" class="badge" style="margin-left: 0.3rem;">{{ kn.groupName }}</span>
                <div class="muted" style="font-size: 0.82rem;">
                  性格：{{ kn.traits.join('、') || '沉稳' }} ｜ 所图：{{ kn.goal }}
                </div>
              </div>
              <button type="button" class="danger" style="padding: 0.15rem 0.45rem; font-size: 0.78rem;" @click="removeKeyNpcItem(idx)">删</button>
            </div>

            <div v-if="addingKeyNpc" class="kn-form">
              <div class="kn-row">
                <input v-model="knName" placeholder="姓名（必填）" />
                <select v-model="knGender">
                  <option value="male">男</option>
                  <option value="female">女</option>
                </select>
                <input v-model.number="knAge" type="number" min="14" max="85" placeholder="年龄" style="width: 72px;" />
              </div>
              <div class="kn-row">
                <select v-model="knClass">
                  <option v-for="sc in socialClassOptions" :key="sc" :value="sc">{{ SOCIAL_CLASS_LABELS[sc] }}</option>
                </select>
                <input v-model="knOccupation" placeholder="身份/营生（如：盐运使、游方郎中）" />
                <select v-model="knLocationHint">
                  <option value="city">州城</option>
                  <option value="town">集镇</option>
                  <option value="village">村落</option>
                </select>
              </div>
              <input v-model="knGroupName" placeholder="所属群体/势力（可选，自动建群体卡）" />
              <input v-model="knAppearance" placeholder="外貌一句话" />
              <input v-model="knTraitsText" placeholder="个人特质（顿号分隔，自动生成特质描述卡）" />
              <input v-model="knGoal" placeholder="当下所图/目标" />
              <input v-model="knSecret" placeholder="隐秘/软肋" />
              <div style="display: flex; gap: 0.45rem;">
                <button type="button" class="primary" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addKeyNpcItem">确认添加</button>
                <button type="button" style="padding: 0.2rem 0.6rem; font-size: 0.82rem;" @click="addingKeyNpc = false">取消</button>
              </div>
            </div>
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
.file-btn {
  display: inline-block;
  padding: 0.2rem 0.55rem;
  font-size: 0.8rem;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: var(--bg-card);
  cursor: pointer;
}
.kn-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.6rem;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: 6px;
  margin-bottom: 0.4rem;
}
.kn-form {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.65rem;
  background: #faf6ec;
  border: 1px solid var(--gold);
  border-radius: 6px;
}
.kn-row {
  display: flex;
  gap: 0.4rem;
}
.kn-row > * {
  flex: 1;
}
</style>
