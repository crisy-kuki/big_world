<script setup lang="ts">
import {computed,ref,watch} from 'vue';
import type { RuleBook } from '@/sim/model';
import type { Mechanism } from '@/sim/mechanismSchema';
import { parseBook } from '@/sim/rules';
import { trialMechanism } from '@/sim/mechanismTrial';

const props=defineProps<{book:RuleBook}>();
const emit=defineEmits<{change:[book:RuleBook]}>();
const data=ref(''),index=ref(-1),actor=ref(''),target=ref(''),test=ref(''),problem=ref(''),amount=ref(1);
const all=computed(()=>props.book.mechanisms??[]);
const here=computed(()=>props.book.actors.find(a=>a.name===actor.value));
const others=computed(()=>props.book.actors.filter(a=>a.name!==actor.value&&a.site===here.value?.site));
const draft=computed(()=>{
  try{return JSON.parse(data.value) as Mechanism;}catch{return undefined;}
});
const base=():Mechanism=>({name:'新机制',enabled:false,trigger:'manual',hours:1,
  effects:[{kind:'status',key:'已参与',hours:2}]});
function set(raw:Mechanism){data.value=JSON.stringify(raw,null,2);}
function select(i:number) {index.value=i;set(all.value[i]??base());}
watch(()=>props.book,()=>{
  actor.value=props.book.actors[0]?.name??'';
  select(all.value.length?0:-1);
},{immediate:true});
watch(others,list=>{target.value=list[0]?.name??'';},{immediate:true});
watch([data,actor,target,amount],()=>{test.value='';problem.value='';});
function example(){
  index.value=-1;
  const partner=others.value.find(a=>a.knowledge.some(k=>!here.value?.knowledge.includes(k)))??others.value[0];
  target.value=partner?.name??'';
  const key=partner?.knowledge.find(k=>!here.value?.knowledge.includes(k))??partner?.knowledge[0]??props.book.technology[0];
  if(!key){problem.value='请先在技术中定义可传递的知识。';return;}
  set({name:'传递记忆',enabled:false,aliases:['共忆'],target:true,consent:0,trigger:'manual',hours:1,cooldown:4,
    effects:[{kind:'transfer',key}]});
}
function scheduled(){
  index.value=-1;
  set({name:'周期记录',enabled:false,trigger:'month',scope:'player',when:{all:[{kind:'site',key:here.value!.site}]},
    effects:[{kind:'memory',text:'在此地度过一次周期变化。'},{kind:'status',key:'已记录',hours:4}]});
}
function patch(changes:Partial<Mechanism>){if(draft.value)set({...draft.value,...changes});}
function check(remove=false){
  const list:unknown[]=[...all.value];
  if(remove)list.splice(index.value,1);
  else list.splice(index.value<0?list.length:index.value,index.value<0?0:1,JSON.parse(data.value));
  return parseBook({...props.book,mechanisms:list});
}
function apply(mode:'preview'|'write'|'remove'){
  test.value='';problem.value='';
  try{
    const b=check(mode==='remove');
    const entry=b.mechanisms![index.value<0?b.mechanisms!.length-1:index.value];
    if(mode==='preview'){test.value=trialMechanism(b,entry,actor.value,target.value,amount.value);return;}
    const note=mode==='remove'?'从规则书删除所选机制？':'确认'+(entry.enabled?'启用':'停用')+'「'+entry.name+'」并更新规则书？';
    if(confirm(note+' 已开始的时间线不变。'))emit('change',b);
  }catch(e){problem.value=(e as Error).message;}
}
</script>

<template>
  <details class="mech">
    <summary>自定义机制 · {{all.length}} 项</summary>
    <p>按事件或命令运行。试运行使用独立开局，暂时启用所选机制，预览一次触发的结果。</p>
    <div class="row">
      <select aria-label="选择机制" :value="index" @change="select(Number(($event.target as HTMLSelectElement).value))">
        <option value="-1">新机制</option>
        <option v-for="(m,i) in all" :key="m.name" :value="i">{{m.name}} · {{m.enabled?'启用':'停用'}}</option>
      </select>
      <button type="button" @click="select(-1)">新建操作</button>
      <button type="button" @click="example">授权记忆转移示例</button>
      <button type="button" @click="scheduled">自动触发示例</button>
    </div>
    <div class="row" v-if="draft">
      <label>机制名 <input :value="draft.name" @change="patch({name:($event.target as HTMLInputElement).value})"></label>
      <label><input type="checkbox" :checked="draft.enabled" @change="patch({enabled:($event.target as HTMLInputElement).checked})"> 启用此机制</label>
    </div>
    <textarea aria-label="机制定义" v-model="data" spellcheck="false" rows="12"></textarea>
    <details>
      <summary>字段和执行规则</summary>
      <p>trigger 可选 manual、action、arrival、event、resolved、day、month、year、handover。scope 可选 actor、player、local、each。when 里的 all、any、not 分别要求全部、任一、均不满足。可按 verb、event、success、feature 过滤行动、事件标题、成败或模块。</p>
      <p>手动命令为「名称 对象 倍率」。aliases 是别名数组，target 开启对象参数，maxAmount 设置倍率上限。consent 指对方所需好感，执行前先输入「请求授权 名称 对象」，一次有效。</p>
      <p>cost 以物资名和数量组成，hours、cooldown 和状态持续时间按小时计算。check 以 skill 或 attribute 加掷骰对比 dc，成功执行 effects，失败执行 failure，均会消耗成本。</p>
      <p>启用环境与迁移后，可用 route 指定 from、to 和 closed，封闭或重开一条现有道路。手动操作须在道路一端。</p>
      <p>效果可用 asset、stock、attribute、skill、bond、reputation、pressure、condition 增减 delta，或采用 knowledge、role、status、memory、transfer、institution、event。key 指世界书定义项，who 选 actor 或 target。后续事件填写 title、days，可用 delay 延后。以事件触发后续事件时，须写明 when.event，禁止循环触发和脚本。</p>
    </details>
    <div class="row">
      <label>试运行对象 <select v-model="actor"><option v-for="a in book.actors" :key="a.name">{{a.name}}</option></select></label>
      <label v-if="draft?.target">参与者 <select v-model="target"><option v-for="a in others" :key="a.name">{{a.name}}</option></select></label>
      <label v-if="draft?.maxAmount">倍率 <input type="number" min="1" :max="draft.maxAmount" v-model.number="amount"></label>
    </div>
    <div class="row">
      <button type="button" @click="apply('preview')">校验并试运行</button>
      <button type="button" class="jade" @click="apply('write')">确认应用机制</button>
      <button type="button" v-if="index>=0" @click="apply('remove')">删除这项机制</button>
    </div>
    <p v-if="problem" class="error-banner" role="alert">{{problem}}</p>
    <pre v-if="test" role="status">{{test}}</pre>
  </details>
</template>
<style scoped>
.mech {margin:.8rem 0;padding:.7rem 1rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg-card);overflow-wrap:anywhere}
summary {cursor:pointer;font-weight:600}
.row {display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;margin:.8rem 0}
p,.row {font-size:.88rem;color:var(--ink-secondary)}
input,select,button,label {max-width:100%;min-width:0}
textarea,pre {width:100%;white-space:pre-wrap;font: .86rem/1.6 ui-monospace,monospace;overflow-wrap:anywhere}
pre {background:var(--bg-panel);padding:.6rem;max-height:20rem;overflow:auto}
</style>
