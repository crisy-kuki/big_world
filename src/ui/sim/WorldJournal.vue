<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { current, cycleAt, enabled, lawApplies, month, period, year, type Fact, type Report, type Verb, type World } from '@/sim/model';

const props = defineProps<{ world: World }>();
const emit = defineEmits<{ track: [id: string]; command: [line: string]; contact: [id: string] }>();
const pc = computed(() => current(props.world));
const filters = ['全部', '此地', '亲历', '故人', '待核实'] as const;
const filter = ref<typeof filters[number]>('全部');
const person = ref('');
const query = ref('');
const limit = ref(8);
const proposal = ref('');
const opened = ref('');

// Remote simulation state is private. Only a received, confirmed report can expose
// a fact's participants, links or location. Rumors retain their actual wording.
type Entry = { report: Report; fact?: Fact };
const entries = computed(() => {
  const facts = new Map(props.world.facts.map(f => [f.id, f]));
  return props.world.reports.slice().reverse().sort((a, b) => b.at - a.at)
    .map(report => ({ report, fact: report.confirmed ? facts.get(report.fact) : undefined }));
});
const byId = computed(() => new Map(entries.value.map(e => [e.report.fact, e])));
const rumors = computed(() => entries.value.filter(e => !e.report.confirmed).length);
const contacts = computed(() => {
  const ids = new Set([...props.world.contacts, ...pc.value.family, ...Object.keys(pc.value.bonds)]);
  for (const a of Object.values(props.world.agents)) {
    if (a.alive && a.site === pc.value.site) ids.add(a.id);
  }
  for (const { fact } of entries.value) {
    if (fact?.actor) ids.add(fact.actor);
    for (const id of fact?.subjects ?? []) ids.add(id);
  }
  return [...ids].filter(id => id !== pc.value.id && Object.hasOwn(props.world.agents, id));
});
const close = computed(() => new Set([...props.world.contacts, ...pc.value.family]));
function mentions(fact: Fact | undefined, id: string) {
  return fact?.actor === id || fact?.subjects.includes(id);
}
const filtered = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return entries.value.filter(({ report, fact }) => {
    if (filter.value === '此地' && fact?.site !== pc.value.site) return false;
    if (filter.value === '亲历' && !fact?.personal) return false;
    if (filter.value === '待核实' && report.confirmed) return false;
    if (filter.value === '故人' && !(person.value ? mentions(fact, person.value)
      : fact && (close.value.has(fact.actor ?? '') || fact.subjects.some(id => close.value.has(id))))) return false;
    return !term || [report.text, report.via, fact?.site].some(s => s?.toLocaleLowerCase().includes(term));
  });
});
function sources(entry: Entry) {
  const seen = new Set([entry.report.fact]);
  const earlier: Entry[] = [];
  let source = entry.fact?.source;
  while (source && !seen.has(source)) {
    const previous = byId.value.get(source);
    if (!previous) break;
    earlier.push(previous);
    seen.add(source);
    source = previous.fact?.source;
  }
  return earlier;
}
function when(hour: number) {
  const w = props.world;
  return '第' + cycleAt(w,hour) + w.rules.terms.cycle + ' ' +
    (1 + Math.floor(hour % year(w) / month(w))) + '月' + (1 + Math.floor(hour % month(w) / period(w))) + '日';
}
function remaining(hours: number) {
  const d = period(props.world);
  const days = Math.floor(hours / d);
  return (days ? days + '日' : '') + (hours % d ? hours % d + '小时' : '');
}
function allowed(verb: Verb) {
  return pc.value.alive && !props.world.journey && !props.world.rules.laws.some(l =>
    l.verb === verb && lawApplies(props.world,l,pc.value.site) && !(l.exceptRole && pc.value.roles.includes(l.exceptRole)));
}

// Only show up-to-date deadlines, sides and outcomes for incidents at the player's location.
const local = computed(() => {
  const heard = new Set(entries.value.map(e => e.fact?.incident).filter(Boolean));
  return props.world.events.filter(e => heard.has(e.id) && e.site === pc.value.site
    && !e.outcome && e.deadline > props.world.hour).sort((a, b) => a.deadline - b.deadline);
});
const active = computed(() => local.value.find(e => e.id === props.world.tracked) ?? local.value[0]);
const latestRemote = computed(() => entries.value.find(e => e.fact?.incident
  && e.fact.incident === props.world.tracked && e.fact.site !== pc.value.site));
