<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import {
  ATTRIBUTE_LABELS,
  BASELINE,
  QUEST_STATUS_LABELS,
  RELATIONSHIP_TYPE_LABELS,
  SKILL_LABELS,
  SOCIAL_CLASS_LABELS,
} from '@/engine/constants';
import { getLocationModifiers } from '@/engine/locationStatus';
import { npcSeasonStatus } from '@/engine/npcMemory';
import {
  computePawnValue,
  findClueRivalBuyers,
  getEstateAtLocation,
  getEstatePurchaseCost,
  isNotorious,
} from '@/engine/sceneEngine';
import type { AttributeKey, SkillKey } from '@/types/character';
import type { WorldSave } from '@/types/world';
import type { ActiveQuestSummary, GameCommand } from '@/types/scene';
import FamilyTeaching from './FamilyTeaching.vue';
import ProfessionPanel from './ProfessionPanel.vue';

const RelationGraphView = defineAsyncComponent(() => import('@/ui/components/RelationGraphView.vue'));

const props = defineProps<{
  save: WorldSave;
  quests?: ActiveQuestSummary[];
  disabled?: boolean;
  aiReady?: boolean;
  initialTab?: 'character' | 'relations' | 'quests' | 'career';
}>();

const emit = defineEmits<{
  (e: 'command', cmd: GameCommand): void;
  (e: 'close'): void;
  (e: 'open-codex'): void;
  (e: 'locate-local'): void;
  (e: 'talk-npc-direct', npcId: string): void;
  (e: 'free-chat-direct', npcId: string): void;
  (e: 'visit-retired-direct', legendCharId: string): void;
  (e: 'use-item', itemId: string): void;
  (e: 'pawn-item', itemId: string): void;
  (e: 'gift-item', itemId: string, npcId: string): void;
  (e: 'sell-clue', clueId: string, buyerNpcId: string): void;
  (e: 'submit-clue-yamen', clueId: string): void;
  (e: 'buy-estate', customName?: string): void;
  (e: 'seal-estate-cache', estateId: string, itemIds: string[], message: string): void;
  (e: 'open-estate-cache', estateId: string): void;
}>();

const tab = ref<NonNullable<typeof props.initialTab>>(props.initialTab ?? 'character');
const relationViewMode = ref<'graph' | 'list'>('graph');
const giftTargetByItem = ref<Record<string, string>>({});
const buyerTargetByClue = ref<Record<string, string>>({});
const estateNameInput = ref('');
const cacheMsgInput = ref('');
const cacheSelectedItemIds = ref<string[]>([]);
const pc = computed(() => props.save.characters[props.save.activeCharacterId]);
const age = computed(() => (pc.value ? props.save.year - pc.value.birthYear : 0));
const currentLoc = computed(() =>
  props.save.map.locations.find((l) => l.id === pc.value?.locationId),
);
const currentPawnBonusRatio = computed(() => getLocationModifiers(currentLoc.value).pawnBonusRatio);
const canManageItems = computed(
  () => props.save.phase === 'adult' && !props.save.pendingRoll && !props.disabled,
);
const localAliveNpcs = computed(() =>
  Object.values(props.save.characters).filter(
    (c) =>
      c.status === 'alive' &&
      !c.isPlayerControlled &&
      c.locationId === pc.value?.locationId,
  ),
);
const medHealAmount = computed(() => (pc.value && pc.value.skills.medicine >= 1 ? 7 : 5));

function selectedGiftNpc(itemId: string): string {
  const chosen = giftTargetByItem.value[itemId];
  if (chosen && localAliveNpcs.value.some((n) => n.id === chosen)) return chosen;
  return localAliveNpcs.value[0]?.id ?? '';
}

const giftedNpcIds = computed(() => new Set(
  localAliveNpcs.value.filter(npc => npcSeasonStatus(props.save, npc.id).gifted).map(npc => npc.id),
));

function handleGiftItem(itemId: string) {
  const npcId = selectedGiftNpc(itemId);
  if (!npcId) return;
  emit('gift-item', itemId, npcId);
}

const clueEntries = computed(() =>
  (props.save.clues ?? []).map((clue) => ({
    clue,
    buyers: findClueRivalBuyers(props.save, clue),
  })),
);

