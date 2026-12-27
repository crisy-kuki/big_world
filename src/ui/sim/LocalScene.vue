<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { current, enabled, lawApplies, neighbors, period, type Agent, type Feature, type Verb, type World } from '@/sim/model';
import { canPartner } from '@/sim/agents';
import { describeAssets, learningSource, productionPlan, quoted, reformSupport, restriction } from '@/sim/actions';

const props = defineProps<{world: World}>();
const emit = defineEmits<{command: [line:string]; contact: [id:string]}>();
const pc = computed(() => current(props.world));
const rules = computed(() => props.world.rules);
const terms = computed(() => rules.value.terms);
const site = computed(() => props.world.sites[pc.value.site]);
const species = computed(() => rules.value.species.find(s => s.name === pc.value.species)!);
const has = (f:Feature) => enabled(props.world,f);
const blocked = (v:Verb) => restriction(props.world,v);
const reason = computed(() => [...new Set(rules.value.laws.filter(l =>
  lawApplies(props.world,l,pc.value.site) && (!l.exceptRole || !pc.value.roles.includes(l.exceptRole))).map(l => l.reason))]);
const support = computed(() => reformSupport(props.world));
const reforms = computed(() => rules.value.institutions.filter(name => name !== site.value.institution).map(name => ({
  name,
  changes: rules.value.laws.filter(l => l.institution === name && (!l.site || l.site === site.value.name))
    .map(l => l.reason + (l.exceptRole ? '（'+l.exceptRole+'除外）' : '')),
})));
const edges = computed(() => neighbors(props.world,pc.value.site).map(edge => {
  const loc = props.world.sites[edge.name];
  const unsuitable = species.value.habitats?.length && !species.value.habitats.includes(loc.terrain);
  return {...edge, terrain:loc.terrain, reason:blocked('move') || (unsuitable ? '生境不适合' : ''), known:!!props.world.visits[edge.name]};
}));
const others = computed(() => Object.values(props.world.agents).filter(a =>
  a.alive && a.id !== pc.value.id && a.site === pc.value.site));
const nearby = computed(() => Object.values(props.world.groups).filter(g =>
  g.territory.includes(pc.value.site) || g.site === pc.value.site || g.members.includes(pc.value.id)));
const member = (name:string) => props.world.groups[name].members.includes(pc.value.id);
const own = computed(() => nearby.value.filter(g => member(g.name)));
const products = computed(() => {
  const jobs: {verb:'produce'|'use';target:string}[] = [];
  if (has('production')) for (const r of rules.value.recipes) jobs.push({verb:'produce',target:r.name});
  for (const target of species.value.abilities) jobs.push({verb:'use',target});
  return jobs.map(job => {
    let hint = '';
    let reason = blocked(job.verb);
    try {
      const plan = productionPlan(props.world,job);
      const missing = Object.keys(plan.inputs).filter(k => (pc.value.assets[k]??0) < plan.inputs[k]);
      if (missing.length) reason ||= '缺少'+missing.join('、');
      const cost = describeAssets(plan.inputs);
      const output = describeAssets(plan.outputs);
      hint = [plan.hours+' 小时',cost && '消耗 '+cost,output && '获得 '+output,
        plan.skill && plan.skill+'检定 ≥ '+plan.difficulty].filter(Boolean).join(' · ');
    } catch(e) {
      reason ||= (e as Error).message;
    }
    return {...job,hint,reason};
  });
});

const goods = computed(() => [...rules.value.resources,...rules.value.items]);
const held = computed(() => goods.value.filter(k => pc.value.assets[k] >= 1));
const market = computed(() => goods.value.filter(k => k !== rules.value.currency));
const exchangeWith = ref('');
const pay = computed(() => held.value.includes(exchangeWith.value) ? exchangeWith.value : held.value[0]);
const unitCost = (k:string) => Math.max(1,site.value.prices[k] ?? 1);
const exchangeCost = (k:string) => pay.value ? Math.ceil(unitCost(k)/unitCost(pay.value)) : 0;
const canSell = (k:string) => pc.value.assets[k] >= 1 && (site.value.stock[rules.value.currency!]??0) >= unitCost(k);
const canBuy = (k:string) => (site.value.stock[k]??0) >= 1 && pc.value.assets[rules.value.currency!] >= unitCost(k);
const exchangeHint = computed(() => !!rules.value.currency || goods.value.length > 1);
const unfamiliar = computed(() => rules.value.technology.flatMap(k => {
  if (pc.value.knowledge.includes(k)) return [];
  const {teacher,reason} = learningSource(props.world,k);
  return reason ? [] : [{name:k,from:teacher?.name ?? '当地'}];
}));
const invention = computed(() => rules.value.technology.find(k => !site.value.knowledge.includes(k)));
const skillChoice = ref('');
const newRole = ref('');
const groupName = ref('');
const gift = ref('');
const active = ref('');
const skill = computed(() => rules.value.skills.includes(skillChoice.value) ? skillChoice.value : rules.value.skills[0]);
const chosenGift = computed(() => held.value.includes(gift.value) ? gift.value : held.value[0]);
const teachable = (a:Agent) => rules.value.skills.filter(k => pc.value.skills[k] > a.skills[k])
  .concat(pc.value.knowledge.filter(k => !a.knowledge.includes(k)));
