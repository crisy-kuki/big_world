<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import type { EraPack } from '@/types/era';
import type { RuleBook, World } from '@/sim/model';
import { library, type Edition } from '@/sim/library';
import { createSimulation } from '@/sim/start';
import { checkFileBytes, defaultBudget, checkBudget } from '@/sim/limits';
import type { WorkerRequest } from '@/sim/queue';
import { assertClassicReady, syncClassic } from './classicController';
import { enabled } from '@/sim/model';
import { classicBranch } from '@/data/classicSimulation';
import { loadSnapshot } from '@/sim/snapshot';
import { transfer } from '@/sim/play';
import { useGameStore } from '@/ui/store/useGameStore';
import RuleEditor from './RuleEditor.vue';
import SimPlay from './SimPlay.vue';

const props=defineProps<{pack:EraPack}>();
defineEmits<{close:[]}>();
const store=useGameStore();
const db=library();
const runs=shallowRef<Edition[]>([]);
const unreadable=ref('');
const books=shallowRef<RuleBook[]>([]);
const loaded=shallowRef<{edition:Edition;world:World}>();
const source=computed(()=>store.worldSave.value);
const busy=ref(false), message=ref(''), error=ref('');
const crossing=ref('');
let worker:Worker|undefined;
const stop=shallowRef<()=>void>();
onUnmounted(()=>{stop.value?.();worker?.terminate();});
const budget=ref({...defaultBudget});
const meter=ref(''),pause=ref(false);
function tick(world:World,request:WorkerRequest){
  return new Promise<World>((resolve,reject)=>{
    worker??=new Worker(new URL('./time.worker.ts',import.meta.url),{type:'module'});
    const fail=(reason:string)=>{
      worker?.terminate();worker=undefined;stop.value=undefined;
      reject(new Error(reason));
    };
    worker.onerror=()=>fail('模拟进程未能执行，已保留最近的检查点。');
    worker.onmessage=({data})=>{
      stop.value=undefined;
      if(data.error) reject(new Error(data.error)); else resolve(data.next);
    };
    stop.value=()=>fail('已停止计算。已完成的批次保留在检查点，可继续或取消剩下的计划。');
    worker.postMessage({world,request,budget:{...budget.value}});
  });
}
function advance(request:WorkerRequest){
  const initial=loaded.value;
  if(!initial)return;
  void perform(async()=>{
    let state=initial,batches=0;
    pause.value=false;
    checkBudget(budget.value);
    meter.value='正在检查行动';
    try {
      do {
        const next=await tick(state.world,batches?{type:'continue'}:request);
        const q=next.queue;
        if(q && q.status==='running' && pause.value) {
          q.status='paused';
          if(next.classic)syncClassic(next);
        }
        state=await db.write(next,state.edition,false,batches>0);
        loaded.value=state;
        batches++;
        meter.value='已保存第 '+batches+' 批 · 已推进 '+(next.hour-initial.world.hour)+' 小时'+
          (q?' · 完成 '+q.cursor+'/'+q.steps.length+' 步'+(q.flight?' · 本步剩余 '+q.flight.left+' 小时':''):'');
        if(q?.status!=='running'||pause.value)break;
      }while(true);
    } finally {meter.value='';}
  });
}
async function perform(fn:()=>Promise<void>){
  if(busy.value) return;
  busy.value=true; error.value=''; message.value='';
  try { await fn(); }
  catch(e){error.value=(e as Error).message;}
  finally {busy.value=false;}
}
async function refresh() {
  runs.value=await db.list();
  books.value=await db.books();
}
onMounted(()=>perform(refresh));
function show(w:World) {
  return perform(async()=>{
    loaded.value=await db.write(w);
    crossing.value='';
    await refresh();window.scrollTo(0,0);
  });
}
function saveBook(b:RuleBook){
  if(books.value.some(old=>old.title===b.title) && !confirm('覆盖规则书「'+b.title+'」？已开始的时间线会保留原规则。')) return;
  void perform(async()=>{await db.keep(b);await refresh();message.value='已保存「'+b.title+'」，可在规则库中复用。';});
}
function update(fn:(w:World)=>World,fork=false,restore=false){
  const state=loaded.value; if(!state)return;
  void perform(async()=>{
    const w=fn(state.world);
    if(w!==state.world && w.classic && state.world.classic?.revision===w.classic.revision)syncClassic(w);
    loaded.value=await db.write(w,fork?undefined:state.edition,restore);
    message.value=fork?'已另存为独立时间线。':restore?'已还原上一步。':'';
  });
}
function choose(id:string){
  void perform(async()=>{
    unreadable.value='';
    try {loaded.value=await db.read(id);window.scrollTo(0,0);}
    catch(e){unreadable.value=id;throw e;}
  });
}
function recover(edition:Edition){
  void perform(async()=>{
    loaded.value=await db.restore(edition);
    unreadable.value='';
    message.value='已从这条时间线的备份恢复。';
    window.scrollTo(0,0);
  });
}
function home(){
  loaded.value=undefined;crossing.value='';
  void perform(refresh);
}
function exportJson(title:string,value:unknown){
  const a=document.createElement('a');
  a.download=title+'.json';
  a.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function importRun(event:Event){
  const el=event.target as HTMLInputElement, file=el.files?.[0];el.value='';
  if(!file)return;
  void perform(async()=>{
    checkFileBytes(file.size);
    const w=loadSnapshot(JSON.parse(await file.text()));
    loaded.value=await db.write(w);
    await refresh();
  });
}
function branch() {
  if(!source.value)return;
  void perform(async()=>{
    const w=classicBranch(props.pack,source.value!);
    loaded.value=await db.write(w);
    await refresh();
  });
}
function restoreBook(title:string){
  if(!confirm('恢复「'+title+'」上一版规则书？当前版本会成为备份。'))return;
  void perform(async()=>{await db.restoreBook(title);await refresh();message.value='已恢复上一版。点击规则库中的书名即可载入。';});
}
const classicBlock=computed(()=>{
  if(loaded.value?.world.classic) try{assertClassicReady(loaded.value.world);}catch(e){return (e as Error).message;}
  return '';
});
function cross(){
  const state=loaded.value;
  if(!state || !crossing.value) return;
  void perform(async()=>{
    const b=books.value.find(b=>b.title===crossing.value);
    if(!b) throw new Error('找不到目标规则书');
    const dest=createSimulation(b,String(state.world.rng));
    loaded.value=await db.write(transfer(state.world,dest));
    crossing.value=''; await refresh();
  });
}
</script>

<template>
  <main class="sim-hub">
    <header class="hub-heading">
      <div><small>大世书　/　演化世界</small><h1>{{ loaded?.world.rules.title ?? '世界书工坊' }}</h1></div>
      <nav>
        <button v-if="loaded" :disabled="busy" @click="home">时间线与工坊</button>
        <button :disabled="busy" @click="$emit('close')">{{ source ? '返回原存档' : '返回标题页' }}</button>
      </nav>
    </header>
    <p v-if="error" class="error-banner hub-notice" role="alert" @click="error=''">{{ error }}</p>
    <p v-if="message" class="hub-notice" role="status">{{ message }}</p>
    <section v-if="!loaded">
      <div v-if="source" class="card">
        <h2>从「{{ source.worldTitle }}」分出时间线</h2>
        <p>复制人物、资产、剧情阶段与未决事项。分支与原存档分别保存，可返回原档继续。</p>
        <button class="jade" :disabled="busy" @click="branch">从当前进度创建分支</button>
        <small>当前阶段　{{source.phase}} {{source.pendingRoll?' · 有待决检定':''}}</small>
      </div>
      <div class="card timelines">
        <div class="hub-row"><h2>我的时间线</h2>
          <button :disabled="busy" @click="($refs.importer as HTMLInputElement).click()">导入时间线</button>
          <input ref="importer" hidden type="file" accept=".json" @change="importRun" />
        </div>
        <small v-if="!runs.length">每次开局都会建立独立时间线。行动自动保存，可恢复上一步。</small>
        <div v-else class="hub-row">
          <template v-for="r in runs" :key="r.id">
            <button :disabled="busy" @click="choose(r.id)">继续 {{ r.title }} <small>· {{ r.id.slice(-5) }}</small></button>
            <button v-if="unreadable===r.id" :disabled="busy" @click="recover(r)">从备份恢复 {{r.title}}</button>
          </template>
        </div>
      </div>
      <RuleEditor :pack="pack" :books="books" :busy="busy" @save="saveBook" @restore="restoreBook" @start="show" @export="exportJson"/>
    </section>
    <template v-else>
      <div v-if="meter" class="hub-notice hub-row" role="status">
        {{meter}} <button @click="pause=true" :disabled="pause">{{pause?'本批后暂停':'保存并暂停'}}</button>
        <button v-if="stop" @click="stop()">停止当前批次</button>
      </div>
      <SimPlay :world="loaded.world" :classic-block="classicBlock" :busy="busy" :inert="busy" @update="update" @advance="advance"/>
      <section class="card">
        <div class="hub-row">
          <strong>时间线 {{ loaded.edition.id.slice(-5) }}</strong>
          <details><summary>设备预算</summary>
            <label>每批步数 <input type="number" min="1" max="10000" v-model.number="budget.steps" :disabled="busy"/></label>
            <label>每批日数 <input type="number" min="1" max="100000" v-model.number="budget.days" :disabled="busy"/></label>
            <small>影响保存检查点的频率。总步数和时长不受单批限制。</small>
          </details>
          <small>{{busy?'处理中…':'已自动保存'}}</small>
          <button :disabled="busy" @click="update(w=>w,false,true)">恢复上一步</button>
          <button v-if="enabled(loaded.world,'parallel')" :disabled="busy" @click="update(w=>w,true)">另存平行分支</button>
          <button @click="exportJson(loaded.world.rules.title+'-时间线',loaded.world)">导出时间线</button>
          <button @click="exportJson(loaded.world.rules.title,loaded.world.rules)">导出规则书</button>
        </div>
        <div v-if="enabled(loaded.world,'crossing')" class="hub-row">
          <select v-model="crossing" aria-label="跨界目的地">
            <option value="">目标规则书</option>
            <option v-for="b in books.filter(b=>b.features.includes('crossing'))" :key="b.title">{{ b.title }}</option>
          </select>
          <button :disabled="busy||!crossing" @click="cross">跨界并创建时间线</button>
          <small>目标需先在工坊保存并启用跨世界。由当地首个个体承接相容知识与部分技能。</small>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
.sim-hub { max-width:1080px; padding:1.5rem clamp(.8rem,3vw,2.3rem) 5rem; margin:auto; overflow-wrap:anywhere }
.hub-heading,.hub-row,nav{display:flex;align-items:center;flex-wrap:wrap;gap:.55rem}
.hub-heading{justify-content:space-between;margin-bottom:1rem;border-bottom:1px solid var(--border-strong);padding-bottom:.8rem}
.hub-heading small{letter-spacing:.18em;color:var(--jade);font-weight:600}
.sim-hub :deep(h1),.sim-hub :deep(h2),.sim-hub :deep(h3){margin:.18rem 0}
.sim-hub :deep(h1){font-size:1.85rem;line-height:1.3}
.sim-hub :deep(h2){font-size:1.2rem}
.sim-hub :deep(h3){font-size:1.06rem}
.sim-hub :deep(.card){margin-bottom:.85rem;padding:clamp(.8rem,2vw,1.25rem);min-width:0}
.sim-hub :deep(small){color:var(--ink-secondary)}
.sim-hub :deep(summary){cursor:pointer;font-weight:600}
.sim-hub :deep(select),.sim-hub :deep(input){max-width:100%;min-width:0}
.hub-row+.hub-row{margin-top:.6rem}
.hub-notice{position:sticky;top:.5rem;z-index:10;padding:.6rem 1rem;border:1px solid var(--border);background:var(--bg-highlight);border-radius:8px}
.error-banner.hub-notice{color:var(--crimson);background:var(--error-bg)}
</style>
