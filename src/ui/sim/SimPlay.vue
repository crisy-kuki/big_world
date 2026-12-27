<script setup lang="ts">
import { computed, ref, shallowRef, watch, onBeforeUnmount } from 'vue';
import { setMechanismEnabled } from '@/sim/mechanisms';
import type { WorkerRequest } from '@/sim/queue';
import { cancelQueue } from '@/sim/queue';
import ClassicBridge from './ClassicBridge.vue';
import PersonalHistory from './PersonalHistory.vue';
import PlanPane from './PlanPane.vue';
import { current, cycleAt, enabled, lawApplies, month, period, year, verbs, type Verb, type World, type Values } from '@/sim/model';
import { actionSuggestions } from '@/sim/actions';
import { addGoal, takeOver } from '@/sim/play';
import { verbNames } from '@/sim/author';
import { knownEvents, record } from '@/sim/history';
import { suggest, proposeEvent, type Suggestion } from '@/ai/simulation';
import { useGameStore } from '@/ui/store/useGameStore';
import LocalScene from './LocalScene.vue';
import WorldJournal from './WorldJournal.vue';

const props=defineProps<{world:World;busy:boolean;classicBlock?:string}>();
const emit=defineEmits<{update:[fn:(w:World)=>World];advance:[request:WorkerRequest]}>();
const store=useGameStore();
const planner=ref<InstanceType<typeof PlanPane>>();
const controller=shallowRef<AbortController>();
onBeforeUnmount(()=>controller.value?.abort());
const economy=computed(()=>props.world.sites[pc.value.site].economy);
function toggle(name:string,on:boolean) {
  if(confirm((on?'启用':'停用')+'「'+name+'」？已发生的结果保留。'))emit('update',w=>setMechanismEnabled(w,name,on));
}
const pc=computed(()=>current(props.world));
const rules=computed(()=>props.world.rules);
const options=computed(()=>actionSuggestions(props.world));
const line=ref(''),aiMessage=ref(''),thinking=ref(false);
const candidate=ref<Suggestion>();
const goalTitle=ref(''),goalVerb=ref<Verb>('inspect'),goalTarget=ref(''),goalCount=ref(1);
const successor=ref(''), inherited=ref<string[]>([]), newName=ref('');
const snapshot=computed(()=>props.world);
const change=(fn:(w:World)=>void)=>emit('update',w=>{const next=structuredClone(w);fn(next);return next;});
const successors=computed(()=>Object.values(props.world.agents).filter(a=>a.alive&&!a.retired&&a.id!==pc.value.id));
const active=computed(()=>knownEvents(props.world).find(e=>!e.outcome && e.id===props.world.tracked && e.site===pc.value.site));
const pending=computed(()=>props.world.events.find(e=>e.id===props.world.paused?.event));
const personal=computed(()=>new Set(props.world.facts.filter(f=>f.personal).map(f=>f.id)));
const last=computed(()=>props.world.reports.filter(r=>r.confirmed&&personal.value.has(r.fact)).slice(-4));
const latestNews=computed(()=>props.world.reports.filter(r=>!personal.value.has(r.fact)).slice(-2));
const belongings=computed(()=>values(Object.fromEntries(Object.entries(pc.value.assets).filter(([,n])=>n>0))));
const clock=computed(()=>{
  const w=props.world;
  return [cycleAt(w)+' '+w.rules.terms.cycle,Math.floor(w.hour%year(w)/month(w))+1+' 月',
    Math.floor(w.hour%month(w)/period(w))+1+' 日',w.hour%period(w)+' 时'].join(' · ');
});
const values=(v:Values)=>Object.entries(v).map(([k,n])=>k+' '+Number(n.toFixed(2))).join('　');
const verbList=computed(()=>verbs.filter(v=>{
  const b=rules.value;
  switch(v){
    case 'move':return b.roads.length>0;
    case 'talk':case 'give':return Object.keys(props.world.agents).length>1;
    case 'adopt':case 'drop':return b.roles.length>0;
    case 'train':case 'teach':return b.features.includes('learning')&&b.skills.length>0;
    case 'learn':return b.features.includes('learning')&&b.technology.length>0;
    case 'trade':case 'profit':return b.features.includes('exchange');
    case 'produce':return b.features.includes('production');
    case 'use':return b.species.some(s=>s.name===pc.value.species&&s.abilities.length)||!!b.mechanisms?.some(m=>m.enabled&&m.trigger==='manual');
    case 'build':return b.features.includes('environment');
    case 'create':return b.features.includes('innovation');
    case 'bond':return b.features.includes('family');
    case 'join':case 'found':case 'leave':case 'ally':case 'compete':return b.features.includes('organizations');
    default:return true;
  }
}));
function command(text:string){
  if(!text.trim())return;
  emit('advance',text);
}
function track(id:string){change(w=>{w.tracked=w.tracked===id?undefined:id;});}
function contact(id:string){change(w=>{w.contacts=w.contacts.includes(id)?w.contacts.filter(x=>x!==id):[...w.contacts,id];});}
function goal(){change(w=>{addGoal(w,goalTitle.value,goalVerb.value,goalTarget.value,goalCount.value);});}
function dropGoal(id:string){
  change(w=>{
    const a=current(w);const goal=a.objectives.find(g=>g.id===id);
    if(!goal)return;
    a.objectives=a.objectives.filter(g=>g.id!==id);
    record(w,{site:a.site,actor:a.id,text:'放弃「'+goal.title+'」。'});
  });
}
function nextLife(rebirth=false){
  const target=rebirth?newName.value:successor.value;
  if(!target || !confirm('由「'+target+'」接续这条时间线？未勾选的目标会留在前一段经历中。'))return;
  emit('update',w=>takeOver(w,target,inherited.value,rebirth));
}
async function interpret(){
  const start=props.world;
  thinking.value=true;aiMessage.value='';candidate.value=undefined;
  const request=new AbortController();controller.value=request;
  try {
    const s=await suggest(store.aiConfig.value,start,line.value,request.signal);
    if(start===props.world)candidate.value=s;
  } catch(e){aiMessage.value=(e as Error).message;}
  finally{thinking.value=false;controller.value=undefined;}
}
watch(snapshot,(next,old)=>{
  candidate.value=undefined;line.value='';aiMessage.value='';
  if(next.player!==old.player || next.rules.title!==old.rules.title) {
    successor.value='';inherited.value=[];newName.value='';goalTitle.value='';goalTarget.value='';
  }
});
</script>