const actions = [
  ['inspect', '调查'], ['mediate', '调停'], ['help', '帮助'], ['oppose', '反对'], ['profit', '获利'],
] as const;
function ask(label: string) {
  if (active.value) emit('command', label + ' ' + active.value.id);
}
function submit() {
  const body = proposal.value.trim();
  if (!body || !active.value || active.value.id !== props.world.tracked || body.includes('」')) return;
  emit('command', '提议「' + body + '」');
  proposal.value = '';
}
watch([filter, person, query], () => { limit.value = 8; opened.value = ''; });
watch(() => active.value?.id, () => { proposal.value = ''; });
watch(() => [props.world.player, props.world.rules.title].join('\n'), () => {
  filter.value = '全部';
  person.value = query.value = proposal.value = opened.value = '';
});
</script>

<template>
  <section class="journal card" aria-label="世界见闻">
    <header class="bar">
      <div class="title">
        <h2>世界见闻</h2>
        <span>{{ entries.length }} 条记录<span v-if="rumors"> · {{ rumors }} 条待核实</span></span>
      </div>
      <button v-if="allowed('inspect')" class="verify" @click="emit('command', '调查 当地')">核实此地消息 · 2 小时</button>
    </header>
    <div class="columns">
      <div class="reports">
        <div class="tools">
          <nav aria-label="筛选见闻">
            <button v-for="f in filters" :key="f" :aria-pressed="filter === f" @click="filter = f">{{ f }}</button>
          </nav>
          <input v-model="query" type="search" placeholder="搜索见闻或地点" aria-label="搜索世界见闻" />
        </div>
        <div v-if="filter === '故人'" class="people">
          <select v-model="person" aria-label="查看故人近况">
            <option value="">亲友与已关注的人</option>
            <option v-for="id in contacts" :key="id" :value="id">
              {{ id }}{{ world.contacts.includes(id) ? ' · 已关注' : pc.family.includes(id) ? ' · 亲友' : '' }}
            </option>
          </select>
          <button v-if="person" @click="emit('contact', person)">{{ world.contacts.includes(person) ? '取消关注' : '关注近况' }}</button>
          <small v-else>选择一人，可查看与对方有关的已核实消息。</small>
        </div>
        <ol v-if="filtered.length" class="entries">
          <li v-for="entry in filtered.slice(0, limit)" :key="entry.report.fact">
            <div class="meta">
              <time>{{ when(entry.report.at) }}</time>
              <span v-if="entry.fact">{{ entry.fact.site }}</span>
              <span :class="entry.report.confirmed ? 'confirmed' : 'uncertain'">
                {{ entry.report.via }}{{ entry.report.confirmed ? '' : ' · 待核实' }}
              </span>
            </div>
            <p>{{ entry.report.text }}</p>
            <div class="links">
              <button v-if="entry.fact?.source && byId.has(entry.fact.source)" class="link"
                :aria-expanded="opened === entry.report.fact"
                @click="opened = opened === entry.report.fact ? '' : entry.report.fact">
                {{ opened === entry.report.fact ? '收起前因' : '追溯前因' }}
              </button>
              <button v-if="entry.fact?.incident && (entry.fact.site !== pc.site || local.some(e => e.id === entry.fact?.incident))"
                class="link" :disabled="world.tracked === entry.fact.incident" @click="emit('track', entry.fact.incident)">
                {{ world.tracked === entry.fact.incident ? '正在追踪' : '追踪此事' }}
              </button>
            </div>
            <ol v-if="opened === entry.report.fact" class="sources">
              <li v-for="earlier in sources(entry)" :key="earlier.report.fact">
                <small>{{ when(earlier.report.at) }} · {{ earlier.report.via }}{{ earlier.report.confirmed ? '' : ' · 待核实' }}</small>
                <p>{{ earlier.report.text }}</p>
              </li>
            </ol>
          </li>
        </ol>
        <p v-else class="empty">{{ filter === '待核实' ? '眼下没有待核实的消息。' : '这里还没有符合条件的见闻。' }}</p>
        <button v-if="filtered.length > limit" class="more" @click="limit += 12">再看早些时候的记录</button>
      </div>
      <aside>
        <div v-if="latestRemote" class="remote">
          <small>正在追踪 · {{ latestRemote.fact?.site }}</small>
          <p>{{ latestRemote.report.text }}</p>
          <small>这是上次收到的消息，前往当地可查证近况。</small>
        </div>
        <div class="title"><h3>此地事件</h3><span>{{ local.length }} 件待办</span></div>
        <template v-if="active">
          <select v-if="local.length > 1" aria-label="选择要追踪的本地事件" :value="active.id"
            @change="emit('track', ($event.target as HTMLSelectElement).value)">
            <option v-for="event in local" :key="event.id" :value="event.id">{{ event.title }}</option>
          </select>
          <h4 v-else>{{ active.title }}</h4>
          <div class="meta">
            <b :class="{ urgent: active.urgent }">余 {{ remaining(active.deadline - world.hour) }}</b>
            <span>紧迫程度 {{ active.severity }} / 5</span>
          </div>
          <p v-if="active.sides.length">涉及 {{ active.sides.join('、') }}</p>
          <p v-if="active.resource">此地尚有 {{ world.sites[pc.site].stock[active.resource] ?? 0 }} {{ active.resource }}</p>
          <small v-if="active.sides.length">帮助或反对的对象是{{ active.sides[0] }}。</small>
          <small v-if="active.resource">帮助、调停或提议时，可能会投入 1 份物资。</small>
          <div class="actions">
            <template v-for="[verb, label] in actions" :key="verb">
              <button v-if="allowed(verb) && (verb !== 'profit' || enabled(world, 'exchange'))" @click="ask(label)">{{ label }}</button>
            </template>
          </div>
          <button v-if="world.tracked !== active.id" class="gold track" @click="emit('track', active.id)">追踪此事</button>
          <form v-else-if="allowed('mediate')" @submit.prevent="submit">
            <label>另提方案
              <textarea v-model="proposal" rows="2" maxlength="480" placeholder="写下你的办法，可提及手头的物资或掌握的知识。" />
            </label>
            <small v-if="proposal.includes('」')">请去掉右引号「」后再提交。</small>
            <button class="jade" :disabled="!proposal.trim() || proposal.includes('」')">提出方案</button>
          </form>
        </template>
        <p v-else class="empty">目前没有已知的本地事件。到别处走走，或向身边的人打听近况。</p>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.journal { min-width: 0; color: var(--ink-primary); font-size: var(--reading-font-size); overflow-wrap: anywhere; }
