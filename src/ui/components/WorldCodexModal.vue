<script setup lang="ts">
import { computed, ref } from 'vue';
import { exportWorldBlueprintJson } from '@/engine/codexEngine';
import { SOCIAL_CLASS_LABELS } from '@/engine/constants';
import type { GroupCard, PersonalTraitCard } from '@/types/world';
import { useGameStore } from '@/ui/store/useGameStore';

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useGameStore();
const save = computed(() => store.worldSave.value!);
const pc = computed(() => store.activeCharacter.value);

const tab = ref<'groups' | 'traits' | 'bible'>('groups');
const traitFilter = ref<'all' | 'player' | 'local'>('all');
const statusTip = ref('');

// Group card editing state
const editingGroupId = ref<string | 'NEW' | null>(null);
const grpName = ref('');
const grpTraitsText = ref('');
const grpDesc = ref('');
const grpAttitude = ref('');
const grpLocationId = ref('');

// Trait card editing state
const editingTraitId = ref<string | 'NEW' | null>(null);
const trtName = ref('');
const trtCharId = ref('');
const trtSummary = ref('');
const trtGuide = ref('');

// Story directives editing state
const dirLongBg = ref(save.value.storyDirectives?.longBackground ?? '');
const dirEthos = ref(save.value.storyDirectives?.collectiveEthos ?? '');
const dirCommonTraits = ref((save.value.storyDirectives?.commonTraits ?? []).join('、'));
const dirTone = ref(save.value.storyDirectives?.toneOverride ?? '');
const dirConflict = ref(save.value.storyDirectives?.centralConflict ?? '');
const dirTaboos = ref(save.value.storyDirectives?.narrativeTaboos ?? '');

const aliveCharacters = computed(() =>
  Object.values(save.value.characters)
    .filter((c) => c.status === 'alive')
    .sort((a, b) => (a.isPlayerControlled ? -1 : b.isPlayerControlled ? 1 : a.isKeyNpc ? -1 : 0)),
);

const keyNpcs = computed(() =>
  Object.values(save.value.characters).filter((c) => c.isKeyNpc),
);

function groupMembers(groupId: string) {
  return Object.values(save.value.characters).filter(
    (c) => c.status === 'alive' && (c.groupIds ?? []).includes(groupId),
  );
}

const filteredTraits = computed(() => {
  const all = save.value.traitCards ?? [];
  if (traitFilter.value === 'player') {
    return all.filter((t) => t.characterId === pc.value?.id);
  }
  if (traitFilter.value === 'local') {
    const locId = pc.value?.locationId;
    const localIds = new Set(
      Object.values(save.value.characters)
        .filter((c) => c.status === 'alive' && c.locationId === locId)
        .map((c) => c.id),
    );
    return all.filter((t) => !t.characterId || localIds.has(t.characterId));
  }
  return all;
});

function sourceLabel(source: GroupCard['source']): string {
  if (source === 'world_setup') return '开局设定';
  if (source === 'encounter') return '游历发现';
  if (source === 'ai') return 'AI 生成';
  return '玩家自建';
}

