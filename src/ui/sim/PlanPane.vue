<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type { Intent, World } from '@/sim/model';
import { parseActions } from '@/sim/actions';
import { cancelQueue, editQueue, goalPlan, label, previewPlan, type WorkerRequest } from '@/sim/queue';

const props=defineProps<{world:World;busy:boolean;line:string}>();
const emit=defineEmits<{advance:[r:WorkerRequest];update:[fn:(w:World)=>World]}>();
const queue=computed(()=>props.world.queue);
const error=ref(''),revision=ref(''),limit=ref(20);
const draft=shallowRef<{plan:ReturnType<typeof previewPlan>;intents:Intent[]}>();
function preview(goal?:string){
  error.value='';draft.value=undefined;
  try{
    const intents=goal?goalPlan(props.world,goal):parseActions(props.world,props.line);
    draft.value={plan:previewPlan(props.world,intents),intents};
  }catch(e){error.value=(e as Error).message;}
}
function change(){
  try{
    const intents=parseActions(props.world,revision.value);
    emit('update',w=>editQueue(w,intents));
  }catch(e){error.value=(e as Error).message;}
}
function execute(){
  if(draft.value)emit('advance',{type:'start',intents:draft.value.intents});
}
watch(()=>props.world,()=>{draft.value=undefined;error.value='';revision.value='';limit.value=20;});
watch(()=>props.line,()=>{draft.value=undefined;error.value='';});
defineExpose({preview});
</script>
<template>
  <div v-if="draft||queue||error" class="plan">
    <p v-if="error" role="alert">{{error}}</p>
    <template v-if="queue">
      <p v-if="world.suspended">正在介入事件。完成或取消本段行动后，回到原先中断的计划。</p>
      <strong>计划 · 已完成 {{queue.cursor}} / {{queue.steps.length}} 步</strong>
      <span v-if="queue.flight">　当前步骤已开始，剩余 {{queue.flight.left}} 小时</span>
      <p v-if="queue.reason">{{queue.reason}}</p>
      <p>下一步　{{label(queue.steps[queue.cursor])}}</p>
      <button v-if="!world.paused" class="jade" :disabled="busy" @click="emit('advance',{type:'continue'})">继续计划</button>
      <button :disabled="busy" @click="emit('update',cancelQueue)">取消余下计划</button>
      <details><summary>查看和修改余下步骤</summary>
        <div class="scroll"><p v-for="(step,i) in queue.steps.slice(queue.cursor,queue.cursor+limit)" :key="i">{{queue.cursor+i+1}}　{{label(step)}}</p></div>
        <button v-if="queue.cursor+limit<queue.steps.length" @click="limit+=50">查看更多步骤</button>
        <small>替换还未开始的步骤。已完成的结果与已支付的代价保留。</small>
        <textarea v-model="revision" aria-label="余下步骤" placeholder="输入新的后续行动"/>
        <button :disabled="!revision.trim()" @click="change">保存修改</button>
      </details>
    </template>
    <template v-if="draft">
      <strong>行动预览 · {{draft.plan.steps.length}} 步 · 预计 {{draft.plan.hours}} 小时</strong>
      <div class="scroll">
        <div v-for="s in draft.plan.steps.slice(0,limit)" :key="s.index" class="step">
          <span>{{s.index+1}}　{{s.title}}　{{s.hours}} 小时</span>
          <small v-if="s.route.length">途经 {{s.route.join(' → ')}}</small>
          <small v-for="(cost,k) in s.cost" :key="k">消耗 {{k}} × {{cost}}</small>
          <small v-if="s.warning">{{s.warning}}</small>
        </div>
      </div>
      <button v-if="draft.plan.steps.length>limit" @click="limit+=50">查看更多步骤</button>
      <small>按当前条件估计，实际消耗、路线和风险会随世界变化。未满足的前置条件会使计划暂停。</small>
      <button class="jade" :disabled="busy" @click="execute">执行预览的行动</button>
      <button @click="draft=undefined">关闭预览</button>
    </template>
  </div>
</template>
<style scoped>
.plan{margin:.65rem 0;border:1px solid var(--border);border-radius:var(--radius);padding:.85rem;background:var(--bg-panel)}
.step{display:flex;flex-wrap:wrap;gap:.6rem;align-items:baseline;border-bottom:1px solid var(--border);padding:.3rem 0}
button,details{margin:.4rem .4rem 0 0}.scroll{max-height:16rem;overflow:auto}
p{margin:.3rem 0}small,textarea{display:block}textarea{width:100%}
[role=alert]{color:var(--crimson)}
</style>