.journal :is(h2,h3,h4,p,ol) { margin: 0; }
.journal h2 { font-size: 1.24rem; }
.journal h3 { font-size: 1.08rem; }
.journal h4 { margin-block: .65rem .3rem; font: 600 1.03rem/1.5 var(--font-serif); }
.bar,.title,.tools,.people,.meta,.links,.actions,nav { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem .65rem; }
.bar,.tools { justify-content: space-between; }
.bar { padding-bottom: .7rem; border-bottom: 1px solid var(--border); }
.title { align-items: baseline; }
.title span,.meta,small,.empty { color: var(--ink-secondary); font-size: .8rem; }
.columns { display: grid; grid-template-columns: minmax(0,1.85fr) minmax(17rem,1fr); gap: 1.35rem; padding-top: 1rem; }
.reports,aside,.journal :is(input,select,textarea) { min-width: 0; max-width: 100%; }
.journal button { padding: .31rem .64rem; font-size: .85rem; }
.journal :is(input,select,textarea) { font-size: .86rem; }
.tools input { flex: 1 1 8rem; width: 10rem; max-width: 13rem; }
nav { gap: .1rem; }
nav button,.journal .link { border: 0; background: none; }
nav button[aria-pressed=true] { background: var(--bg-panel); color: var(--jade); font-weight: 650; }
.people { padding-top: .65rem; }
.people select { flex: 1; }
.journal ol { list-style: none; padding: 0; }
.entries { max-height: 30rem; overflow-y: auto; padding-right: .35rem !important; }
.entries > li { padding-block: .75rem; border-bottom: 1px solid var(--border); }
.entries p { margin-top: .22rem; line-height: var(--reading-line-height); }
.meta { gap: .25rem .7rem; font-variant-numeric: tabular-nums; }
.confirmed,.journal .link,.meta b { color: var(--jade); }
.uncertain { color: var(--gold); }
.meta .urgent { color: var(--crimson); }
.journal .link { padding: .22rem 0 0; font-size: .8rem; }
.journal .sources { border-left: 2px solid var(--border-strong); margin: .55rem 0 0 .3rem; padding-left: .9rem; font-size: .87rem; }
.sources li + li { margin-top: .6rem; }
.more { margin-top: .7rem; width: 100%; }
.journal .empty { padding-block: 1.2rem; }
aside { border-left: 1px solid var(--border); padding-left: 1.25rem; }
aside select,textarea { width: 100%; }
aside :is(select,.meta,form,.actions,.track) { margin-block: .75rem; }
aside p { margin-block: .3rem; }
aside small { display: block; }
.remote { border-left: 3px solid var(--gold); background: var(--bg-highlight); padding: .55rem .7rem; margin-bottom: .85rem; }
.actions { gap: .4rem; }
.actions button { flex: 1 0 auto; }
form { border-top: 1px solid var(--border); padding-top: .65rem; }
textarea { display: block; resize: vertical; margin-block: .35rem .6rem; line-height: 1.6; }
@media (max-width: 760px) {
  .columns { grid-template-columns: minmax(0,1fr); gap: .9rem; }
  aside { border: 0; border-top: 1px solid var(--border); padding: .8rem 0 0; }
  .entries { max-height: 20rem; }
  .tools input { max-width: 100%; }
}
</style>
