<script setup lang="ts">
import { computed, ref } from 'vue';
import { GROUP_CLOUT_META, LOCATION_STATUS_TAG_META, SKILL_LABELS, annualTradeIncome } from '@/engine/constants';
import { OPEN_DAYS, TRAINING_JOBS, TRADES, WORK_DAYS, tradeCost, tradePay } from '@/engine/profession';
import type { Trade } from '@/types/character';
import type { GameCommand } from '@/types/scene';
import type { WorldSave } from '@/types/world';

const props = defineProps<{ save: WorldSave; disabled?: boolean }>();
const emit = defineEmits<{ (e: 'command', cmd: GameCommand): void }>();
const pc = computed(() => props.save.characters[props.save.activeCharacterId]);
const location = computed(() => props.save.map.locations.find(l => l.id === pc.value.locationId));
const trades = Object.keys(TRADES) as Trade[];
const chosen = ref<Trade>(pc.value.career?.trade ??
  trades.reduce((a,b) => pc.value.skills[a] >= pc.value.skills[b] ? a : b));
const current = computed(() => pc.value.career?.trade === chosen.value ? pc.value.career : undefined);
const base = computed(() => props.save.map.locations.find(l => l.id === current.value?.baseId));
const field = computed(() => TRADES[chosen.value]);
const sponsorId = ref(props.save.groupCards[0]?.id);
const jobs = computed(() => Math.min(current.value?.jobs ?? 0, TRAINING_JOBS));
const blocked = computed(() => props.disabled || props.save.phase !== 'adult' || !!props.save.pendingRoll ||
  !!props.save.activeTroubleCrisis || location.value?.kind === 'wilderness');
const last = computed(() => [...props.save.eventLog].reverse().find(e =>
  e.actorId === pc.value.id && ['trade_practiced', 'trade_established', 'family_lesson'].includes(e.type)));
</script>

<template>
  <section aria-label="百业立身">
    <div class="identity">
      <h3 class="serif">{{ pc.name }} · {{ pc.occupation }}</h3>
      <span>{{ location?.name }} · {{ save.year }} 年 · 第 {{ save.dayOfYear }} 日 · {{ pc.money }} 钱</span>
    </div>
    <p v-if="last" class="outcome" role="status">{{ last.summary }}</p>
    <div v-if="!base" class="trade-options">
      <button
        v-for="key in trades" :key="key" :aria-pressed="chosen === key"
        :class="{ primary: chosen === key }" @click="chosen = key"
      >{{ TRADES[key].title }}<small>{{ SKILL_LABELS[key] }} +{{ pc.skills[key] }}</small></button>
    </div>
    <div class="occupation">
      <div class="identity">
        <strong>{{ field.title }} · {{ base ? '已立业' : jobs >= TRAINING_JOBS ? '已出师' : '习业中' }}</strong>
        <span>历练 {{ jobs }} / {{ TRAINING_JOBS }}</span>
      </div>
      <p v-if="base">
        在{{ base.name }}开设{{ field.business }}，当地{{ SKILL_LABELS[chosen] }}检定获得优势。
        流年每年额外进账 {{ annualTradeIncome(!!current?.sponsorId) }} 钱。
      </p>
      <p v-else>每次习业获得本行历练。出师后可在聚落开设{{ field.business }}，使当地出现「{{ LOCATION_STATUS_TAG_META[field.benefit].label }}」。立业后本世不再改行。</p>
      <p v-if="pc.career && !current" class="warning">改行会重置原行当的出师进度，已学技能保留。</p>
      <button class="gold" :disabled="blocked" @click="emit('command', { type: 'PRACTICE_TRADE', trade: chosen })">
        {{ pc.career && !current ? '改行 · ' : '' }}{{ field.work }} · {{ WORK_DAYS }} 日 · 得 {{ tradePay(save, chosen) }} 钱
      </button>
    </div>
    <p v-if="location?.kind === 'wilderness'" class="warning">请到城镇或村落办事。</p>
    <p v-else-if="save.activeTroubleCrisis" class="warning">须先解决随身隐患。</p>
    <div v-if="jobs >= TRAINING_JOBS && !base" class="decisions">
      <div>
        <strong>自立门户</strong>
        <p>名声 +10，流年每年多得 {{ annualTradeIncome(false) }} 钱。</p>
        <button :disabled="blocked || pc.money < tradeCost(false)" @click="emit('command', { type: 'ESTABLISH_TRADE' })">
          独立开设{{ field.business }} · {{ tradeCost(false) }} 钱 · {{ OPEN_DAYS }} 日
        </button>
      </div>
      <div v-if="save.groupCards.length">
        <strong>寻求资助</strong>
        <p>加入所选势力，助其壮大。名声 +3，流年每年多得 {{ annualTradeIncome(true) }} 钱。</p>
        <select v-model="sponsorId" aria-label="选择资助势力">
          <option v-for="g in save.groupCards" :key="g.id" :value="g.id">{{ g.name }} · {{ GROUP_CLOUT_META[g.clout || 'steady'].label }}</option>
        </select>
        <button :disabled="blocked || !sponsorId || pc.money < tradeCost(true)" @click="emit('command', { type: 'ESTABLISH_TRADE', groupId: sponsorId })">
          合办{{ field.business }} · {{ tradeCost(true) }} 钱 · {{ OPEN_DAYS }} 日
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
section { font-size: .9rem; }
.identity, .trade-options { display: flex; align-items: center; gap: .38rem; flex-wrap: wrap; }
.identity { justify-content: space-between; }
.identity h3 { margin: 0; }
.identity span, p { color: var(--ink-secondary); }
.trade-options { margin: .8rem 0; }
.trade-options button { flex: 1; padding: .44rem; min-width: 4.5rem; }
small { display: block; opacity: .82; margin-top: .12rem; }
p { margin: .42rem 0; }
.occupation, .decisions > div { padding: .74rem; background: var(--bg-warm-banner); border: 1px solid var(--border); border-radius: .45rem; }
.outcome { border-left: 3px solid var(--jade); padding: .38rem .6rem; background: var(--bg-dialogue); }
.warning { color: var(--crimson); }
.decisions { display: grid; grid-template-columns: repeat(auto-fit,minmax(230px,1fr)); gap: .55rem; margin-top: .55rem; }
.decisions > div { display: flex; flex-direction: column; }
.decisions select { margin-bottom: .45rem; }
.decisions button { margin-top: auto; }
</style>
