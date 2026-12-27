<script setup lang="ts">
import { computed } from 'vue';
import { searchExpired } from '@/engine/kinSearch';
import { wishProgress } from '@/engine/questEngine';
import { planMultiHopTravel } from '@/engine/sceneEngine';
import type { WorldSave } from '@/types/world';
import type { GameCommand } from '@/types/scene';
import type { SearchAction } from '@/types/character';
import type { EraPack } from '@/types/era';

const props = defineProps<{ save: WorldSave; pack: EraPack; disabled?: boolean }>();
const emit = defineEmits<{ (e: 'command', cmd: GameCommand): void }>();
const pc = computed(() => props.save.characters[props.save.activeCharacterId]);
const wish = computed(() => pc.value.wish!);
const search = computed(() => wish.value.search);
const progress = computed(() => wishProgress(props.save, pc.value, props.pack));
const overdue = computed(() => search.value && searchExpired(props.save, search.value));
const destId = computed(() => search.value?.stage === 'archive' ? search.value.archiveId : search.value?.refugeId);
const plan = computed(() => destId.value && !wish.value.completed ? planMultiHopTravel(props.save, destId.value) : null);
const home = computed(() => props.save.map.locations.find(l => l.id === search.value?.homeId)?.name);
const evidence = computed(() => {
  if (search.value?.evidence === 'roster') return '军籍可证清白';
  if (search.value?.evidence === 'witness') return '旧部愿意作保';
  return '无凭据，须亲自担保';
});
function act(action: SearchAction) {
  emit('command', { type: 'KIN_SEARCH', action });
}
function travel() {
  if (!plan.value) return;
  emit('command', { type: 'TRAVEL', destLocationId: plan.value.destLoc.id, multiHop: !plan.value.isDirect });
}
</script>

<template>
  <section class="life-thread" aria-label="此生心愿" aria-live="polite">
    <span class="thread-label">{{ wish.completed ? '夙愿已成' : '此生心愿' }}</span>
    <strong class="serif">{{ wish.title }}</strong>
    <template v-if="wish.completed">
      <span v-if="search?.ending">{{ search.name }} · {{ { home: '重归故里', hide: '隐姓安居', report: '被押还营', memorial: '遗书归家' }[search.ending] }}</span>
    </template>
    <template v-else-if="wish.kind === 'find_kin'">
      <template v-if="!search">
        <span>一封旧信里，夹着半张征调凭据。</span>
        <button class="gold" :disabled="disabled" @click="act('letter')">拆开旧家书</button>
      </template>
      <template v-else-if="plan">
        <span>{{ search.name }} · {{ search.stage === 'archive' ? '查访军籍与旧部' : '寻访最后落脚处' }}</span>
        <button class="gold" :disabled="disabled" @click="travel">
          循线前往{{ plan.destLoc.name }} · {{ plan.totalDays }}日 · {{ plan.totalCost }}钱
        </button>
        <small v-if="pc.money < plan.totalCost">盘缠不足，露宿会消耗健康</small>
      </template>
      <template v-else-if="search.stage === 'archive'">
        <span>查访{{ search.name }}，失手仍可问得去向。</span>
        <button class="gold" :disabled="disabled" @click="act('records')">查阅旧军籍 · 学识 DC13</button>
        <button :disabled="disabled" @click="act('contacts')">请旧部作保 · 交涉 DC10</button>
      </template>
      <template v-else-if="overdue">
        <span>四十五载已过，{{ search.name }}只留下一封未寄出的家书。</span>
        <button class="gold" :disabled="disabled" @click="act('memorial')">带回遗书</button>
      </template>
      <template v-else>
        <span>{{ search.name }}为救伤兵离队，被记作逃兵。{{ evidence }}。</span>
        <div class="endings">
          <button class="gold" :disabled="disabled" @click="act('home')">送回故里 · {{ home }} · 名声 {{ search.evidence === 'roster' ? '+12' : search.evidence === 'witness' ? '+6' : '-5' }}</button>
          <button :disabled="disabled" @click="act('hide')">隐姓留居 · 乡人感念</button>
          <button :disabled="disabled" @click="act('report')">告知巡队 · 得90钱，结怨</button>
        </div>
      </template>
    </template>
    <template v-else-if="progress">
      <span class="count">{{ progress.label }} {{ progress.value }} / {{ progress.target }}</span>
      <span>{{ wish.description }}</span>
    </template>
  </section>
</template>

<style scoped>
.life-thread, .endings {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: .28rem .55rem;
}
.life-thread {
  border-left: 3px solid var(--jade);
  background: var(--bg-warm-banner);
  padding: .32rem .6rem;
  color: var(--ink-secondary);
  font-size: .82rem;
}
.thread-label, .count { color: var(--jade); font-weight: 650; }
strong { color: var(--ink-primary); font-size: .94rem; }
button { font-size: .82rem; padding: .23rem .62rem; }
.endings { flex-basis: 100%; }
</style>
