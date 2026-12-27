<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRaw, watch } from 'vue';
import type { World } from '@/sim/model';
import type { GameCommand } from '@/types/scene';
import { classicChoices, classicStep, classicView, leaveClassic } from './classicController';

const props=defineProps<{world:World}>();
const emit=defineEmits<{update:[fn:(w:World)=>World]}>();
const branch=computed(()=>props.world.classic);
const view=computed(()=>{
  try {
    const scene=classicView(props.world);
    return {scene, choices:classicChoices(props.world,scene), error:''};
  } catch (e) {
    return {scene:undefined, choices:[], error:(e as Error).message};
  }
});
const save=computed(()=>branch.value?.save);
const hero=computed(()=>save.value?.characters[save.value.activeCharacterId]);
const roll=computed(()=>save.value?.pendingRoll);
const running=ref(false);
const feedback=ref('');
const blocked=computed(()=>running.value||props.world.queue?.status==='running'||!!props.world.journey);
let worker:Worker|undefined;
function stop(text='') {
  worker?.terminate();
  worker=undefined;
  running.value=false;
  feedback.value=text;
}
onBeforeUnmount(()=>stop());
watch(()=>props.world,()=>stop());
function act(command:GameCommand) {
  if (blocked.value) return;
  const revision=branch.value!.revision;
  if (!['INFANCY_SKIP','CHOOSE_REINCARNATE','START_PASSING_YEARS','INFANCY_CHOOSE_DOMAIN'].includes(command.type)
    && !(command.type==='RESOLVE_PENDING_ROLL' && roll.value?.purpose==='infancy')) {
    emit('update',w=>classicStep(w,command,revision));
    return;
  }
  const source=toRaw(props.world);
  running.value=true;
  feedback.value='正在推演这段岁月…';
  try {
    const job=worker=new Worker(new URL('./classic.worker.ts',import.meta.url),{type:'module'});
    job.onerror=()=>stop('未能推演，保留原进度。');
    job.onmessage=({data})=>{
      if (job!==worker) return;
      stop(data.error??'');
      if (!data.error) emit('update',w=>{
        if (toRaw(w)!==source || w.classic?.revision!==revision) throw new Error('进度已变化，请重新选择。');
        return data.next;
      });
    };
    job.postMessage({world:source,command:toRaw(command),revision});
  } catch(e) { stop((e as Error).message); }
}
function detach(){
  if (confirm('这条时间线将不再保留经典故事及待决选择。可先导出时间线备份，原槽位不受影响。确定继续吗？')) {
    emit('update',leaveClassic);
  }
}
</script>

<template>
  <section v-if="branch && save" class="card classic">
    <header>
      <h2>经典故事</h2>
      <small>{{branch.pack.name}} · 第 {{ save.generation }} 世 · {{save.year}} 年第 {{save.dayOfYear}} 日</small>
    </header>
    <template v-if="view.scene && hero">
      <div class="meta">
        <strong>{{ hero.name }} · {{view.scene.locationName}}</strong>
        <span>健康 {{hero.hp}} / {{hero.maxHp}}</span>
        <span>命运点 {{hero.fatePoints}}</span>
        <span>{{hero.money}} {{branch.pack.styleGuide.currencyUnit}}</span>
        <span>声望 {{hero.reputation}}</span>
      </div>
      <h3>{{view.scene.heading}}</h3>
      <p>{{view.scene.narration}}</p>
      <p v-if="hero.wish && !hero.wish.completed" class="wish">心愿 · {{hero.wish.title}}　{{hero.wish.description}}</p>
      <p v-if="save.combatState" class="notice">第 {{save.combatState.round}} 回合　{{save.combatState.enemyName}} · 健康 {{save.combatState.enemyHp}} / {{save.combatState.enemyMaxHp}}</p>
      <p v-if="save.deathSettlementState" class="notice">{{save.deathSettlementState.cause}} · 可选择接替者或新生。</p>
      <p v-if="save.passingYearsState">{{save.passingYearsState.summaryLines.join('、')}}</p>
      <ul v-if="view.scene.activeQuestsSummary?.length">
        <li v-for="q of view.scene.activeQuestsSummary" :key="q.id">
          {{q.isTracked?'追踪中 · ':''}}{{q.title}} · {{q.isHere?'已在委托地':q.targetLocationName}}
        </li>
      </ul>
      <div v-if="roll" class="notice" role="status">
        <strong>待决 · {{roll.label}}</strong>
        <p>掷出 {{roll.rawD20}}，修正 {{roll.modifier}}，合计 {{roll.total}} / 难度 {{roll.dc}}</p>
        <p>{{roll.preview[roll.tier]}}</p>
      </div>
      <div v-if="feedback" class="notice" role="status">
        {{feedback}}
        <button v-if="running" @click="stop('已取消推演，保留原进度。')">取消推演</button>
      </div>
      <p v-if="blocked && !running" class="notice">请先暂停或取消排队行动，并完成在途行程。</p>
      <div class="choices">
        <button v-for="(opt,i) in view.choices" :key="i" :disabled="blocked" :class="{jade:i===0}"
          @click="act(opt.command)">{{opt.label}}</button>
      </div>
      <details v-if="save.narrativeLog.length">
        <summary>查看经典故事近况</summary>
        <p v-for="e in save.narrativeLog.slice(-8)" :key="e.id">{{e.text}}</p>
      </details>
    </template>
    <p v-else role="alert" class="notice">暂时无法衔接。{{view.error}} 可恢复上一步，或导出时间线保留当前记录。</p>
    <details>
      <summary>分支同步与退出</summary>
      <p>经典剧情只在此处理。两个面板共享同一段时间、地点、钱财和可对应的物品与人际关系。模拟中新造的物品没有原故事中的身份。原槽位保持不变。</p>
      <p>归隐、接替和投胎请在这里完成。另用模拟交接会暂停经典故事。退出后将只按模拟规则继续，建议先导出时间线。</p>
      <button :disabled="blocked" @click="detach">结束经典衔接</button>
    </details>
  </section>
</template>

<style scoped>
.classic{min-width:0;overflow-wrap:anywhere;color:var(--ink-primary);font-size:var(--reading-font-size)}
header,.meta,.choices{display:flex;align-items:center;flex-wrap:wrap;gap:.45rem .8rem}
header{justify-content:space-between;padding-bottom:.65rem;border-bottom:1px solid var(--border)}
h2,h3{margin:0;font-family:var(--font-serif)}
h2{font-size:1.24rem}h3{font-size:1.07rem}
.meta,small,summary{color:var(--ink-secondary);font-size:.85rem}
.meta,.choices,details,p{margin:.65rem 0}
p{white-space:pre-line;line-height:var(--reading-line-height)}
.wish,.meta strong{color:var(--jade)}
.notice{border-left:3px solid var(--gold);padding:.45rem .75rem;background:var(--bg-panel)}
.choices button{padding:.38rem .7rem;font-size:.9rem;max-width:100%;white-space:normal}
summary{cursor:pointer}ul{padding-inline-start:1.3rem}
@media(max-width:560px){.choices button{flex:1 1 9rem}.classic{padding:.85rem}}
</style>
