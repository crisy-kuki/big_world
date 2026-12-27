import { current, enabled, period, type Intent, type World, type Values } from './model';
import { advance, interrupt } from './play';
import { learningSource, parseActions, performAction, productionPlan, quoted } from './actions';
import { expireMechanisms, triggerMechanisms } from './mechanisms';
import { knownEvents, record } from './history';
import { intentSchema } from './rules';
import { defaultBudget, checkBudget, INPUT_BYTES, SimulationBudgetError, type Budget } from './limits';
import { routeTo } from './routes';
import { verbNames } from './author';

export interface Flight {
  left:number; from:string; to?:string; fact:string; success:boolean; goals:string[];
}
export interface ActionQueue {
  owner:string; steps:Intent[]; cursor:number; status:'running'|'event'|'paused'|'blocked';
  reason?:string; flight?:Flight; quiet?:boolean; elapsed:number;
}
export type PlanRequest={type:'start';intents:Intent[]}|{type:'continue';quiet?:boolean};
export type WorkerRequest=string|boolean|PlanRequest;

export function label(i:Intent) {
  return [i.verb==='wait'?'等待':i.detail==='mechanism'?i.target:verbNames[i.verb],
    i.verb==='wait'?i.amount+' 小时':i.detail==='mechanism'?'':i.target,i.item,i.verb==='wait'?'':i.amount,
    i.verb==='mediate'?i.detail:''].filter(x=>x).join(' ');
}
export function goalPlan(w:World,id:string) {
  const pc=current(w);
  const g=pc.objectives.find(g=>g.id===id);
  if(!g?.verb||g.complete)throw new Error('目标已完成或没有可执行的行动');
  const intents:Intent[]=[];
  const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
  function requireRoom(step:Intent[],count:number) {
    if(bytes(intents)+(bytes(step)-1)*count>INPUT_BYTES)
      throw new Error('自动展开的行动超过 1 MiB 预算。请先用自由行动分批完成一部分，进度会计入目标。');
  }
  const target=g.target??'';
  const person=target&&Object.hasOwn(w.agents,target)&&w.agents[target];
  const visible=person && (person.site===pc.site || person.family.includes(w.player));
  const event=knownEvents(w).find(e=>!e.outcome&&(e.id===target||e.title===target));
  const location=target && (['move','inspect','build'].includes(g.verb)&&Object.hasOwn(w.sites,target)?target:
    ['talk','give','teach','bond'].includes(g.verb)&&visible?person.site:event?.site);
  let at=pc.site;
  function travel(site:string) {
    if(at===site)return;
    routeTo(w,at,site);
    intents.push({verb:'move',target:site});
    at=site;
  }
  if(location)travel(location);
  if(g.verb==='move'&&intents.length)return intents;
  const recipe=g.verb==='produce'?w.rules.recipes.find(r=>r.name===target):undefined;
  const role=w.rules.roles.find(r=>r.name===(g.verb==='adopt'?target:recipe?.role));
  if(role&&!pc.roles.includes(role.name)){
    if(role.skill&&enabled(w,'learning')){
      const count=Math.max(0,Math.ceil(role.level-(pc.skills[role.skill]??0)));
      requireRoom([{verb:'train',target:role.skill}],count);
      for(let i=0;i<count;i++)intents.push({verb:'train',target:role.skill});
    }
    if(recipe)intents.push({verb:'adopt',target:role.name});
  }
  // Opening geography and public knowledge are usable clues. Never query a distant NPC's secrets.
  const skill=recipe?.knowledge??(g.verb==='learn'&&!w.rules.skills.includes(target)?target:undefined);
  if(skill&&!pc.knowledge.includes(skill)){
    if(learningSource(w,skill).reason) {
      const site=w.rules.sites.find(s=>s.name!==at&&s.knowledge.includes(skill));
      if(site)travel(site.name);
    }
    if(recipe)intents.push({verb:'learn',target:skill});
  }
  if(recipe?.terrain && w.sites[at].terrain!==recipe.terrain){
    const site=w.rules.sites.find(s=>s.terrain===recipe.terrain);
    if(site)travel(site.name);
  }
  if(recipe&&w.rules.currency&&enabled(w,'exchange')){
    for(const [item,n] of Object.entries(recipe.inputs)){
      const missing=Math.ceil(n*(g.required-g.progress)-(pc.assets[item]??0));
      if(item!==w.rules.currency&&missing>0)intents.push({verb:'trade',item,amount:missing,detail:'buy'});
    }
  }
  if(g.verb==='wait'||g.verb==='give'||g.verb==='trade'||g.verb==='teach')throw new Error('请用自由行动指定数量、对象或时长');
  const m=g.verb==='use'&&w.rules.mechanisms?.find(m=>m.trigger==='manual'&&m.name===target);
  const cmd=m?quoted(m.name):verbNames[g.verb]+(target?' '+quoted(target):'');
  const parsed=parseActions(w,cmd);
  requireRoom(parsed,g.required-g.progress);
  for(let i=g.progress;i<g.required;i++)intents.push(...parsed);
  return intents;
}

