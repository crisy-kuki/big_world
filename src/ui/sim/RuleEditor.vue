<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import MechanismEditor from './MechanismEditor.vue';
import LifeEditor, { lifeReadiness } from './LifeEditor.vue';
import { upgradeBook, renameDefinition } from '@/sim/versions';
import { checkFileBytes, estimatedCells } from '@/sim/limits';
import { classicBook } from '@/data/classicSimulation';
import { BUILTIN_ERA_LIST } from '@/data/eraRegistry';
import type { EraPack } from '@/types/era';
import { features, startingEvents, type Feature, type RuleBook, type World } from '@/sim/model';
import { emptyBook, fromOutline, moduleNames, outline, verbNames } from '@/sim/author';
import { createSimulation } from '@/sim/start';
import { parseBook } from '@/sim/rules';
import { coauthor } from '@/ai/simulation';
import { useGameStore } from '@/ui/store/useGameStore';

const props=defineProps<{pack:EraPack; books:RuleBook[]; busy:boolean}>();
const emit=defineEmits<{start:[w:World];save:[b:RuleBook];export:[name:string,value:unknown];restore:[title:string]}>();
const store=useGameStore();
const text=ref(''), note=ref(''), problem=ref(''), actor=ref(''), seed=ref(String(Date.now()));
const busyAi=ref(false), editor=ref(false);
const baseRef=ref(''), replacement=ref(''), findRef=ref('');
const pending=shallowRef<Awaited<ReturnType<typeof coauthor>>>();
const revert=shallowRef<RuleBook>();
const abort=shallowRef<AbortController>();
onBeforeUnmount(()=>abort.value?.abort());
const raw=ref(JSON.stringify(props.pack.simulation??emptyBook(),null,2));
const validation=computed(()=>{
  try {return {book:parseBook(JSON.parse(raw.value)),issue:''};}
  catch(e){return {book:undefined,issue:(e as Error).message};}
});
const preview=computed(()=>validation.value.book);
const refs=computed(()=>Object.entries(preview.value?.refs??{}).filter(([id,n])=>(id+' '+n).includes(findRef.value)));
function rename(){
  if(!preview.value)return;
  attempt(()=>{const old=preview.value!;set(renameDefinition(old,baseRef.value,replacement.value));revert.value=old;replacement.value='';});
}
function undo(){if(revert.value){set(revert.value);revert.value=undefined;}}
function accept(){
  if(!pending.value)return;
  const {book,previous}=pending.value;
  set(book);revert.value=previous;
}
function set(b:RuleBook){
  raw.value=JSON.stringify(parseBook(b),null,2);
  pending.value=undefined;revert.value=undefined;
  actor.value='';problem.value='';note.value='';
}
function attempt(fn:()=>void){problem.value=''; note.value='';try{fn();}catch(e){problem.value=(e as Error).message;}}
function fromPack(pack:EraPack){attempt(()=>set(pack.simulation??classicBook(pack)));}
function toggle(f:Feature) {
  const b=preview.value;if(!b) return;
  const list=b.features.includes(f)?b.features.filter(item=>item!==f):[...b.features,f];
  attempt(()=>set({...b,features:list}));
}
function putTitle(e:Event) {
  if(preview.value) attempt(()=>set({...preview.value!,title:(e.target as HTMLInputElement).value}));
}
function start(){
  attempt(()=>emit('start',createSimulation(preview.value,seed.value,actor.value||undefined)));
}
async function upload(e:Event) {
  const input=e.target as HTMLInputElement;
  const file=input.files?.[0];input.value='';if(!file)return;
  try { checkFileBytes(file.size);const draft=JSON.parse(await file.text());set(draft.simulation??draft); }
  catch(e){problem.value=(e as Error).message;}
}
async function generate(){
  if(!preview.value)return;
  busyAi.value=true;problem.value='';note.value='';pending.value=undefined;
  const before=raw.value, controller=new AbortController();
  abort.value=controller;
  try {
    const result=await coauthor(store.aiConfig.value,preview.value,text.value,controller.signal);
    if(controller.signal.aborted)return;
    if(raw.value!==before)throw new Error('等待模型期间草案已改变，未覆盖当前修改。');
    pending.value=result;
    note.value=result.unsupported.length?'未落实或已降级 · '+result.unsupported.join('、'):'候选规则已经校验。';
  }catch(e){problem.value=(e as Error).message;}
  finally {busyAi.value=false;abort.value=undefined;}
}
const readiness=computed(()=>{
  const b=preview.value;if(!b)return [];
  const missing:Partial<Record<Feature,boolean>>={
    learning:!b.skills.length&&!b.technology.length,production:!b.recipes.length&&!b.sites.some(s=>Object.keys(s.supply).length),
    exchange:!b.resources.length&&!b.items.length,innovation:!b.technology.length,
    ...lifeReadiness(b),
    messaging:!b.roads.length,
  };
  return b.features.filter(f=>missing[f]).map(f=>moduleNames[f]);
});
</script>