function selectedClueBuyer(clueId: string, buyers: Array<{ npcId: string }>): string {
  const chosen = buyerTargetByClue.value[clueId];
  if (chosen && buyers.some((b) => b.npcId === chosen)) return chosen;
  return buyers[0]?.npcId ?? '';
}

function handleSellClue(clueId: string, buyers: Array<{ npcId: string }>) {
  const buyerId = selectedClueBuyer(clueId, buyers);
  if (!buyerId) return;
  emit('sell-clue', clueId, buyerId);
}

const canFenceHere = computed(
  () => currentLoc.value?.kind !== 'wilderness' || isNotorious(pc.value),
);

const allEstates = computed(() => props.save.estates ?? []);
const locNameById = computed(() => new Map(props.save.map.locations.map((l) => [l.id, l.name])));
const estateHereIntact = computed(() =>
  currentLoc.value ? getEstateAtLocation(props.save, currentLoc.value.id, true) : undefined,
);
const canBuyEstateHere = computed(
  () =>
    canManageItems.value &&
    Boolean(currentLoc.value && currentLoc.value.kind !== 'wilderness' && !estateHereIntact.value),
);
const estateBuyCostHere = computed(() =>
  currentLoc.value ? getEstatePurchaseCost(currentLoc.value.kind) : 180,
);
const sealableItems = computed(() =>
  (pc.value?.inventory ?? []).filter((i) => i.category !== 'quest'),
);

const maxCacheAddHere = computed(() => {
  const existing = estateHereIntact.value?.cache?.items.length ?? 0;
  return Math.max(0, 2 - existing);
});

watch(sealableItems, (items) => {
  const validIds = new Set(items.map((i) => i.id));
  const pruned = cacheSelectedItemIds.value.filter((id) => validIds.has(id));
  if (pruned.length !== cacheSelectedItemIds.value.length) {
    cacheSelectedItemIds.value = pruned;
  }
});

watch(maxCacheAddHere, (cap) => {
  if (cacheSelectedItemIds.value.length > cap) {
    cacheSelectedItemIds.value = cacheSelectedItemIds.value.slice(0, cap);
  }
});

function toggleCacheItem(itemId: string) {
  if (cacheSelectedItemIds.value.includes(itemId)) {
    cacheSelectedItemIds.value = cacheSelectedItemIds.value.filter((id) => id !== itemId);
  } else if (cacheSelectedItemIds.value.length < maxCacheAddHere.value) {
    cacheSelectedItemIds.value = [...cacheSelectedItemIds.value, itemId];
  }
}

function handleBuyEstate() {
  emit('buy-estate', estateNameInput.value.trim() || undefined);
  estateNameInput.value = '';
}

function handleSealCache(estateId: string) {
  emit('seal-estate-cache', estateId, [...cacheSelectedItemIds.value], cacheMsgInput.value.trim());
  cacheSelectedItemIds.value = [];
  cacheMsgInput.value = '';
}

const pcTraitCards = computed(() => {
  if (!pc.value) return [];
  const all = props.save.traitCards ?? [];
  return pc.value.traits.map((tName) => {
    const card =
      all.find((c) => c.name === tName && c.characterId === pc.value!.id) ??
      all.find((c) => c.name === tName && !c.characterId);
    return {
      name: tName,
      summary: card?.summary ?? '可在「世界书 / 卡片」补充或修改该特质描述。',
      behaviorGuide: card?.behaviorGuide ?? '',
    };
  });
});

const groupNameMap = computed(() => {
  const m = new Map<string, string>();
  for (const g of props.save.groupCards ?? []) m.set(g.id, g.name);
  return m;
});

const attrKeys: AttributeKey[] = ['physique', 'agility', 'mind', 'charm'];
const skillKeys: SkillKey[] = [
  'combat',
  'stealth',
  'perception',
  'persuasion',
  'medicine',
  'survival',
  'lore',
  'craft',
  'trade',
  'intimidate',
];

