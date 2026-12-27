<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { current, cycleAt, month, period, year, type World } from '@/sim/model';
import { searchHistory, type Step } from '@/sim/memory';
import { pledge, respondToPledge } from '@/sim/pledges';
import { advance } from '@/sim/play';

const props = defineProps<{ world: World }>();
const emit = defineEmits<{ update: [fn: (w: World) => World] }>();
const pc = computed(() => current(props.world));
const nearby = computed(() => Object.values(props.world.agents).filter(a => a.id !== pc.value.id
  && a.site === pc.value.site && a.alive && !a.retired));
const goods = computed(() => [...props.world.rules.resources, ...props.world.rules.items]);
const person = ref(''), item = ref(''), quantity = ref(1), days = ref(1);
const region = ref(''), from = ref(''), to = ref(''), term = ref(''), subject = ref('');
const limit = ref(8);
const open = ref(false);
const selected = computed(() => nearby.value.find(a => a.id === person.value));
const plan = computed(() => {
  const other = selected.value;
  return other && (other.bonds[pc.value.id] ?? 0) >= 20 ? other.strategy : undefined;
});
const labels: Record<Step, string> = { study: '学习', work: '生产', trade: '采购', cooperate: '协作',
  compete: '竞争', move: '迁徙', listen: '查访', deliver: '履约' };
const actionable = computed(() => pc.value.alive && !props.world.journey && !props.world.queue && !props.world.paused);
const pending = computed(() => {
  const w = props.world;
  const known = new Set(w.reports.filter(r => r.confirmed).map(r => r.fact));
  return (w.promises ?? []).filter(p => p.state === 'open' && (p.from === w.player || p.to === w.player
    || (known.has(p.source) && w.agents[p.from]?.site === pc.value.site && w.agents[p.to]?.site === pc.value.site)));
});
const knownPeople = computed(() => {
  const names = new Set([...pc.value.family, ...Object.keys(pc.value.bonds), ...props.world.contacts, ...nearby.value.map(a => a.id)]);
  for (const m of pc.value.recollections ?? []) if (m.other) names.add(m.other);
  for (const r of props.world.archive ?? []) for (const id of r.people) names.add(id);
  const confirmed = new Set(props.world.reports.filter(r => r.confirmed).map(r => r.fact));
  for (const f of props.world.facts) if (confirmed.has(f.id)) {
    if (f.actor) names.add(f.actor);
    for (const id of f.subjects) names.add(id);
  }
  return [...names].filter(id => props.world.agents[id] && id !== pc.value.id);
});
const entries = computed(() => {
  if (!open.value) return [];
  const w = props.world, first = cycleAt(w, 0);
  return searchHistory(w, { person: subject.value, site: region.value, query: term.value,
    from: from.value === '' ? undefined : (Number(from.value) - first) * year(w),
    to: to.value === '' ? undefined : (Number(to.value) + 1 - first) * year(w) - 1 });
});
const when = (hour: number) => {
  const w = props.world;
  return cycleAt(w, hour) + w.rules.terms.cycle + ' ' + (Math.floor(hour % year(w) / month(w)) + 1) + '月'
    + (Math.floor(hour % month(w) / period(w)) + 1) + '日 ' + hour % period(w) + '时';
};
function update(fn: (w: World) => void) {
  if (!actionable.value) return;
  emit('update', world => {
    const w = structuredClone(world);
    fn(w);
    advance(w, 1);
    return w;
  });
}
function promise() {
  const id = person.value, key = item.value, amount = Number(quantity.value), termDays = Number(days.value);
  update(w => pledge(w, current(w), w.agents[id], key, amount, termDays));
}
function respond(id: string, how: 'keep' | 'break' | 'assist') {
  update(w => respondToPledge(w, id, how));
}
watch([from, to, term, subject, region], () => { limit.value = 8; });
watch(() => [props.world.player, props.world.rules.title], () => {
  if (!selected.value) person.value = nearby.value[0]?.id ?? '';
  if (!goods.value.includes(item.value)) item.value = goods.value[0] ?? '';
}, { immediate: true });
watch(() => props.world.player, () => {
  subject.value = region.value = term.value = from.value = to.value = '';
  days.value = props.world.rules.calendar.daysPerMonth;
}, { immediate: true });
</script>