<template>
  <div class="workspace">
    <section class="card rules-edit">
      <h2>选择规则来源</h2>
      <div class="flow">
        <button @click="set(emptyBook())">空白规则</button>
        <button v-for="p of BUILTIN_ERA_LIST" :key="p.id" @click="fromPack(p.loader())">{{ p.name }}</button>
        <button class="gold" @click="fromPack(pack)">载入当前世界包</button>
        <button @click="($refs.input as HTMLInputElement).click()">导入规则书</button>
        <input ref="input" hidden type="file" accept=".json" @change="upload"/>
      </div>
      <div v-if="books.length" class="flow"><strong>规则库</strong>
        <span v-for="b in books" :key="b.title">
          <button @click="set(b)">{{ b.title }}</button>
          <button :disabled="busy" @click="emit('restore',b.title)">恢复上一版</button>
        </span>
      </div>
      <hr/>
      <label for="idea"><strong>描述你的世界</strong></label>
      <textarea id="idea" v-model="text" rows="4" placeholder="用自然语言与 AI 共创，或按下方格式离线生成。"/>
      <small>离线支持{{ outline }} 例如「地点：A、B」和「个体：A1、B1」。可另写描述、属性、物品、技术、身份、货币、寿命、制度、地形。生成后可编辑初始数值和配方。</small>
      <div class="flow">
        <button :disabled="!text.trim()||busyAi" @click="attempt(()=>set(fromOutline(text)))">离线生成草案</button>
        <button :disabled="!store.aiReady.value||!text.trim()||!preview||busyAi" @click="generate">{{busyAi?'正在共创…':'AI 共创当前规则'}}</button>
      </div>
      <small v-if="!store.aiReady.value">可在标题页设置模型。离线方式无需连接。</small>
      <button v-if="busyAi" @click="abort?.abort()">取消共创</button>
      <div v-if="note" class="note">{{ note }}</div>
      <section v-if="pending" class="changes">
        <h3>待确认修改</h3>
        <details v-for="c in pending.changes" :key="c.field"><summary>{{c.field}}</summary>
          <pre>{{JSON.stringify(c.before,null,2)}}</pre><p>修改为</p><pre>{{JSON.stringify(c.after,null,2)}}</pre>
        </details>
        <button class="jade" :disabled="!pending.changes.length" @click="accept">确认应用修改</button>
        <button @click="pending=undefined">放弃修改</button>
      </section>
      <button v-if="revert" @click="undo">撤销本次修改</button>
      <hr/>
      <h3>规则模块</h3>
      <div class="gates">
        <label v-for="f in features" :key="f"><input type="checkbox" :checked="preview?.features.includes(f)" :disabled="!preview" @change="toggle(f)"/> {{ moduleNames[f] }}</label>
      </div>
      <small>未启用的规则不参与模拟。地形、路径、能力消耗与限制按下方数据执行。</small>
      <template v-if="preview">
        <details>
          <summary>版本与稳定引用 · v{{preview.version}}</summary>
          <p>约 {{estimatedCells(preview).toLocaleString()}} 个初始字段。每次模拟创建独立规则副本。</p>
          <button v-if="preview.version===1" @click="set(upgradeBook(preview))">升级为 v2 副本</button>
          <form v-else class="flow" @submit.prevent="rename">
            <input v-model="findRef" placeholder="筛选名称或编号" aria-label="筛选引用"/>
            <select v-model="baseRef" aria-label="稳定引用">
              <option value="">选择要更名的定义</option>
              <option v-for="[id,n] of refs" :key="id" :value="id">{{id}} · {{n}}</option>
            </select>
            <input v-model="replacement" aria-label="新名称" placeholder="新名称" required maxlength="64"/>
            <button :disabled="!baseRef">同步更名</button>
          </form>
          <small>编号在更名与重新排序后保留。修改世界书不会改写正在运行的时间线。</small>
        </details>
        <LifeEditor :book="preview" @change="b=>{const previous=preview;set(b);revert=previous}"/>
        <MechanismEditor :book="preview" @change="b=>{const previous=preview;set(b);revert=previous}"/>
      </template>
      <details :open="editor" @toggle="editor=($event.target as HTMLDetailsElement).open">
        <summary>编辑全部规则 · JSON</summary>
        <p><small>使用名称引用其他条目。能力可限定物种、技术和消耗，限制条目可按地点及身份豁免。周期长度由 calendar 定义。禁用模块时请同步清理相关引用。</small></p>
        <textarea v-model="raw" @input="pending=undefined" class="json" spellcheck="false" rows="18" aria-label="规则 JSON"/>
        <button :disabled="!preview" @click="preview&&set(preview)">整理格式</button>
        <details><summary>可用的限制动词</summary><small v-for="(v,k) in verbNames" :key="k">{{k}} {{v}}　</small></details>
      </details>
      <p v-if="problem||validation.issue" role="alert">{{ problem||validation.issue }}</p>
    </section>
    <aside v-if="preview" class="card preview">
      <div class="mark">规则预览　·　校验通过</div>
      <input aria-label="规则书名称" class="title" :value="preview.title" @change="putTitle"/>
      <p v-if="preview.description">{{ preview.description }}</p>
      <div class="measures">
        <span>{{preview.sites.length}} {{preview.terms.site}}</span>
        <span>{{preview.actors.length}} {{preview.terms.actor}}</span>
        <span>{{preview.species.length}} 物种</span>
        <span>{{startingEvents(preview).length}} 起始事件</span>
      </div>
      <p>{{preview.terms.cycle}} · {{preview.calendar.monthsPerYear}} 月，每月 {{preview.calendar.daysPerMonth}} 日，每日 {{preview.calendar.hoursPerDay}} 小时</p>
      <small v-if="readiness.length" class="warn">缺少配套条件，以下模块可能不会触发　{{readiness.join('、')}}</small>
      <details><summary>地图与可用规则</summary>
        <p v-for="s of preview.sites" :key="s.name">{{s.name}} · {{s.terrain}} · {{s.institution}}</p>
        <p v-for="r of preview.roads" :key="r.from+r.to">{{r.from}} ↔ {{r.to}} · {{r.hours}} 小时</p>
        <p v-for="a of preview.species" :key="a.name">{{a.name}}　{{a.abilities.join('、')}}</p>
        <p v-for="l of preview.laws" :key="l.verb+l.reason">{{l.site}} {{l.institution}} {{verbNames[l.verb]}} · {{l.reason}}</p>
        <p v-if="preview.roles.length">身份　{{preview.roles.map(r=>r.name).join('、')}}</p>
        <p v-if="preview.technology.length">技术　{{preview.technology.join('、')}}</p>
        <p v-for="t of startingEvents(preview)" :key="t.title">{{t.title}} · {{t.days}} 日</p>
      </details>
      <hr/>
      <label>开始身份<select v-model="actor"><option value="">默认 · {{preview.actors[0].name}}</option>
        <option v-for="a in preview.actors" :key="a.name" :value="a.name">{{a.name}} · {{a.species}} · {{a.site}}</option>
      </select></label>
      <label>随机种子<input v-model="seed"/></label>
      <button class="primary start" :disabled="busy||busyAi" @click="start">进入演化世界</button>
      <div class="flow">
        <button :disabled="busy" @click="emit('save',preview)">保存规则书</button>
        <button @click="emit('export',preview.title,preview)">导出规则书</button>
        <button @click="emit('export',pack.name+'-组合包',{...pack,simulation:preview})">导出组合包</button>
      </div>
      <small>组合包将规则附在当前世界包中，原剧情仍可单独游玩。</small>
    </aside>
  </div>