const send = (...args: string[]) => emit('command',args.map(quoted).join(' '));
const establish = () => { if (groupName.value.trim()) send('建立',groupName.value.trim()); };
const role = () => { if (newRole.value.trim() && skill.value) send('创立身份',newRole.value.trim(),skill.value); };
watch(() => [pc.value.site,pc.value.id,props.world.rules.title].join('\n'), () => {
  active.value = ''; groupName.value = ''; newRole.value = '';
});
</script>

<template>
  <section v-if="pc.alive" class="local" aria-label="周边行动">
    <header>
      <div>
        <strong>{{ site.name }}</strong>
        <span>{{ site.terrain }}</span>
        <span v-if="site.institution">{{ site.institution }}</span>
        <span v-if="has('environment')">状况 {{ site.condition }} / 100</span>
      </div>
      <div class="choices">
        <button v-if="!blocked('inspect')" @click="send('调查',site.name)">实地调查 · 2 小时</button>
        <button v-if="has('environment') && site.condition < 100 && !blocked('build')" @click="send('重建',site.name)">修复此处 · {{ period(world) }} 小时</button>
      </div>
    </header>
    <p v-for="r in reason" :key="r" class="reason">{{ r }}</p>

    <details v-if="edges.length || others.length" open>
      <summary>路径与相遇<small>{{ edges.length }} 条路径 · {{ others.length }} 个{{ terms.actor }}</small></summary>
      <div v-if="edges.length" class="routes">
        <button v-for="edge in edges" :key="edge.name" :disabled="!!edge.reason" @click="send('前往',edge.name)">
          <span class="route-name"><b>→ {{ edge.name }}</b><small>{{ edge.hours }} 小时</small></span>
          <small>{{ edge.terrain }} · {{ edge.reason || (edge.known ? '曾到访' : '未到访') }}</small>
        </button>
      </div>
      <div v-if="others.length" class="rows">
        <div v-for="a in others" :key="a.id" class="encounter">
          <div class="row">
            <div><b>{{ a.name }}</b> <small>{{ a.roles.join('、') || a.species }} · 关系 {{ pc.bonds[a.id] ?? 0 }}</small></div>
            <div class="choices">
              <button v-if="!blocked('talk')" @click="send('交流',a.name)">交谈 · {{ a.name }}</button>
              <button :aria-pressed="world.contacts.includes(a.id)" @click="emit('contact',a.id)">
                {{ world.contacts.includes(a.id) ? '已关注' : '关注近况' }}
              </button>
              <button v-if="held.length || has('learning') || has('family')" :aria-expanded="active===a.id"
                @click="active = active===a.id ? '' : a.id">{{ active===a.id ? '收起' : '互动' }}</button>
            </div>
          </div>
          <div v-if="active===a.id" class="sub choices">
            <template v-if="held.length && !blocked('give')">
              <select aria-label="赠送物品" :value="chosenGift" @change="gift=($event.target as HTMLSelectElement).value">
                <option v-for="k in held" :key="k">{{ k }}</option>
              </select>
              <button @click="send('赠送',a.name,chosenGift,'1')">赠送 1 份</button>
            </template>
            <template v-if="has('learning') && !blocked('teach')">
              <button v-for="k in teachable(a)" :key="k" @click="send('传授',a.name,k)">传授 {{ k }}</button>
            </template>
            <button v-if="canPartner(world,pc,a)" @click="send('结伴',a.name)">结伴 · 双方关系需达 20</button>
            <small v-if="(!held.length || blocked('give')) && (!has('learning') || blocked('teach') || !teachable(a).length) && !canPartner(world,pc,a)">当前没有可进行的额外互动。</small>
          </div>
        </div>
      </div>
    </details>

    <details v-if="products.length || (has('learning') && (rules.skills.length || unfamiliar.length)) || (has('innovation') && invention)">
      <summary>实践与成长<small v-if="products.length">{{ products.length }} 项操作</small></summary>
      <div v-for="job in products" :key="job.verb+job.target" class="row">
        <div><b>{{ job.target }}</b><small v-if="job.hint" class="hint">{{ job.hint }}</small>
          <small v-if="job.reason" class="reason">{{ job.reason }}</small></div>
        <button :disabled="!!job.reason" @click="send(job.verb==='use' ? '使用':'生产',job.target)">{{ job.verb==='use' ? '发动能力' : '开始生产' }}</button>
      </div>
      <div class="sub choices">
        <template v-if="has('learning')">
          <button v-for="k in rules.skills" :key="k" :disabled="!!blocked('train')" @click="send('训练',k)">练习 {{ k }} · 当前 {{ pc.skills[k] }}</button>
          <button v-for="k in unfamiliar" :key="'learn'+k.name" :disabled="!!blocked('learn')" @click="send('学习',k.name)">向{{ k.from }}学习 {{ k.name }}</button>
        </template>
        <button v-if="has('innovation') && invention && !blocked('create')" @click="send('创造',invention)">研究 {{ invention }}</button>
      </div>
    </details>

    <details v-if="market.length && (has('production') || has('exchange'))">
      <summary>当地供需<small>{{ rules.currency && has('exchange') ? '计价单位 · '+rules.currency : '' }}</small></summary>
      <div v-if="has('exchange') && !rules.currency && held.length && market.length>1" class="sub choices">
        <label>用于交换
          <select :value="pay" @change="exchangeWith=($event.target as HTMLSelectElement).value">
            <option v-for="k in held" :key="k">{{ k }}</option>
          </select>
        </label>
      </div>
      <div v-for="k in market" :key="k" class="row">
        <div>
          <b>{{ k }}</b> <small>持有 {{ pc.assets[k] ?? 0 }} · 当地 {{ site.stock[k] ?? 0 }}</small>
          <small class="hint">供 {{ site.supply[k] ?? 0 }} · 需 {{ site.demand[k] ?? 0 }}<template v-if="has('exchange') && exchangeHint"> · {{ rules.currency ? '单价' : '相对价值' }} {{ unitCost(k) }}</template></small>
        </div>
        <div v-if="has('exchange') && !blocked('trade')" class="choices">
          <template v-if="rules.currency">
            <button :disabled="!canBuy(k)" @click="send('买入',k,'1')">买入 1 {{ k }}</button>
            <button :disabled="!canSell(k)" @click="send('卖出',k,'1')">卖出 1 {{ k }}</button>
          </template>
          <button v-else-if="pay && pay!==k" :disabled="!site.stock[k] || pc.assets[pay] < exchangeCost(k)"
            @click="send('交换',pay,'换',k,'1')">用 {{ exchangeCost(k) }} {{ pay }} 换取 1 {{ k }}</button>
        </div>
      </div>
    </details>

    <details v-if="rules.roles.length || (has('learning') && has('innovation') && rules.skills.length)">
      <summary>身份与机会<small>{{ pc.roles.join('、') }}</small></summary>
      <div v-for="r in rules.roles" :key="r.name" class="row">
        <div><b>{{ r.name }}</b>
          <small v-if="r.skill"> · {{ r.skill }} {{ pc.skills[r.skill] }} / {{ r.level }}</small>
          <small v-if="r.output && r.bonus && has('production')" class="hint">{{ r.output }} 产出 +{{ r.bonus }}</small>
        </div>
        <div class="choices">
          <button v-if="pc.roles.includes(r.name)" :disabled="!!blocked('drop')" @click="send('卸任',r.name)">卸任 {{ r.name }}</button>
          <template v-else>
            <button :disabled="!!blocked('adopt') || (!!r.skill && pc.skills[r.skill]<r.level)" @click="send('兼任',r.name)">{{ pc.roles.length ? '兼任' : '担任' }} {{ r.name }}</button>
            <button v-if="pc.roles.length && !blocked('drop')" :disabled="!!blocked('adopt') || (!!r.skill && pc.skills[r.skill]<r.level)" @click="send('转任',r.name)">改任并退出原身份</button>
          </template>
        </div>
      </div>
      <form v-if="has('learning') && has('innovation') && rules.skills.length && !blocked('create') && !blocked('adopt')" class="sub choices" @submit.prevent="role">
        <input v-model.trim="newRole" aria-label="新身份名称" maxlength="64" placeholder="新身份名称">
        <select aria-label="基础技能" :value="skill" @change="skillChoice=($event.target as HTMLSelectElement).value">
          <option v-for="k in rules.skills" :key="k" :value="k">{{ k }} · {{ pc.skills[k] }}</option>
        </select>
        <button :disabled="!newRole || pc.skills[skill]<3">创立身份 · 技能需达 3</button>
      </form>
    </details>

    <details v-if="has('innovation') && reforms.length">
      <summary>地方制度<small>{{ site.institution || '尚无现行制度' }}</small></summary>
      <p>支持 {{ support.total }} · 掷骰加支持达到 {{ support.threshold }} 即可改制</p>
      <small class="hint">技能 {{ support.skill }} · 声望 {{ support.reputation }} · 当地关系 {{ support.relations }}
        <template v-if="has('organizations')"> · {{ terms.group }}影响 {{ support.influence }}</template>
      </small>
      <small class="hint">需 1 日。失利会降低 3 点声望，并增加当地压力。</small>
      <div v-for="change in reforms" :key="change.name" class="row">
        <div><b>{{ change.name }}</b><small v-for="law in change.changes" :key="law" class="hint">{{ law }}</small></div>
        <button :disabled="!!blocked('create') || support.total<2" @click="send('改制',change.name)">改制为{{ change.name }}{{ support.total<2 ? ' · 支持需达 2' : '' }}</button>
      </div>
    </details>

    <details v-if="has('organizations')">
      <summary>{{ terms.group }}动态<small>{{ nearby.length }} 个相关{{ terms.group }}</small></summary>
      <div v-for="g in nearby" :key="g.name" class="row">
        <div><b>{{ g.name }}</b> <small>影响力 {{ g.influence }} · {{ g.members.length }} 名成员</small>
          <small v-if="g.purpose" class="hint">{{ g.purpose }}</small>
          <small v-if="own.length && !member(g.name)" class="hint">与{{ own[0].name }}的关系 {{ g.relations[own[0].name] ?? 0 }}</small>
        </div>
        <div class="choices">
          <button v-if="member(g.name)" :disabled="!!blocked('leave')" @click="send('退出',g.name)">退出 {{ g.name }}</button>
          <template v-else>
            <button :disabled="!!blocked('join')" @click="send('加入',g.name)">申请加入 {{ g.name }}</button>
            <template v-if="own.length">
              <button :disabled="!!blocked('ally')" @click="send('结盟',g.name)">代表{{ own[0].name }}结盟</button>
              <button :disabled="!!blocked('compete')" @click="send('竞争',g.name)">展开竞争</button>
            </template>
          </template>
        </div>
      </div>
      <form v-if="!blocked('found')" class="sub choices" @submit.prevent="establish">
        <input v-model.trim="groupName" :aria-label="terms.group+'名称'" maxlength="64" :placeholder="'新'+terms.group+'名称'">
        <button :disabled="!groupName">建立{{ terms.group }}</button>
      </form>
    </details>
  </section>