export function previewPlan(world:World,intents:Intent[]) {
  const w=structuredClone(world);
  // A preview never reveals the actual future roll or advances the saved random stream.
  const steps=intents.map((cmd,index)=>{
    const p=current(w);
    const old={...p.assets},cost:Values={};
    let route:string[]=[],hours=0,warning='';
    try {
      if(cmd.verb==='move'){
        const path=routeTo(w,p.site,cmd.target??'');
        route=path.map(e=>e.name);
        hours=path.reduce((sum,e)=>sum+e.hours,0);
        if(path.length)p.site=path.at(-1)!.name;
        warning='途中可能遇变，逐段重算';
      }else{
        w.rng=1972;
        if(cmd.verb==='produce'||(cmd.verb==='use'&&!cmd.detail)){
          const plan=productionPlan(w,cmd);
          Object.assign(cost,plan.inputs);
          if(plan.skill)warning=plan.skill+' 检定 · 难度 '+plan.difficulty+'，失败仍消耗投入';
        }
        if(cmd.detail==='mechanism'){
          const m=w.rules.mechanisms?.find(m=>m.name===cmd.target);
          for(const [k,v] of Object.entries(m?.cost??{}))cost[k]=v*(cmd.amount??1);
          if(m?.check)warning='检定难度 '+m.check.dc+'，失败仍消耗投入';
        }
        const result=performAction(w,cmd);
        hours=result.hours;
        if(!result.success || ['produce','create','use','help','oppose','mediate','profit'].includes(cmd.verb))
          warning||='需在执行时检定或复核条件';
      }
      if(!Number.isSafeInteger(w.hour+hours))throw new Error('预计时间超出可精确表示的整数范围');
      w.hour+=hours;
      expireMechanisms(w);
      for(const [k,before] of Object.entries(old))if(p.assets[k]<before)cost[k]=Math.max(cost[k]??0,before-p.assets[k]);
    }catch(e){warning=(e as Error).message;}
    return {index,title:label(cmd),route,hours,cost,warning};
  });
  return {steps,hours:steps.reduce((n,s)=>n+s.hours,0)};
}

function validated(intents:Intent[]){
  if(!intents.length)throw new Error('请至少输入一项行动');
  return intents.map((i,index)=>{
    const r=intentSchema.safeParse(i);
    if(!r.success)throw new Error('计划第 '+(index+1)+' 步的参数不合法');
    return r.data;
  });
}
function start(w:World,intents:Intent[]):ActionQueue {
  return {owner:w.player,steps:validated(intents),cursor:0,status:'running',elapsed:0};
}
export function editQueue(world:World,intents:Intent[]) {
  const w=structuredClone(world),q=w.queue;
  if(!q)throw new Error('没有可修改的计划');
  // Costs of an in-flight step have already been committed. Replace only unstarted work.
  const offset=q.cursor+(q.flight?1:0);
  q.steps=[...q.steps.slice(0,offset),...validated(intents)];
  q.status=w.paused?'event':'paused';delete q.reason;
  return w;
}
export function committedStep(w:World) {
  const q=w.queue;
  return !!q?.flight && !['wait','move'].includes(q.steps[q.cursor].verb);
}
function restoreInterrupted(w:World) {
  if(!w.suspended)return;
  if(current(w).alive) {
    w.queue=w.suspended.queue;
    w.paused=w.suspended.paused;
  }
  delete w.suspended;
}
export function cancelQueue(world:World) {
  const w=structuredClone(world);
  // Material effects are applied exactly once at begin. Only unstarted work can be discarded.
  if(w.queue && committedStep(w)){
    w.queue.steps.length=w.queue.cursor+1;
    w.queue.status='paused';
    w.queue.reason='已取消后续步骤。当前行动已经生效，请继续完成剩余耗时。';
    return w;
  }
  delete w.queue;delete w.paused;delete w.journey;
  restoreInterrupted(w);
  return w;
}