</template>

<style scoped>
.workspace{display:grid;grid-template-columns:1.4fr 1fr;align-items:start;gap:1rem}
.flow,.measures{display:flex;flex-wrap:wrap;gap:.45rem;margin:.65rem 0}
textarea,.preview input,.preview select{display:block;width:100%;margin:.35rem 0 .6rem;line-height:1.5}
textarea{resize:vertical}
.changes pre{max-height:12rem;overflow:auto;white-space:pre-wrap;background:var(--bg-panel);padding:.5rem}
.json{font: .8rem/1.5 monospace;white-space:pre;overflow:auto}
.mark{font-size:.78rem;color:var(--jade);letter-spacing:.13em;font-weight:600}
.title{font:700 1.25rem var(--font-serif);background:transparent;border:0;border-radius:0;border-bottom:1px solid var(--border);padding-left:0}
.gates{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:.4rem;font-size:.9rem;margin:.65rem 0}
.gates input{accent-color:var(--jade)}
.measures span{flex:1 1 40%;background:var(--bg-panel);padding:.45rem;border-radius:5px;text-align:center}
.start{width:100%;padding:.65rem;margin-top:.45rem}
hr{border:none;border-top:1px solid var(--border);margin:1.1rem 0}
details{margin:.75rem 0}
[role=alert],.warn,.note{color:var(--crimson)}
.preview{position:sticky;top:.7rem}
@media(max-width:760px){.workspace{display:flex;flex-direction:column;gap:0}.workspace>*{width:100%}.preview{position:static}}
</style>