</template>

<style scoped>
.local { background:var(--bg-card); border:1px solid var(--border); border-radius:var(--radius); overflow-wrap:anywhere; font-size:.93rem; }
.local :is(header, .row, .choices, summary, .route-name) { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.45rem .75rem; min-width:0; }
.local header { padding:.9rem 1rem; }
.local header span { margin-left:.7rem; font-size:.86rem; color:var(--ink-secondary); }
.local header strong { font-size:1.2rem; font-family:var(--font-serif); }
.local :is(p,details,.row,.choices) { margin:0; }
.local .choices { justify-content:flex-start; gap:.4rem; }
.local :is(button,input,select) { max-width:100%; min-width:0; font-size:.84rem; padding:.34rem .62rem; white-space:normal; overflow-wrap:anywhere; }
.local :is(button[aria-pressed="true"],button[aria-expanded="true"]) { color:var(--jade); border-color:currentColor; }
.local details { border-top:1px solid var(--border); padding:0 1rem; }
.local details[open] { padding-bottom:.75rem; }
.local summary { cursor:pointer; font-weight:600; padding:.68rem 0; }
.local summary::before { content:'›'; color:var(--gold); line-height:1; font-size:1.25rem; }
.local details[open]>summary::before { transform:rotate(90deg); }
.local summary small { margin-left:auto; }
.local small { font-size:.82rem; color:var(--ink-secondary); font-weight:400; }
.local .hint, .local .reason { display:block; }
.local .reason { color:var(--crimson); }
.local p.reason { padding:0 1rem .7rem; }
.local .row { padding:.52rem 0; border-top:1px dashed var(--border); }
.local .routes { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(12rem,100%),1fr)); gap:.5rem; margin-bottom:.5rem; }
.local .routes button { text-align:left; padding:.62rem .75rem; background:var(--bg-panel); border:1px solid var(--border); }
.local .routes button:hover:enabled { border-color:var(--jade); }
.local .routes b { color:var(--jade); }
.local .sub { padding:.55rem 0; }
.local .rows { max-height:22rem; overflow-y:auto; }
@media (max-width:550px) {
  .local header,.local details { padding-inline:.75rem; }
  .local .routes { grid-template-columns:1fr; }
  .local .choices { width:100%; }
}
</style>