<template>
  <details class="card personal" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>往来与约定 <span>{{ pending.length }} 份未结 · {{ pc.family.length }} 位亲友</span></summary>
    <article v-for="p in pending" :key="p.id" class="pending">
      <strong>{{ p.from }} 向 {{ p.to }} 交付 {{ p.item }} × {{ p.amount }}</strong>
      <small>{{ p.inheritedFrom ? '接续自' + p.inheritedFrom + ' · ' : '' }}期限至 {{ when(p.due) }}</small>
      <div v-if="actionable && p.from === pc.id" class="row">
        <button :disabled="(pc.assets[p.item] ?? 0) < p.amount || world.agents[p.to].site !== pc.site"
          @click="respond(p.id, 'keep')">当面履约 · 1 时</button>
        <button @click="respond(p.id, 'break')">主动背约 · 1 时</button>
      </div>
      <button v-else-if="actionable && p.to !== pc.id" :disabled="(pc.assets[p.item] ?? 0) < p.amount"
        @click="respond(p.id, 'assist')">代为交付 · 1 时</button>
    </article>
    <form v-if="nearby.length && goods.length && actionable" @submit.prevent="promise">
      <div class="row">
        <label>向谁承诺<select v-model="person"><option v-for="a in nearby" :key="a.id" :value="a.id">{{ a.name }}</option></select></label>
        <label>物品<select v-model="item"><option v-for="k in goods" :key="k" :value="k">{{ k }} · 持有 {{ pc.assets[k] ?? 0 }}</option></select></label>
        <label>数量<input v-model.number="quantity" type="number" min="1" step="1" required /></label>
        <label>期限（日）<input v-model.number="days" type="number" min="1" step="1" required /></label>
        <button :disabled="!selected || !item" type="submit">立约 · 1 时</button>
      </div>
      <p v-if="plan">{{ person }}透露的打算 · {{ plan.steps.slice(plan.index).map(s => labels[s]).join(' → ') || '重新安排中' }}</p>
      <small>到期前当面交付。背约会损害声望和关系，对方也可能追究。</small>
    </form>
    <h3>追溯往事</h3>
    <div class="row">
      <select v-model="subject" aria-label="按人物查往事"><option value="">所有人物</option>
        <option v-for="id in knownPeople" :key="id" :value="id">{{ id }}</option></select>
      <select v-model="region" aria-label="按地区查往事"><option value="">所有地区</option>
        <option v-for="site in world.rules.sites" :key="site.name" :value="site.name">{{ site.name }}</option></select>
      <input v-model="from" type="number" :placeholder="'起始' + world.rules.terms.cycle" aria-label="起始时期" />
      <input v-model="to" type="number" :placeholder="'截至' + world.rules.terms.cycle" aria-label="结束时期" />
      <input v-model="term" type="search" placeholder="关键词或消息来源" aria-label="往事关键词" />
    </div>
    <p v-if="!entries.length">没有符合条件的已知往事。</p>
    <article v-for="(r, i) in entries.slice(0, limit)" :key="r.fact ?? i">
      <small>{{ when(r.at) }} · {{ r.site ? r.site + ' · ' : '' }}{{ r.via }}{{ r.confirmed ? '' : ' · 待核实' }}{{ r.count > 1 ? ' · 同类 ' + r.count + ' 次' : '' }}</small>
      <p>{{ r.text }}</p>
    </article>
    <button v-if="entries.length > limit" @click="limit += 16">更早的记录</button>
  </details>
</template>

<style scoped>
.personal { text-align: left; overflow-wrap: anywhere; }
summary { cursor: pointer; font-weight: 600; }
summary span, small { opacity: .76; font-size: .85em; font-weight: 400; }
summary span { margin-left: .6rem; }
.row { display: flex; align-items: flex-end; flex-wrap: wrap; gap: .5rem; }
label { display: grid; gap: .35rem; font-size: .9rem; }
form, article { padding: .8rem 0; border-top: 1px solid color-mix(in srgb, currentColor 13%, transparent); }
.pending { display: grid; gap: .45rem; }
p, h3 { margin: .55rem 0; }
input, select { max-width: 13rem; }
input[type=number] { width: 6rem; }
</style>