const relationRows = computed(() => {
  if (!pc.value) return [];
  return pc.value.relationships
    .map((r) => {
      const target = props.save.characters[r.targetId];
      if (!target) return null;
      return {
        ...r,
        name: target.name,
        occupation: target.occupation,
        status: target.status,
        isKeyNpc: target.isKeyNpc,
        traits: target.traits,
        groupNames: (target.groupIds ?? [])
          .map((gid) => groupNameMap.value.get(gid))
          .filter((x): x is string => Boolean(x)),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
});
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div
      class="modal-card card"
      :class="{ 'wide-graph': tab === 'relations' && relationViewMode === 'graph' }"
    >
      <header class="modal-header">
        <div class="tabs">
          <button :class="{ primary: tab === 'character' }" @click="tab = 'character'">角色与身世</button>
          <button :class="{ primary: tab === 'relations' }" @click="tab = 'relations'">人际关系</button>
          <button :class="{ primary: tab === 'quests' }" @click="tab = 'quests'">委托与遗愿</button>
          <button :class="{ primary: tab === 'career' }" @click="tab = 'career'">营生与家门</button>
        </div>
        <button @click="emit('close')">关闭</button>
      </header>

      <div v-if="pc && tab === 'character'" class="panel-body">
        <h3 class="serif" style="margin-top: 0;">
          {{ pc.name }}（{{ age }} 岁 · {{ SOCIAL_CLASS_LABELS[pc.socialClass] }}{{ pc.occupation }}）
        </h3>
        <p class="muted">{{ pc.appearance }}</p>

        <div class="sub-box">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem;">
            <strong>个人特质卡</strong>
            <button type="button" style="padding: 0.15rem 0.5rem; font-size: 0.78rem;" @click="emit('open-codex')">
              编辑特质 / 群体卡
            </button>
          </div>
          <div v-for="tc in pcTraitCards" :key="tc.name" style="margin-bottom: 0.35rem; font-size: 0.88rem;">
            <span class="badge">【{{ tc.name }}】</span>
            <span style="margin-left: 0.35rem;">{{ tc.summary }}</span>
            <div v-if="tc.behaviorGuide" class="muted" style="font-size: 0.82rem; margin-top: 0.1rem;">
              {{ tc.behaviorGuide }}
            </div>
          </div>
        </div>

        <div v-if="pc.backgroundCard" class="sub-box">
          <strong>身世卡：{{ pc.backgroundCard.title }}</strong>
          <p style="margin: 0.3rem 0;">{{ pc.backgroundCard.originSummary }}</p>
          <p class="muted" style="margin: 0;">{{ pc.backgroundCard.starterNote }}</p>
        </div>

        <div v-if="pc.wish" class="sub-box">
          <strong>此生心愿：{{ pc.wish.title }}</strong>
          <span class="badge" style="margin-left: 0.4rem;">{{ pc.wish.completed ? '已达成' : '未了' }}</span>
          <p class="muted" style="margin: 0.25rem 0 0;">{{ pc.wish.description }}</p>
        </div>

        <div v-if="pc.trouble" class="error-banner" style="margin-top: 0.6rem;">
          <strong>随身隐患：</strong>{{ pc.trouble.summary }}
        </div>

        <div class="grid-2">
          <div>
            <h4 class="serif">四项属性</h4>
            <ul class="kv-list">
              <li v-for="k in attrKeys" :key="k">
                <span>{{ ATTRIBUTE_LABELS[k] }}</span>
                <strong>{{ pc.attributes[k] >= 0 ? `+${pc.attributes[k]}` : pc.attributes[k] }}</strong>
              </li>
            </ul>
            <h4 class="serif">伤病与旧疤</h4>
            <p v-if="pc.conditions.length === 0" class="muted">目前无明显伤病。</p>
            <ul v-else class="kv-list">
              <li v-for="c in pc.conditions" :key="c.id">
                <span>{{ c.name }}</span>
                <span class="muted">上限 -{{ c.maxHpPenalty }}</span>
              </li>
            </ul>
          </div>

          <div>
            <h4 class="serif">十项技能（满 {{ BASELINE.skillExpPerRank }} 历练升 1 级，上限 +{{ BASELINE.skillMax }}）</h4>
            <ul class="kv-list">
              <li v-for="sk in skillKeys" :key="sk">
                <span>{{ SKILL_LABELS[sk] }}</span>
                <span>
                  <strong>+{{ pc.skills[sk] }}</strong>
                  <span v-if="pc.skills[sk] < BASELINE.skillMax" class="muted">
                    （历练 {{ pc.skillProgress[sk] ?? 0 }}/{{ BASELINE.skillExpPerRank }}）
                  </span>
                </span>
              </li>
            </ul>
          </div>
        </div>

        <h4 class="serif">随身物品</h4>
        <p v-if="pc.inventory.length === 0" class="muted">行囊空空如也。</p>
        <ul v-else class="kv-list">
          <li v-for="item in pc.inventory" :key="item.id" class="item-row">
            <div>
              <strong>{{ item.name }}</strong>（{{ item.description }}）
              <span class="muted"> · 估价 {{ item.value }} 钱</span>
            </div>
            <div v-if="canManageItems" class="item-actions">
              <button
                v-if="item.category === 'medicine'"
                type="button"
                class="jade"
                style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                :disabled="pc.hp >= pc.maxHp"
                :title="pc.hp >= pc.maxHp ? '气血已满' : ''"
                @click="emit('use-item', item.id)"
              >
                敷用(+{{ medHealAmount }}HP)
              </button>
              <button
                v-if="item.category !== 'quest' && canFenceHere"
                type="button"
                style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                @click="emit('pawn-item', item.id)"
              >
                {{
                  currentLoc?.kind === 'wilderness'
                    ? `暗市销赃(+${Math.max(5, Math.round(computePawnValue(item.value, pc.skills.trade, currentPawnBonusRatio) * 0.85))}钱)`
                    : `典当(+${computePawnValue(item.value, pc.skills.trade, currentPawnBonusRatio)}钱)`
                }}
              </button>
              <template v-if="item.category !== 'quest' && localAliveNpcs.length > 0">
                <select
                  :value="selectedGiftNpc(item.id)"
                  style="padding: 0.14rem 0.35rem; font-size: 0.78rem; max-width: 110px;"
                  @change="giftTargetByItem[item.id] = ($event.target as HTMLSelectElement).value"
                >
                  <option v-for="npc in localAliveNpcs" :key="npc.id" :value="npc.id">
                    {{ npc.name }}
                  </option>
                </select>
                <button
                  type="button"
                  class="gold"
                  style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                  :disabled="giftedNpcIds.has(selectedGiftNpc(item.id))"
                  title="每人每季可送一次礼，局部地图赠礼也算在内。"
                  @click="handleGiftItem(item.id)"
                >
                  {{ giftedNpcIds.has(selectedGiftNpc(item.id)) ? '本季已送礼' : '赠予' }}
                </button>
              </template>
            </div>
          </li>
        </ul>

        <h4 class="serif">线索与把柄账本（{{ clueEntries.filter((c) => !c.clue.consumed).length }} 条可用）</h4>
        <p v-if="clueEntries.length === 0" class="muted">
          暂无线索把柄。可通过威慑套话、打听坊间隐情或深度劝说获取，既可作对敌优势，也可黑市售密或呈报官府。
        </p>
        <ul v-else class="kv-list">
          <li v-for="entry in clueEntries" :key="entry.clue.id" class="item-row">
            <div>
              <span class="badge" :class="entry.clue.consumed ? '' : 'crit_success'">
                {{ entry.clue.consumed ? '已处置' : '可用把柄' }}
              </span>
              <strong style="margin-left: 0.3rem;">{{ entry.clue.targetNpcName ?? '地方线索' }}</strong>
              <span class="muted">（{{ entry.clue.year }}年 · {{ entry.clue.source }}）</span>
              <div style="font-size: 0.84rem; margin-top: 0.15rem;">{{ entry.clue.summary }}</div>
            </div>
            <div v-if="canManageItems && !entry.clue.consumed" class="item-actions">
              <template v-if="entry.buyers.length > 0">
                <select
                  :value="selectedClueBuyer(entry.clue.id, entry.buyers)"
                  style="padding: 0.14rem 0.35rem; font-size: 0.78rem; max-width: 145px;"
                  @change="buyerTargetByClue[entry.clue.id] = ($event.target as HTMLSelectElement).value"
                >
                  <option v-for="b in entry.buyers" :key="b.npcId" :value="b.npcId">
                    {{ b.name }}（{{ b.reason }}·{{ b.price }}钱）
                  </option>
                </select>
                <button
                  type="button"
                  class="gold"
                  style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                  @click="handleSellClue(entry.clue.id, entry.buyers)"
                >
                  售予买主
                </button>
              </template>
              <button
                v-if="currentLoc?.kind !== 'wilderness'"
                type="button"
                class="primary"
                style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                @click="emit('submit-clue-yamen', entry.clue.id)"
              >
                呈交官府(+8名声 +25钱)
              </button>
            </div>
          </li>
        </ul>

        <h4 class="serif">祖宅据点与传家秘匣（全世 {{ allEstates.length }} 处）</h4>
        <div v-if="canBuyEstateHere" class="sub-box" style="margin-bottom: 0.5rem;">
          <div style="display: flex; gap: 0.4rem; flex-wrap: wrap; align-items: center;">
            <input
              v-model="estateNameInput"
              maxlength="20"
              placeholder="宅院名（留空自动命名，如：清河城·沈氏旧宅）"
              style="flex: 1; min-width: 180px; font-size: 0.82rem; padding: 0.22rem 0.45rem;"
            />
            <button
              type="button"
              class="primary"
              style="padding: 0.2rem 0.6rem; font-size: 0.8rem;"
              :disabled="pc.money < estateBuyCostHere"
              @click="handleBuyEstate"
            >
              在{{ currentLoc?.name }}置办祖宅（{{ estateBuyCostHere }}钱）
            </button>
          </div>
          <div class="muted" style="font-size: 0.78rem; margin-top: 0.2rem;">
            置办后本世与后世回此地可免费休整（多回 1 HP），并可封存 1~2 件传家旧物与 60 字遗言。
          </div>
        </div>
        <p v-if="allEstates.length === 0" class="muted">
          暂未置办祖宅据点。攒足银两可在城镇或村落购置宅院留给后世。
        </p>
        <ul v-else class="kv-list">
          <li v-for="est in allEstates" :key="est.id" class="sub-box" style="display: block;">
            <div style="display: flex; justify-content: space-between; gap: 0.4rem; flex-wrap: wrap; align-items: center;">
              <div>
                <strong>{{ est.name }}</strong>
                <span class="badge" style="margin-left: 0.35rem;">{{ locNameById.get(est.locationId) ?? '外地' }}</span>
                <span
                  class="badge"
                  :class="est.status === 'intact' ? 'crit_success' : 'crit_failure'"
                  style="margin-left: 0.3rem;"
                >
                  {{ est.status === 'intact' ? '完好' : '废墟' }}
                </span>
                <span class="muted" style="margin-left: 0.35rem; font-size: 0.8rem;">
                  {{ est.foundedYear }}年 · {{ est.founderName }}立
                </span>
              </div>
              <button
                v-if="canManageItems && est.locationId === pc.locationId && est.cache"
                type="button"
                class="gold"
                style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
                @click="emit('open-estate-cache', est.id)"
              >
                开启秘匣（{{ est.cache.items.length }}件旧物）
              </button>
            </div>
            <div v-if="est.status === 'ruined' && est.ruinedReason" class="muted" style="font-size: 0.8rem; margin-top: 0.2rem;">
              {{ est.ruinedYear }}年因「{{ est.ruinedReason }}」化为废墟{{ est.cache ? '（传家秘匣仍埋于瓦砾之下）' : '' }}。
            </div>
            <div v-if="est.cache" class="muted" style="font-size: 0.82rem; margin-top: 0.25rem;">
              秘匣封存于 {{ est.cache.sealedYear }}年（{{ est.cache.sealedByName }}）：存物 {{ est.cache.items.map((i) => i.name).join('、') || '无' }} · 留字「{{ est.cache.message }}」
            </div>
            <div
              v-if="canManageItems && est.status === 'intact' && est.locationId === pc.locationId"
              style="margin-top: 0.45rem; padding-top: 0.4rem; border-top: 1px dashed var(--border);"
            >
              <div class="muted" style="font-size: 0.78rem; margin-bottom: 0.25rem;">
                封存传家秘匣（本匣最多 2 件，还可增存 {{ maxCacheAddHere }} 件随身物品 + 留一句遗言给后世，≤60字）：
              </div>
              <div v-if="sealableItems.length > 0" style="display: flex; gap: 0.35rem; flex-wrap: wrap; margin-bottom: 0.35rem;">
                <button
                  v-for="it in sealableItems"
                  :key="it.id"
                  type="button"
                  style="padding: 0.12rem 0.45rem; font-size: 0.76rem;"
                  :class="{ primary: cacheSelectedItemIds.includes(it.id) }"
                  @click="toggleCacheItem(it.id)"
                >
                  {{ cacheSelectedItemIds.includes(it.id) ? '✓ ' : '+ ' }}{{ it.name }}
                </button>
              </div>
              <div style="display: flex; gap: 0.4rem; flex-wrap: wrap;">
                <input
                  v-model="cacheMsgInput"
                  maxlength="60"
                  placeholder="写一句留给后世的遗言（≤60字）…"
                  style="flex: 1; min-width: 180px; font-size: 0.8rem; padding: 0.2rem 0.45rem;"
                />
                <button
                  type="button"
                  class="primary"
                  style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
                  :disabled="cacheSelectedItemIds.length === 0 && !cacheMsgInput.trim()"
                  @click="handleSealCache(est.id)"
                >
                  封存秘匣
                </button>
              </div>
            </div>
          </li>
        </ul>
      </div>

      <div v-else-if="tab === 'career'" class="panel-body">
        <ProfessionPanel :save="save" :disabled="disabled" @command="emit('command', $event)" />
        <FamilyTeaching :save="save" :disabled="disabled || !!save.activeTroubleCrisis" @command="emit('command', $event)" />
      </div>

      <div v-else-if="tab === 'relations'" class="panel-body">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; margin-bottom: 0.65rem; flex-wrap: wrap;">
          <div style="display: flex; gap: 0.4rem;">
            <button
              type="button"
              style="padding: 0.22rem 0.6rem; font-size: 0.82rem;"
              :class="{ primary: relationViewMode === 'graph' }"
              @click="relationViewMode = 'graph'"
            >
              关系图谱与谱系
            </button>
            <button
              type="button"
              style="padding: 0.22rem 0.6rem; font-size: 0.82rem;"
              :class="{ primary: relationViewMode === 'list' }"
              @click="relationViewMode = 'list'"
            >
              列表视图（{{ relationRows.length }}）
            </button>
          </div>
          <span class="muted" style="font-size: 0.8rem;">
            支持 1~2 跳星环、历代谱系与同地群体脉络，可点任意人物居中查看
          </span>
        </div>

        <RelationGraphView
          v-if="relationViewMode === 'graph'"
          :save="props.save"
          :ai-ready="props.aiReady"
          :disabled="props.disabled"
          @locate-local="emit('locate-local')"
          @talk-npc-direct="(id) => emit('talk-npc-direct', id)"
          @free-chat-direct="(id) => emit('free-chat-direct', id)"
          @visit-retired-direct="(id) => emit('visit-retired-direct', id)"
        />

        <template v-else>
          <p v-if="relationRows.length === 0" class="muted">尚未结交相熟之人。</p>
          <ul v-else class="kv-list">
            <li v-for="r in relationRows" :key="r.targetId">
              <span>
                <strong>{{ r.name }}</strong>（{{ r.occupation }}）
                <span class="badge">{{ RELATIONSHIP_TYPE_LABELS[r.type] ?? r.type }}</span>
                <span v-if="r.isKeyNpc" class="badge crit_success">关键人物</span>
                <span v-for="gn in r.groupNames" :key="gn" class="badge">{{ gn }}</span>
                <span v-if="r.status === 'dead'" class="badge crit_failure">已故</span>
                <div v-if="r.traits.length > 0" class="muted" style="font-size: 0.8rem;">
                  特质：{{ r.traits.join('、') }}
                </div>
              </span>
              <span>好感 {{ r.affinity }}</span>
            </li>
          </ul>
        </template>
      </div>

      <div v-else-if="tab === 'quests'" class="panel-body">
        <h4 class="serif" style="margin-top: 0;">进行中与过往委托</h4>
        <p v-if="props.save.activeQuests.length === 0" class="muted">尚无委托记录。</p>
        <ul v-else class="quest-list">
          <li v-for="q in props.save.activeQuests" :key="q.id" class="sub-box">
            <div style="display: flex; justify-content: space-between;">
              <strong>{{ q.title }}</strong>
              <span class="badge">{{ QUEST_STATUS_LABELS[q.status] ?? q.status }}</span>
            </div>
            <p class="muted" style="margin: 0.25rem 0;">{{ q.summary }}</p>
            <div class="muted">委托人：{{ q.giverName }} · 酬银 {{ q.rewardMoney }} 钱</div>
            <div v-if="q.status === 'active'">当前目标地 · {{ props.quests?.find(item => item.id === q.id)?.targetLocationName }}</div>
          </li>
        </ul>

        <h4 class="serif">线索与把柄账本（{{ clueEntries.filter((c) => !c.clue.consumed).length }} 条可用）</h4>
        <p v-if="clueEntries.length === 0" class="muted">
          暂无线索把柄。可通过威慑套话、打听坊间隐情或深度劝说获取，既可作对敌优势，也可黑市售密或呈报官府。
        </p>
        <ul v-else class="kv-list">
          <li v-for="entry in clueEntries" :key="entry.clue.id" class="item-row">
            <div>
              <span class="badge" :class="entry.clue.consumed ? '' : 'crit_success'">
                {{ entry.clue.consumed ? '已处置' : '可用把柄' }}
              </span>
              <strong style="margin-left: 0.3rem;">{{ entry.clue.targetNpcName ?? '地方线索' }}</strong>
              <span class="muted">（{{ entry.clue.year }}年 · {{ entry.clue.source }}）</span>
              <div style="font-size: 0.84rem; margin-top: 0.15rem;">{{ entry.clue.summary }}</div>
            </div>
            <div v-if="canManageItems && !entry.clue.consumed" class="item-actions">
              <template v-if="entry.buyers.length > 0">
                <select
                  :value="selectedClueBuyer(entry.clue.id, entry.buyers)"
                  style="padding: 0.14rem 0.35rem; font-size: 0.78rem; max-width: 145px;"
                  @change="buyerTargetByClue[entry.clue.id] = ($event.target as HTMLSelectElement).value"
                >
                  <option v-for="b in entry.buyers" :key="b.npcId" :value="b.npcId">
                    {{ b.name }}（{{ b.reason }}·{{ b.price }}钱）
                  </option>
                </select>
                <button
                  type="button"
                  class="gold"
                  style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                  @click="handleSellClue(entry.clue.id, entry.buyers)"
                >
                  售予买主
                </button>
              </template>
              <button
                v-if="currentLoc?.kind !== 'wilderness'"
                type="button"
                class="primary"
                style="padding: 0.16rem 0.5rem; font-size: 0.78rem;"
                @click="emit('submit-clue-yamen', entry.clue.id)"
              >
                呈交官府(+8名声 +25钱)
              </button>
            </div>
          </li>
        </ul>

        <h4 class="serif">祖宅据点与传家秘匣（全世 {{ allEstates.length }} 处）</h4>
        <div v-if="canBuyEstateHere" class="sub-box" style="margin-bottom: 0.5rem;">
          <div style="display: flex; gap: 0.4rem; flex-wrap: wrap; align-items: center;">
            <input
              v-model="estateNameInput"
              maxlength="20"
              placeholder="宅院名（留空自动命名，如：清河城·沈氏旧宅）"
              style="flex: 1; min-width: 180px; font-size: 0.82rem; padding: 0.22rem 0.45rem;"
            />
            <button
              type="button"
              class="primary"
              style="padding: 0.2rem 0.6rem; font-size: 0.8rem;"
              :disabled="pc.money < estateBuyCostHere"
              @click="handleBuyEstate"
            >
              在{{ currentLoc?.name }}置办祖宅（{{ estateBuyCostHere }}钱）
            </button>
          </div>
          <div class="muted" style="font-size: 0.78rem; margin-top: 0.2rem;">
            置办后本世与后世回此地可免费休整（多回 1 HP），并可封存 1~2 件传家旧物与 60 字遗言。
          </div>
        </div>
        <p v-if="allEstates.length === 0" class="muted">
          暂未置办祖宅据点。攒足银两可在城镇或村落购置宅院留给后世。
        </p>
        <ul v-else class="kv-list">
          <li v-for="est in allEstates" :key="est.id" class="sub-box" style="display: block;">
            <div style="display: flex; justify-content: space-between; gap: 0.4rem; flex-wrap: wrap; align-items: center;">
              <div>
                <strong>{{ est.name }}</strong>
                <span class="badge" style="margin-left: 0.35rem;">{{ locNameById.get(est.locationId) ?? '外地' }}</span>
                <span
                  class="badge"
                  :class="est.status === 'intact' ? 'crit_success' : 'crit_failure'"
                  style="margin-left: 0.3rem;"
                >
                  {{ est.status === 'intact' ? '完好' : '废墟' }}
                </span>
                <span class="muted" style="margin-left: 0.35rem; font-size: 0.8rem;">
                  {{ est.foundedYear }}年 · {{ est.founderName }}立
                </span>
              </div>
              <button
                v-if="canManageItems && est.locationId === pc.locationId && est.cache"
                type="button"
                class="gold"
                style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
                @click="emit('open-estate-cache', est.id)"
              >
                开启秘匣（{{ est.cache.items.length }}件旧物）
              </button>
            </div>
            <div v-if="est.status === 'ruined' && est.ruinedReason" class="muted" style="font-size: 0.8rem; margin-top: 0.2rem;">
              {{ est.ruinedYear }}年因「{{ est.ruinedReason }}」化为废墟{{ est.cache ? '（传家秘匣仍埋于瓦砾之下）' : '' }}。
            </div>
            <div v-if="est.cache" class="muted" style="font-size: 0.82rem; margin-top: 0.25rem;">
              秘匣封存于 {{ est.cache.sealedYear }}年（{{ est.cache.sealedByName }}）：存物 {{ est.cache.items.map((i) => i.name).join('、') || '无' }} · 留字「{{ est.cache.message }}」
            </div>
            <div
              v-if="canManageItems && est.status === 'intact' && est.locationId === pc.locationId"
              style="margin-top: 0.45rem; padding-top: 0.4rem; border-top: 1px dashed var(--border);"
            >
              <div class="muted" style="font-size: 0.78rem; margin-bottom: 0.25rem;">
                封存传家秘匣（本匣最多 2 件，还可增存 {{ maxCacheAddHere }} 件随身物品 + 留一句遗言给后世，≤60字）：
              </div>
              <div v-if="sealableItems.length > 0" style="display: flex; gap: 0.35rem; flex-wrap: wrap; margin-bottom: 0.35rem;">
                <button
                  v-for="it in sealableItems"
                  :key="it.id"
                  type="button"
                  style="padding: 0.12rem 0.45rem; font-size: 0.76rem;"
                  :class="{ primary: cacheSelectedItemIds.includes(it.id) }"
                  @click="toggleCacheItem(it.id)"
                >
                  {{ cacheSelectedItemIds.includes(it.id) ? '✓ ' : '+ ' }}{{ it.name }}
                </button>
              </div>
              <div style="display: flex; gap: 0.4rem; flex-wrap: wrap;">
                <input
                  v-model="cacheMsgInput"
                  maxlength="60"
                  placeholder="写一句留给后世的遗言（≤60字）…"
                  style="flex: 1; min-width: 180px; font-size: 0.8rem; padding: 0.2rem 0.45rem;"
                />
                <button
                  type="button"
                  class="primary"
                  style="padding: 0.18rem 0.55rem; font-size: 0.8rem;"
                  :disabled="cacheSelectedItemIds.length === 0 && !cacheMsgInput.trim()"
                  @click="handleSealCache(est.id)"
                >
                  封存秘匣
                </button>
              </div>
            </div>
          </li>
        </ul>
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
  max-height: 88vh;
  overflow-y: auto;
  transition: width 0.18s ease;
}
.modal-card.wide-graph {
  width: min(1040px, 96vw);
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
  flex-wrap: wrap;
  gap: 0.45rem;
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
}
@media (max-width: 680px) {
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
.sub-box {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.6rem 0.8rem;
  margin-bottom: 0.65rem;
}
.kv-list,
.quest-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.kv-list li {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.3rem 0;
  border-bottom: 1px dashed var(--border);
  font-size: 0.9rem;
}
.kv-list li.item-row {
  flex-direction: column;
  gap: 0.35rem;
}
.item-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
</style>