function begin(w:World,q:ActionQueue,cmd:Intent) {
  const a=current(w);
  let actual=cmd;
  if(cmd.verb==='move'){
    if(a.site===cmd.target){q.cursor++;return;}
    const leg=routeTo(w,a.site,cmd.target??'')[0];
    actual={verb:'move',target:leg.name};
  }
  const start=w.facts.length;
  const outcome=performAction(w,actual);
  if(!Number.isSafeInteger(outcome.hours)||outcome.hours<1)throw new Error('行动时长不合法');
  const triggered=w.facts.slice(start).find(f=>f.incident && (f.personal||f.actor===w.player));
  const e=triggered&&w.events.find(e=>e.id===triggered.incident);
  const fact=record(w,{site:a.site,actor:a.id,text:outcome.text,personal:true,source:triggered?.id});
  const evidence=[actual.target,actual.item,e?.title,e?.id];
  if(cmd.verb==='inspect'||cmd.verb==='build')evidence.push(a.site);
  const goals=a.objectives.filter(g=>!g.complete&&g.verb===cmd.verb && (!g.target||evidence.includes(g.target)) &&
    cmd.detail!=='mechanism:authorize').map(g=>g.id);
  q.flight={from:a.site,to:actual.verb==='move'?actual.target:undefined,left:outcome.hours,fact:fact.id,success:outcome.success,goals};
}
function finish(w:World,q:ActionQueue,flight:Flight,cmd:Intent) {
  const a=current(w);
  delete q.flight;
  const done=cmd.verb!=='move'||cmd.target===a.site;
  if(done)q.cursor++;
  if(flight.success && done) for(const g of a.objectives){
    if(g.complete || !flight.goals.includes(g.id))continue;
    g.progress++;g.evidence.push(flight.fact);
    if(g.progress>=g.required) {
      g.complete=true;
      record(w,{site:a.site,actor:a.id,text:'实现目标「'+g.title+'」。',source:flight.fact});
    }
  }
  triggerMechanisms(w,'action',{actor:a.id,site:a.site,verb:cmd.verb,source:flight.fact,
    target:cmd.item&&w.agents[cmd.item]?cmd.item:cmd.target&&w.agents[cmd.target]?cmd.target:undefined,success:flight.success});
  if(!flight.success){q.status='blocked';q.reason='本步检定失败，已结算消耗。可修改或继续余下行动。';}
}
function advanceQueue(w:World,q:ActionQueue,limit:Budget,afterYear?:(world:World)=>void,interlude=false){
  let left=limit.days*period(w);
  for(let steps=0;steps<limit.steps && left>0 && q.cursor<q.steps.length && q.status==='running';steps++){
    const cmd=q.steps[q.cursor];
    const sensitive=!interlude&&!q.quiet && (cmd.verb==='move'||(cmd.verb==='wait'&&(cmd.amount??0)>=period(w)));
    if(sensitive && !q.flight && interrupt(w,cmd.verb==='wait'?cmd.amount!:1)){q.status='event';break;}
    if(!q.flight){
      try{begin(w,q,cmd);}
      catch(error){
        if(error instanceof SimulationBudgetError || (!q.cursor && !q.elapsed))throw error;
        q.status='blocked';q.reason=(error as Error).message;break;
      }
    }
    const f=q.flight;
    if(!f)continue;
    if(f.to) {
      const stillOpen=w.rules.roads.some(r=>!r.closed&&((r.from===f.from&&r.to===f.to)||(r.from===f.to&&r.to===f.from)));
      if(f.from!==current(w).site || !stillOpen){delete q.flight;delete w.journey;continue;}
      w.journey={to:f.to,end:w.hour+f.left};
    }
    const before=w.hour;
    advance(w,Math.min(left,f.left),sensitive,afterYear);
    const elapsed=w.hour-before;
    q.elapsed+=elapsed;left-=elapsed;f.left-=elapsed;
    if(!current(w).alive){delete w.queue;delete w.journey;delete w.paused;return;}
    if(w.paused&&!interlude){
      w.paused.remaining=f.left;delete w.journey;q.status='event';break;
    }
    if(!f.left) finish(w,q,f,cmd);
  }
  if(q.cursor===q.steps.length) delete w.queue;
}

export function runBatch(world:World,request:PlanRequest,limit=defaultBudget,afterYear?:(world:World)=>void):World {
  checkBudget(limit);
  const w=structuredClone(world);
  if(!current(w).alive)throw new Error('当前生命已结束，请选择延续方式');
  if(request.type==='start'){
    if(w.queue||w.paused) {
      if(!w.paused)throw new Error('已有未完成的计划，请继续、修改或取消。');
      if(request.intents.some(i=>i.verb==='wait'))throw new Error('请先处理眼前的等待或行程');
      w.suspended={queue:w.queue,paused:w.paused};
      delete w.paused;
    }
    w.queue=start(w,request.intents);
  } else {
    if(w.paused){
      const p=w.paused;
      w.ignored.push(p.event);delete w.paused;
      if(!w.queue){
        const q=start(w,[{verb:'wait',amount:p.remaining}]);
        q.flight={from:current(w).site,left:p.remaining,fact:record(w,{actor:w.player,site:current(w).site,text:'接续等待。'}).id,success:true,goals:p.goals??[]};
        w.queue=q;
      }
    }
    if(!w.queue)throw new Error('没有中断的计划');
    w.queue.status='running';delete w.queue.reason;
    if(request.quiet!==undefined)w.queue.quiet=request.quiet;
  }
  advanceQueue(w,w.queue,limit,afterYear,!!w.suspended);
  if(!w.queue)restoreInterrupted(w);
  return w;
}
function complete(world:World,request:PlanRequest) {
  let w=runBatch(world,request);
  while(w.queue?.status==='running')w=runBatch(w,{type:'continue'});
  return w;
}
export const act=(world:World,intents:Intent[])=>complete(world,{type:'start',intents});
export const runText=(w:World,line:string)=>act(w,parseActions(w,line));
export const resume=(world:World,allowInterruptions=true)=>complete(world,{type:'continue',quiet:!allowInterruptions});