<template>
  <div class="play">
    <ClassicBridge v-if="world.classic" :world="world" @update="fn=>emit('update',fn)"/>
    <div v-if="classicBlock" class="pause">{{classicBlock}}
      <button v-if="world.queue" @click="emit('update',cancelQueue)">取消余下计划</button>
    </div>
    <section class="card scene">
      <div class="row between">
        <div><small>{{ clock }}　/　第 {{world.generation}} 段</small>
          <h2>{{pc.name}}　·　{{pc.site}}</h2>
        </div>
        <div class="identity">{{pc.species}}　{{pc.roles.join(' / ')}} <span v-if="enabled(world,'aging')">{{pc.age}} {{rules.terms.cycle}}</span></div>
      </div>
      <div class="values" v-if="belongings">{{belongings}}</div>
      <details>
        <summary>自身经历与关系</summary>
        <p v-if="values(pc.attributes)">{{values(pc.attributes)}}</p>
        <p v-if="values(pc.skills)">{{values(pc.skills)}}</p>
        <p v-if="pc.knowledge.length">知识　{{pc.knowledge.join('、')}}</p>
        <p v-if="pc.goal">原有意愿　{{pc.goal}}</p>
        <p v-if="pc.family.length">家庭　{{pc.family.join('、')}}</p>
        <p v-if="pc.partner">伴侣　{{pc.partner}}</p>
        <p>声望 {{pc.reputation}}　{{values(pc.bonds)}}</p>
        <p v-for="(m,i) in pc.memories.slice(-5)" :key="i">{{m}}</p>
      </details>
      <div v-if="last.length" aria-live="polite" class="recent">
        <p v-for="r of last" :key="r.fact">{{r.text}}</p>
      </div>
      <p v-else class="recent">可先调查周围，或直接输入要做的事。多项行动用「然后」连接。</p>
      <div v-if="latestNews.length" class="headlines">
        <p v-for="r of latestNews" :key="r.fact"><span>{{r.confirmed?'见闻':'待核实'}}</span>{{r.text}}</p>
      </div>
      <div class="pause" v-if="world.paused">
        <strong>时间暂停　{{pending?.site===pc.site ? pending.title : '收到远方的紧急消息'}}</strong>
        <p><span v-if="world.queue?.steps[world.queue.cursor]?.verb!=='move'">还有 {{world.paused.remaining}} 小时。</span>可以先介入，或让事件自行发展。</p>
        <div class="row">
          <button v-if="pending&&!pending.outcome&&pending.site===pc.site" @click="track(pending.id)">{{active?.id===pending.id?'取消追踪':'追踪此事'}}</button>
          <button class="primary" @click="emit('advance',true)">继续剩余时间</button>
          <button @click="emit('advance',false)">本次不再中断</button>
          <button @click="emit('update',cancelQueue)">结束等待</button>
        </div>
      </div>
      <template v-if="pc.alive && !classicBlock">
        <p v-if="active">正在追踪　{{active.title}} · 剩余 {{active.deadline-world.hour}} 小时</p>
        <form class="action" @submit.prevent="command(line)">
          <input v-model="line" aria-label="自由行动" autocomplete="off" placeholder="调查，然后等待 2 天"/>
          <button class="jade" :disabled="busy||!line.trim()">执行行动</button>
          <button type="button" :disabled="busy||!line.trim()" @click="planner?.preview()">预览计划</button>
          <button v-if="store.aiReady.value" type="button" :disabled="busy||!line.trim()||thinking" @click="interpret">{{thinking?'理解中…':'AI 理解'}}</button>
        </form>
        <PlanPane ref="planner" :world="world" :busy="busy" :line="line" @advance="r=>emit('advance',r)" @update="fn=>emit('update',fn)"/>
        <button v-if="thinking" @click="controller?.abort()">取消理解</button>
        <div class="row quick">
          <button v-for="item in options" :key="item" :disabled="busy" @click="command(item)">{{item}}</button>
        </div>
        <small v-if="aiMessage">{{aiMessage}}</small>
        <div class="pause" v-if="candidate">
          <strong>AI 候选 · 尚未执行</strong>
          <p>{{candidate.narration}}</p>
          <button v-if="candidate.commands.length" @click="command(candidate.commands.join('，'))">执行 {{candidate.commands.join(' → ')}}</button>
          <button v-if="candidate.event" @click="emit('update',w=>proposeEvent(w,candidate!))">采纳事件「{{candidate.event.title}}」</button>
        </div>
        <details class="instructions"><summary>可用指令与时间规则</summary>
          <p>{{verbList.map(v=>verbNames[v]).join('、')}}</p>
          <small>动词后接目标名称。可连续输入多步或前往不相邻的地点。执行中遇阻会保留已完成步骤。等待可按小时、天、月或年计算，遇到切身变故时暂停。</small>
          <p v-for="(l,i) in rules.laws.filter(l=>lawApplies(world,l,pc.site))" :key="i">{{verbNames[l.verb]}} · {{l.reason}} {{l.exceptRole?'（'+l.exceptRole+'除外）':''}}</p>
        </details>
      </template>
      <details v-if="rules.mechanisms?.length && !classicBlock">
        <summary>运行中的规则 · {{rules.mechanisms.filter(m=>m.enabled).length}} 项启用</summary>
        <p v-for="m in rules.mechanisms" :key="m.name">
          {{m.name}} · {{m.enabled?'已启用':'已停用'}}
          <button @click="toggle(m.name,!m.enabled)">{{m.enabled?'停用':'启用'}} {{m.name}}</button>
        </p>
        <p v-for="s in world.mechanismState?.statuses.filter(s=>s.actor===pc.id)" :key="s.name+s.status">{{s.status}} · 剩余 {{s.until-world.hour}} 小时</p>
      </details>
      <p v-if="!pc.alive">这段生命已结束。{{enabled(world,'succession')||enabled(world,'rebirth')?'可在下方选择延续方式。':'本世界未启用延续方式。'}}</p>
    </section>
    <section v-if="!classicBlock" class="card">
      <div v-for="g of pc.objectives" :key="g.id" class="row objective">
        <strong>{{g.title}}</strong><span v-if="g.inheritedFrom">承自 {{g.inheritedFrom}}</span>
        <span>{{g.verb&&verbNames[g.verb]}} {{g.target}}　{{g.progress}} / {{g.required}}</span>
        <button v-if="g.verb&&!g.complete&&pc.alive" @click="planner?.preview(g.id)">拆成行动</button>
        <span v-if="g.complete">已实现</span><button v-else-if="pc.alive&&!g.id.startsWith('classic/')"  @click="dropGoal(g.id)">放弃目标</button>
        <details v-if="g.evidence.length"><summary>行动依据</summary>
          <p v-for="id in g.evidence" :key="id">{{world.reports.find(r=>r.fact===id)?.text??'旧记录'}}</p>
        </details>
      </div>
      <details v-if="pc.alive">
        <summary>自定目标</summary>
        <form class="row goal" @submit.prevent="goal">
          <input v-model="goalTitle" required maxlength="100" placeholder="目标名称" aria-label="目标名称"/>
          <select v-model="goalVerb" aria-label="目标行动"><option v-for="v in verbList" :key="v" :value="v">{{verbNames[v]}}</option></select>
          <input v-model="goalTarget" maxlength="64" placeholder="目标名称或地点，可留空" aria-label="行动对象"/>
          <input v-model.number="goalCount" aria-label="完成次数" type="number" min="1" max="999" required/>
          <button :disabled="busy" class="primary">立下目标</button>
        </form>
        <small>完成指定行动后依照实际记录计数。可以同时追求多项目标，也可以不设目标。</small>
      </details>
      <details v-if="enabled(world,'succession')||enabled(world,'rebirth')" :open="!pc.alive">
        <summary>延续与交接</summary>
        <p>{{pc.alive?'在世交接让出一半资产，原角色保留生命。':'身后交接传下全部剩余资产。'}}关系与声望会影响接续者。可勾选未完成的目标。</p>
        <div class="row">
          <label v-for="g in pc.objectives.filter(g=>!g.complete)" :key="g.id"><input type="checkbox" v-model="inherited" :value="g.id"/>{{g.title}}</label>
        </div>
        <div class="row" v-if="enabled(world,'succession')">
          <select v-model="successor" aria-label="接续角色">
            <option value="">选择接续者</option>
            <option v-for="a in successors" :key="a.id" :value="a.id">{{a.name}}</option>
          </select>
          <button :disabled="busy||!successor" @click="nextLife()">{{pc.alive?'在世交棒':'接替'}}</button>
        </div>
        <div class="row" v-if="enabled(world,'rebirth')">
          <input v-model="newName" placeholder="新名字" maxlength="64"/>
          <button :disabled="busy||!newName.trim()" @click="nextLife(true)">以新生命继续</button>
        </div>
        <p v-for="l in world.lineage" :key="l.at+l.id">{{l.id}} → {{l.successor}} · {{l.died?'身后':'在世'}}</p>
      </details>
    </section>
    <PersonalHistory v-if="!classicBlock&&!world.journey" :world="world" @update="fn=>emit('update',fn)"/>
    <details v-if="economy" class="card">
      <summary>当地月账 · {{pc.site}}</summary>
      <p>月初　{{values(economy.opening)}}</p>
      <p>产出　{{values(economy.produced)}}</p>
      <p>运入　{{values(economy.imports)}}　运出　{{values(economy.exports)}}</p>
      <p>消耗　{{values(economy.consumed)}}　修复　{{values(economy.repairs)}}</p>
      <p>其他净变化　{{values(economy.other)}}</p>
      <p>结余　{{values(economy.closing)}}</p>
    </details>
    <LocalScene v-if="pc.alive&&!classicBlock"  :world="world" @contact="contact" @command="command"/>
    <WorldJournal :inert="!!classicBlock" :world="world" @contact="contact" @track="track" @command="command"/>
  </div>