function splitTags(text: string): string[] {
  return text
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function startNewGroup() {
  editingGroupId.value = 'NEW';
  grpName.value = '';
  grpTraitsText.value = '';
  grpDesc.value = '';
  grpAttitude.value = '';
  grpLocationId.value = pc.value?.locationId ?? '';
}

function startEditGroup(card: GroupCard) {
  editingGroupId.value = card.id;
  grpName.value = card.name;
  grpTraitsText.value = card.sharedTraits.join('、');
  grpDesc.value = card.description;
  grpAttitude.value = card.attitudeNote ?? '';
  grpLocationId.value = card.locationId ?? '';
}

async function commitGroupEdit() {
  if (!grpName.value.trim()) return;
  await store.saveGroupCard({
    id: editingGroupId.value === 'NEW' ? undefined : editingGroupId.value ?? undefined,
    name: grpName.value.trim(),
    locationId: grpLocationId.value || undefined,
    sharedTraits: splitTags(grpTraitsText.value),
    description: grpDesc.value.trim(),
    attitudeNote: grpAttitude.value.trim() || undefined,
  });
  editingGroupId.value = null;
  statusTip.value = '群体特征卡已保存，后续叙事与 AI 将立即遵循新设定。';
}

function startNewTrait() {
  editingTraitId.value = 'NEW';
  trtName.value = '';
  trtCharId.value = pc.value?.id ?? '';
  trtSummary.value = '';
  trtGuide.value = '';
}

function startEditTrait(card: PersonalTraitCard) {
  editingTraitId.value = card.id;
  trtName.value = card.name;
  trtCharId.value = card.characterId ?? '';
  trtSummary.value = card.summary;
  trtGuide.value = card.behaviorGuide;
}

async function commitTraitEdit() {
  if (!trtName.value.trim()) return;
  await store.saveTraitCard({
    id: editingTraitId.value === 'NEW' ? undefined : editingTraitId.value ?? undefined,
    name: trtName.value.trim(),
    characterId: trtCharId.value || undefined,
    summary: trtSummary.value.trim(),
    behaviorGuide: trtGuide.value.trim(),
  });
  editingTraitId.value = null;
  statusTip.value = '个人特质卡已保存，角色档案与 AI 扮演上下文已同步。';
}

async function commitDirectives() {
  await store.saveStoryDirectives({
    longBackground: dirLongBg.value.trim(),
    collectiveEthos: dirEthos.value.trim(),
    commonTraits: splitTags(dirCommonTraits.value),
    toneOverride: dirTone.value.trim() || undefined,
    centralConflict: dirConflict.value.trim() || undefined,
    narrativeTaboos: dirTaboos.value.trim() || undefined,
  });
  statusTip.value = '世界长背景与故事走向设定已更新，下一幕立即生效。';
}

function handleExportBlueprint() {
  const json = exportWorldBlueprintJson({
    premise: save.value.customBackground?.premise ?? save.value.worldSummary,
    dynastyName: save.value.customBackground?.dynastyName,
    factions: save.value.factions.join('、'),
    customs: save.value.customs,
    longBackground: dirLongBg.value.trim() || undefined,
    collectiveEthos: dirEthos.value.trim() || undefined,
    initialGroups: (save.value.groupCards ?? []).map((g) => ({
      name: g.name,
      sharedTraits: g.sharedTraits,
      description: g.description,
      attitudeNote: g.attitudeNote,
    })),
    toneOverride: dirTone.value.trim() || undefined,
    centralConflict: dirConflict.value.trim() || undefined,
    narrativeTaboos: dirTaboos.value.trim() || undefined,
    keyNpcs: save.value.customBackground?.keyNpcs,
    rumors: save.value.customBackground?.rumors,
  });
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dashishu-blueprint-${save.value.worldTitle.slice(0, 12)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  statusTip.value = '已导出当前世界设定模板 JSON，开新局时可直接导入复用。';
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-card card">
      <header class="modal-header">
        <div class="tabs">
          <button :class="{ primary: tab === 'groups' }" @click="tab = 'groups'">
            群体特征卡（{{ (save.groupCards ?? []).length }}）
          </button>
          <button :class="{ primary: tab === 'traits' }" @click="tab = 'traits'">
            个人特质卡（{{ (save.traitCards ?? []).length }}）
          </button>
          <button :class="{ primary: tab === 'bible' }" @click="tab = 'bible'">
            长背景与故事走向
          </button>
        </div>
        <button @click="emit('close')">关闭</button>
      </header>

      <div v-if="statusTip" class="tip-banner">
        <span>{{ statusTip }}</span>
        <button style="padding: 0.1rem 0.45rem; font-size: 0.78rem;" @click="statusTip = ''">好</button>
      </div>

      <!-- Tab 1: 群体特征卡 -->
      <div v-if="tab === 'groups'" class="panel-body">
        <div class="toolbar">
          <p class="muted" style="margin: 0;">
            初抵新地或结交新势力时会收录群体特征卡；点击任意卡片可随时修改，改动会直接影响后续故事与 AI。
          </p>
          <div style="display: flex; gap: 0.45rem; flex-shrink: 0;">
            <button type="button" :disabled="store.codexBusy.value" @click="store.discoverNewGroupHere()">
              {{ store.codexBusy.value ? '探访中…' : '探访当地新群体' }}
            </button>
            <button type="button" class="primary" @click="startNewGroup">+ 新建群体卡</button>
          </div>
        </div>

        <div v-if="editingGroupId" class="editor-box">
          <h4 class="serif" style="margin: 0 0 0.5rem;">
            {{ editingGroupId === 'NEW' ? '新建群体特征卡' : '编辑群体特征卡' }}
          </h4>
          <div class="grid-2">
            <div class="field">
              <label>群体 / 势力名称</label>
              <input v-model="grpName" placeholder="例：黑水盐帮、南山猎户" />
            </div>
            <div class="field">
              <label>主要活跃地点</label>
              <select v-model="grpLocationId">
                <option value="">全境 / 不限地点</option>
                <option v-for="loc in save.map.locations" :key="loc.id" :value="loc.id">
                  {{ loc.name }}
                </option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>群体共同特征（顿号或逗号分隔）</label>
            <input v-model="grpTraitsText" placeholder="例：抱团排外、重义轻财、忌讳官差" />
          </div>
          <div class="field">
            <label>群体描述（习俗、内部规矩、行事风格）</label>
            <textarea v-model="grpDesc" rows="3" placeholder="描写这个群体的来历、规矩与共同习性…"></textarea>
          </div>
          <div class="field">
            <label>对外态度 / 交往备注</label>
            <input v-model="grpAttitude" placeholder="例：出手阔绰可套近乎，提及税银便立刻翻脸" />
          </div>
          <div class="editor-actions">
            <button type="button" class="primary" @click="commitGroupEdit">保存卡片</button>
            <button type="button" @click="editingGroupId = null">取消</button>
          </div>
        </div>

        <div v-if="(save.groupCards ?? []).length === 0" class="muted">
          尚未收录群体特征卡，可在游历中结识或点击右上角新建。
        </div>
        <div v-else class="card-grid">
          <article v-for="g in save.groupCards" :key="g.id" class="codex-card">
            <div class="codex-card-head">
              <div>
                <strong class="serif">{{ g.name }}</strong>
                <span v-if="g.locationName" class="badge" style="margin-left: 0.35rem;">{{ g.locationName }}</span>
                <span class="badge" style="margin-left: 0.3rem;">{{ sourceLabel(g.source) }}</span>
                <span v-if="g.userEdited" class="badge crit_success" style="margin-left: 0.3rem;">已自定义</span>
              </div>
              <div class="card-ops">
                <button type="button" @click="startEditGroup(g)">修改</button>
                <button type="button" class="danger" @click="store.removeGroupCard(g.id)">删</button>
              </div>
            </div>
            <div class="tag-row">
              <span v-for="t in g.sharedTraits" :key="t" class="trait-pill">{{ t }}</span>
            </div>
            <p class="card-desc">{{ g.description }}</p>
            <p v-if="g.attitudeNote" class="muted" style="margin: 0.3rem 0 0; font-size: 0.85rem;">
              交往之道：{{ g.attitudeNote }}
            </p>
            <p class="muted" style="margin: 0.3rem 0 0; font-size: 0.82rem;">
              在世成员（{{ groupMembers(g.id).length }} 人）：
              {{
                groupMembers(g.id).length > 0
                  ? groupMembers(g.id)
                      .slice(0, 5)
                      .map((m) => `${m.name}(${m.occupation})`)
                      .join('、') + (groupMembers(g.id).length > 5 ? ' 等' : '')
                  : '暂未发现归属此群体的有名人物'
              }}
            </p>
          </article>
        </div>
      </div>

      <!-- Tab 2: 个人特质卡 -->
      <div v-else-if="tab === 'traits'" class="panel-body">
        <div class="toolbar">
          <div style="display: flex; gap: 0.4rem;">
            <button type="button" :class="{ primary: traitFilter === 'all' }" @click="traitFilter = 'all'">全部</button>
            <button type="button" :class="{ primary: traitFilter === 'player' }" @click="traitFilter = 'player'">仅主角</button>
            <button type="button" :class="{ primary: traitFilter === 'local' }" @click="traitFilter = 'local'">本地人物</button>
          </div>
          <button type="button" class="primary" @click="startNewTrait">+ 新建个人特质卡</button>
        </div>

        <div v-if="editingTraitId" class="editor-box">
          <h4 class="serif" style="margin: 0 0 0.5rem;">
            {{ editingTraitId === 'NEW' ? '新建个人特质卡' : '编辑个人特质卡' }}
          </h4>
          <div class="grid-2">
            <div class="field">
              <label>特质名称</label>
              <input v-model="trtName" placeholder="例：嗜酒藏锋、护短死板" />
            </div>
            <div class="field">
              <label>归属人物（留空则为通用特质）</label>
              <select v-model="trtCharId">
                <option value="">全世通用特质词条</option>
                <option v-for="c in aliveCharacters" :key="c.id" :value="c.id">
                  {{ c.name }}{{ c.isPlayerControlled ? '（主角）' : c.isKeyNpc ? '（关键人物）' : `（${c.occupation}）` }}
                </option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>一句概括</label>
            <input v-model="trtSummary" placeholder="例：外粗内细，酒后反而最警觉" />
          </div>
          <div class="field">
            <label>言行表现与底线指南</label>
            <textarea v-model="trtGuide" rows="3" placeholder="描写该特质在对话、抉择与危急关头的具体表现…"></textarea>
          </div>
          <div class="editor-actions">
            <button type="button" class="primary" @click="commitTraitEdit">保存特质卡</button>
            <button type="button" @click="editingTraitId = null">取消</button>
          </div>
        </div>

        <div v-if="filteredTraits.length === 0" class="muted">
          当前筛选下暂无个人特质卡，与人物搭话、游历发现或点击右上角新建即可收录。
        </div>
        <div v-else class="card-grid">
          <article v-for="t in filteredTraits" :key="t.id" class="codex-card">
            <div class="codex-card-head">
              <div>
                <strong class="serif">【{{ t.name }}】</strong>
                <span class="badge" style="margin-left: 0.35rem;">{{ t.characterName || '通用特质' }}</span>
                <span class="badge" style="margin-left: 0.3rem;">{{ sourceLabel(t.source) }}</span>
                <span v-if="t.userEdited" class="badge crit_success" style="margin-left: 0.3rem;">已自定义</span>
              </div>
              <div class="card-ops">
                <button type="button" @click="startEditTrait(t)">修改</button>
                <button type="button" class="danger" @click="store.removeTraitCard(t.id)">删</button>
              </div>
            </div>
            <p style="margin: 0.35rem 0 0.2rem; font-weight: 600; font-size: 0.9rem;">{{ t.summary }}</p>
            <p class="card-desc">{{ t.behaviorGuide }}</p>
          </article>
        </div>
      </div>

      <!-- Tab 3: 长背景与故事走向 -->
      <div v-else class="panel-body">
        <div class="toolbar">
          <p class="muted" style="margin: 0;">
            以下设定随时可修改，保存后立刻作用于下一幕 AI 叙述、委托润色与自由行动判定。
          </p>
          <button type="button" @click="handleExportBlueprint">导出设定模板 JSON</button>
        </div>

        <div class="field">
          <label>社会长背景设定（朝廷格局、阶层结构、经济与历史渊源）</label>
          <textarea v-model="dirLongBg" rows="4" placeholder="写下更详尽的社会背景设定，支持多段描述…"></textarea>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>时代社会大风气（宏观背景）</label>
            <textarea v-model="dirEthos" rows="2" placeholder="例：北境连年兵荒，官民互不信任，各派系皆划地自保"></textarea>
          </div>
          <div class="field">
            <label>叙事文风基调覆盖（留空用默认古风）</label>
            <input v-model="dirTone" placeholder="例：史记列传冷峻写实 / 市井世情讽刺 / 江湖孤侠气" />
            <div class="muted" style="margin-top: 0.45rem; font-size: 0.82rem;">
              不同人物群体的性格与特质请前往
              <button type="button" style="padding: 0.1rem 0.45rem; font-size: 0.78rem;" @click="tab = 'groups'">
                群体特征卡
              </button>
              按群体分别划分。
            </div>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>核心矛盾 / 时代暗线</label>
            <textarea v-model="dirConflict" rows="2" placeholder="例：北境盐税翻倍，州府与河帮暗中争夺私盐密账，战火一触即发"></textarea>
          </div>
          <div class="field">
            <label>叙事偏好与禁区</label>
            <textarea v-model="dirTaboos" rows="2" placeholder="例：少写无脑死斗，多写利益权衡与两难人情；切忌轻易大团圆和解"></textarea>
          </div>
        </div>

        <div style="margin-top: 0.5rem;">
          <button type="button" class="primary" @click="commitDirectives">保存世界背景与故事走向</button>
        </div>

        <div v-if="keyNpcs.length > 0" style="margin-top: 1.1rem; border-top: 1px solid var(--border); padding-top: 0.8rem;">
          <h4 class="serif" style="margin: 0 0 0.5rem;">本世关键人物（{{ keyNpcs.length }} 位）</h4>
          <div class="card-grid">
            <article v-for="kn in keyNpcs" :key="kn.id" class="codex-card">
              <strong>{{ kn.name }}</strong>
              <span class="badge" style="margin-left: 0.35rem;">{{ SOCIAL_CLASS_LABELS[kn.socialClass] }}·{{ kn.occupation }}</span>
              <span v-if="kn.status === 'dead'" class="badge crit_failure" style="margin-left: 0.3rem;">已故</span>
              <p class="card-desc" style="margin-top: 0.3rem;">{{ kn.appearance }}</p>
              <div class="muted" style="font-size: 0.84rem;">性格：{{ kn.traits.join('、') }} ｜ 所图：{{ kn.goal }}</div>
            </article>
          </div>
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
  z-index: 60;
}
.modal-card {
  width: min(880px, 96vw);
  max-height: 88vh;
  overflow-y: auto;
}
.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding-bottom: 0.7rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 0.8rem;
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}
.tip-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  background: #edf5ee;
  border: 1px solid #8bb194;
  color: #1f4d2c;
  padding: 0.45rem 0.7rem;
  border-radius: 6px;
  font-size: 0.88rem;
  margin-bottom: 0.75rem;
}
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.8rem;
  flex-wrap: wrap;
  margin-bottom: 0.8rem;
}
.editor-box {
  background: #faf6ec;
  border: 1px solid var(--gold);
  border-radius: 8px;
  padding: 0.8rem;
  margin-bottom: 0.9rem;
}
.editor-actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.5rem;
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}
@media (max-width: 700px) {
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin-bottom: 0.65rem;
}
.field label {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--ink-secondary);
}
.card-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}
@media (max-width: 700px) {
  .card-grid {
    grid-template-columns: 1fr;
  }
}
.codex-card {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.7rem 0.8rem;
}
.codex-card-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.4rem;
}
.card-ops {
  display: flex;
  gap: 0.3rem;
  flex-shrink: 0;
}
.card-ops button {
  padding: 0.15rem 0.45rem;
  font-size: 0.78rem;
}
.tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0.4rem 0;
}
.trait-pill {
  display: inline-block;
  padding: 0.12rem 0.5rem;
  border-radius: 999px;
  background: var(--bg-accent);
  border: 1px solid var(--border-strong);
  font-size: 0.8rem;
}
.card-desc {
  margin: 0.25rem 0 0;
  font-size: 0.88rem;
  line-height: 1.5;
}
</style>