</template>

<style scoped>
.row,.action{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap}
.between{justify-content:space-between}
.identity{color:var(--jade)}
.scene{border-top:3px solid var(--jade)}
.values{color:var(--ink-secondary);font-size:.93rem;margin:.45rem 0}
.recent,.pause{border-radius:var(--radius);background:var(--bg-panel);padding:.6rem 1rem;margin:.9rem 0}
.recent p,p{margin:.25rem 0}
.recent p{font-size:.9rem;color:var(--ink-secondary)}
.recent p:last-child{font:600 1rem/1.7 var(--font-serif);color:var(--ink-primary)}
.headlines{font-size:.9rem;margin-bottom:.7rem}
.headlines span{color:var(--jade);font-weight:600;margin-right:.6rem}
.pause{background:var(--bg-highlight);border-left:3px solid var(--gold)}
.action input{flex:1 1 180px;font-size:1rem;padding:.65rem}
.action button{min-height:2.7rem}
.quick{margin-top:.6rem}
.quick button{font-size:.86rem;padding:.28rem .6rem}
details{margin:.5rem 0;font-size:.92rem}
.instructions{color:var(--ink-secondary)}
.goal,.objective,.row+.row{margin:.75rem 0}
.goal input[type=number]{width:5rem}
.goal input:not([type]){flex:1 1 150px}
</style>
