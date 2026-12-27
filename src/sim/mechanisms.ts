import { current, enabled, lawApplies, period, random, type Agent, type Intent, type Verb, type World } from './model';
import type { Mechanism, MechanismState, Predicate, Effect } from './mechanismSchema';
import { openEvent, record } from './history';
import {rememberEvent} from './memory';
import type { ActionResult } from './actions';
import { MAX_CELLS, PENDING_FIELDS, SimulationBudgetError, TRIGGER_WORK } from './limits';

type Trigger = Exclude<Mechanism['trigger'],'manual'>;
export interface MechanismContext {
  actor?:string; target?:string; verb?:Verb; event?:string; site?:string; source?:string; success?:boolean;
}
const tokens=(s:string)=>(s.match(/「(?:[^」]|」」)*」|“[^”]*”|"[^"]*"|\S+/g)??[])
  .map(x=>/^[「“"]/.test(x)?x.slice(1,-1).replaceAll('」」','」'):x);
const quote=(s:string)=>/[\s，,。；;、「“"]|随后|再|接着|然后|并且/.test(s)?'「'+s.replaceAll('」','」」')+'」':s;
export function parseMechanism(w:World,part:string):Intent|undefined {
  if(!w.rules.mechanisms?.length)return;
  const words=tokens(part);
  const authorize=words[0]==='请求授权';
  if(authorize)words.shift();
  const name=words.shift();
  const m=w.rules.mechanisms.find(x=>x.trigger==='manual'&&name&&(x.name===name||x.aliases?.includes(name)));
  if(!m)return;
  if(!m.enabled)throw new Error('该机制已停用。');
  const item=m.target?words.shift():undefined;
  if(m.target&&!item)throw new Error('请指定同处一地的参与者。');
  if(words.length>1||words.length&&(!m.maxAmount||authorize||!/^\d+$/.test(words[0])))throw new Error('请检查机制参数。');
  return {verb:'use',target:m.name,detail:authorize?'mechanism:authorize':'mechanism',...(item?{item}:{}),...(words.length?{amount:Number(words[0])}:{})};
}
const init=():MechanismState=>({cooldowns:[],statuses:[],permissions:[],pending:[]});
function forbidden(w:World,p:Agent,verb:Verb){
  return w.rules.laws.find(l=>l.verb===verb&&lawApplies(w,l,p.site)&&(!l.exceptRole||!p.roles.includes(l.exceptRole)))?.reason;
}
function matches(w:World,p:Agent,t:Agent|undefined,c:Predicate) {
  const a=c.who==='target'?t:p;
  if(!a)return false;
  const s=w.sites[a.site];
  let v:number;
  switch(c.kind) {
    case 'site':return a.site===c.key;
    case 'terrain':return s.terrain===c.key;
    case 'institution':return s.institution===c.key;
    case 'species':return a.species===c.key;
    case 'knowledge':return a.knowledge.includes(c.key);
    case 'role':return a.roles.includes(c.key);
    case 'trait':return a.traits.includes(c.key);
    case 'status':return w.mechanismState?.statuses.some(x=>x.actor===a.id&&x.status===c.key&&x.until>w.hour)??false;
    case 'asset':v=a.assets[c.key]??0;break;
    case 'stock':v=s.stock[c.key]??0;break;
    case 'attribute':v=a.attributes[c.key]??0;break;
    case 'skill':v=a.skills[c.key]??0;break;
    case 'condition':v=s.condition;break;
    case 'pressure':v=s.pressures;break;
    case 'reputation':v=a.reputation;break;
    case 'bond':v=a.bonds[a===p?t!.id:p.id]??0;break;
  }
  return v>=(c.min??-Infinity)&&v<=(c.max??Infinity);
}

function feasible(w:World,m:Mechanism,p:Agent,t:Agent|undefined,n:number,asking=false) {
  if(!p.alive||!m.enabled)return '当前无法启用机制。';
  if(!Number.isSafeInteger(n)||n<1||n>(m.maxAmount??1))return '倍率超过规则许可。';
  if(m.target&&(!t?.alive||t===p||t.site!==p.site))return '需要其他在场的参与者。';
  if(!m.target&&t)return '此操作不接受参与者。';
  const a=forbidden(w,p,'use');
  if(a)return a;
  const conditions=m.when;
  const ok=(c:Predicate)=>matches(w,p,t,c);
  if((conditions?.feature&&!enabled(w,conditions.feature))||conditions?.all?.some(c=>!ok(c))||
    (conditions?.any?.length&&!conditions.any.some(ok))||conditions?.not?.some(ok))return '不符合「'+m.name+'」的前提。';
  if(asking&&m.consent===undefined)return '这项机制无需授权。';
  if(m.consent!==undefined) {
    if(!t|| (t.bonds[p.id]??0)<m.consent)return '关系不足，对方没有授权。';
    const granted=w.mechanismState?.permissions.some(x=>x.actor===p.id&&x.target===t.id&&x.name===m.name&&x.until>w.hour);
    if(!granted&&!asking)return '先请求授权，再执行本次操作。';
    if(granted&&asking)return '已有一次授权可用。';
  }
  const cd=w.mechanismState?.cooldowns.find(x=>x.actor===p.id&&x.name===m.name&&x.until>w.hour);
  if(cd)return '还需冷却 '+(cd.until-w.hour)+' 小时。';
  const funds:Record<string,number>={};
  for(const [k,value] of Object.entries(m.cost??{})){
    funds[k]=value*n;
    if((p.assets[k]??0)<funds[k])return k+'不足。';
  }
  for(const effects of [m.effects,m.failure??[]]){
    const balances=new Map<string,number>();
    let pending=0;
    for(const e of effects) {
      const who='who' in e&&e.who==='target'?t!:p;
      if(['knowledge','skill','transfer'].includes(e.kind)&&!enabled(w,'learning'))return '本世界未启用学习。';
      if(e.kind==='institution'&&!enabled(w,'innovation'))return '本世界未启用制度演化。';
      if(e.kind==='route'&&!enabled(w,'environment'))return '道路变动需要环境与迁移模块。';
      if(e.kind==='route'&&m.trigger==='manual'&&p.site!==e.from&&p.site!==e.to)return '需要在道路的一端操作。';
      if(e.kind==='transfer'){
        if(!t?.knowledge.includes(e.key))return '对方无法传递该知识。';
        const reason=forbidden(w,t,'teach')||forbidden(w,p,'learn');
        if(reason)return reason;
      }
      const verb=e.kind==='role'?(e.remove?'drop':'adopt'):e.kind==='knowledge'?'learn':e.kind==='skill'?'train':
        e.kind==='institution'?'create':e.kind==='asset'&&who!==p?'give':undefined;
      if(verb){
        const denied=forbidden(w,verb==='give'?p:who,verb);
        if(denied)return denied;
      }
      if(e.kind==='role'&&!e.remove){
        const role=w.rules.roles.find(r=>r.name===e.key)!;
        if(role.skill&&(who.skills[role.skill]??0)<role.level)return '身份所需技能不足。';
      }
      if(e.kind==='event'&&(e.delay??0)>0)pending++;
      if(e.kind==='asset'||e.kind==='stock'||e.kind==='attribute'||e.kind==='skill'){
        const map=e.kind==='stock'?w.sites[who.site].stock:e.kind==='skill'?who.skills:e.kind==='attribute'?who.attributes:who.assets;
        const k=JSON.stringify([e.kind==='stock'?who.site:who.id,e.kind,e.key]);
        const value=(balances.get(k)??((map[e.key]??0)-(who===p&&e.kind==='asset'?(funds[e.key]??0):0)))+e.delta*n;
        if(value<0||value>1e9)return '「'+e.key+'」将超出可用范围。';
        balances.set(k,value);
      }
    }
    if(((w.mechanismState?.pending.length??0)+pending)*PENDING_FIELDS>MAX_CELLS)
      throw new SimulationBudgetError('延迟事件超过设备安全预算，本批未保存。请缩小参与范围。');
  }
}

function follow(w:World,e:Extract<Effect,{kind:'event'}>,site:string,actor:string,target?:string,cause?:string){
  if(w.events.some(event=>!event.outcome&&event.title===e.title&&event.site===site))return;
  openEvent(w,{site,title:e.title,sides:target?[actor,target]:[actor],days:e.days,resource:e.resource,cause});
}
function apply(w:World,m:Mechanism,p:Agent,t:Agent|undefined,n:number,source?:string):ActionResult {
  const s=w.mechanismState??=init();
  const site=w.sites[p.site];
  const ref={name:m.name,actor:p.id};
  s.permissions=s.permissions.filter(x=>x.name!==m.name||x.actor!==p.id||x.target!==t?.id);
  if(m.cooldown)s.cooldowns.push({...ref,until:w.hour+m.cooldown});
  const notes:string[]=[];
  for(const [k,v] of Object.entries(m.cost??{})){
    p.assets[k]=(p.assets[k]??0)-v*n;
    notes.push(k+' −'+v*n);
  }
  let success=true;
  if(m.check){
    const die=1+Math.floor(random(w)*20);
    const mod=(m.check.skill?p.skills[m.check.skill]??0:0)+(m.check.attribute?p.attributes[m.check.attribute]??0:0);
    success=die+mod>=m.check.dc;
    notes.push('检定 '+die+' + '+mod+' / '+m.check.dc+(success?' 成功':' 失败'));
  }
  const effects=success?m.effects:m.failure??[];
  effects.forEach((e,index)=>{
    const a='who' in e&&e.who==='target'?t!:p;
    const other=a===p?t:p;
    const delta='delta' in e?e.delta*n:0;
    const bound=(v:number,min=0)=>Math.min(100,Math.max(min,v));
    const remember=(body:string)=>rememberEvent(w,a,body,other?.id,source,'meeting');
    switch(e.kind) {
      case 'asset': case 'stock': case 'attribute': case 'skill': {
        const values=e.kind==='stock'?site.stock:e.kind==='asset'?a.assets:e.kind==='attribute'?a.attributes:a.skills;
        values[e.key]=(values[e.key]??0)+delta;
        notes.push(e.key+' '+(delta>0?'+':'')+delta);break;
      }
      case 'pressure':site.pressures=bound(site.pressures+delta);break;
      case 'condition':site.condition=bound(site.condition+delta);break;
      case 'bond':a.bonds[other!.id]=bound((a.bonds[other!.id]??0)+delta,-100);break;
      case 'reputation':a.reputation=bound(a.reputation+delta,-100);break;
      case 'institution':site.institution=e.key;notes.push(e.key);break;
      case 'route':{
        const r=w.rules.roads.find(r=>(r.from===e.from&&r.to===e.to)||(r.to===e.from&&r.from===e.to))!;
        r.closed=e.closed;
        notes.push(e.from+' ↔ '+e.to+(e.closed?' 已封闭':' 已开放'));
        break;
      }
      case 'memory':remember(e.text);break;
      case 'transfer':{
        if(!p.knowledge.includes(e.key))p.knowledge.push(e.key);
        const memory=t!.memories.filter(x=>x.includes(e.key)).at(-1);
        remember(t!.name+'授权传递「'+e.key+'」'+(memory?' · '+memory:''));
        notes.push('已接收授权记忆');break;
      }
      case 'knowledge':case 'role':{
        const list=e.kind==='role'?a.roles:a.knowledge;
        if(e.remove&&list.includes(e.key))list.splice(list.indexOf(e.key),1);
        else if(!e.remove&&!list.includes(e.key))list.push(e.key);
        notes.push((e.remove?'移除':'获得')+e.key);break;
      }
      case 'status':{
        s.statuses=s.statuses.filter(x=>x.name!==m.name||x.actor!==a.id||x.status!==e.key);
        s.statuses.push({...ref,actor:a.id,status:e.key,until:w.hour+e.hours});
        notes.push(e.key+' '+e.hours+' 小时');break;
      }
      case 'event':{
        if(e.delay)s.pending.push({...ref,site:site.name,target:t?.id,until:w.hour+e.delay,index,failed:!success,source});
        else follow(w,e,site.name,p.id,t?.id,source);
        break;
      }
    }
  });
  const text=p.name+(t?'与'+t.name:'')+'触发「'+m.name+'」。'+notes.join('，');
  if(m.trigger!=='manual')record(w,{actor:p.id,site:p.site,text,subjects:t?[t.id]:[],source});
  return {text,hours:m.hours??1,success};
}

export function performMechanism(w:World,intent:Intent):ActionResult {
  const m=w.rules.mechanisms?.find(m=>m.name===intent.target&&m.trigger==='manual'&&m.enabled);
  if(!m||intent.verb!=='use'||!['mechanism','mechanism:authorize'].includes(intent.detail??''))throw new Error('没有可用的定制操作。');
  const actor=current(w);
  const other=intent.item?w.agents[intent.item]:undefined;
  const asking=intent.detail==='mechanism:authorize';
  if(w.journey||(!m.target&&intent.item)||(asking&&intent.amount!==undefined))throw new Error('无法执行此项操作。');
  const reason=feasible(w,m,actor,other,intent.amount??1,asking);
  if(reason)throw new Error(reason);
  if(asking){
    (w.mechanismState??=init()).permissions.push({name:m.name,actor:actor.id,target:other!.id,until:w.hour+Math.max(2,period(w))});
    return {hours:1,text:other!.name+'已同意「'+m.name+'」，一次有效，期限为 '+Math.max(2,period(w))+' 小时。',success:true};
  }
  return apply(w,m,actor,other,intent.amount??1);
}
export function mechanismSuggestions(w:World):string[]{
  const p=current(w),out:string[]=[];
  for(const m of w.rules.mechanisms??[]){
    if(!m.enabled||m.trigger!=='manual')continue;
    const candidates=m.target?Object.values(w.agents).filter(t=>t.id!==p.id&&t.alive&&t.site===p.site):[undefined];
    for(const other of candidates){
      const command=quote(m.name)+(other?' '+quote(other.id):'');
      if(!feasible(w,m,p,other,1)){out.push(command);break;}
      if(m.consent!==undefined&&!feasible(w,m,p,other,1,true)){out.push('请求授权 '+command);break;}
    }
  }
  return out;
}

export function setMechanismEnabled(w:World,name:string,on:boolean) {
  const next=structuredClone(w);
  const m=next.rules.mechanisms?.find(r=>r.name===name);
  if(!m)throw new Error('机制不存在。');
  m.enabled=on;
  const s=next.mechanismState;
  if(!on&&s){
    s.permissions=s.permissions.filter(x=>x.name!==name);
    s.statuses=s.statuses.filter(x=>x.name!==name);
    // A paid action's cooldown belongs to the timeline, even while the rule is inactive.
    s.pending=s.pending.filter(x=>x.name!==name);
  }
  return next;
}

function dispatchTrigger(w:World,trigger:Trigger,ctx:MechanismContext,budget:{left:number}) {
  const event=ctx.event?w.events.find(e=>e.id===ctx.event):undefined;
  const site=ctx.site??event?.site??current(w).site;
  const actor=w.agents[ctx.actor??event?.sides.find(id=>w.agents[id])??w.player];
    for(const m of w.rules.mechanisms??[]){
      const filter=m.when;
      if(!m.enabled||m.trigger!==trigger||filter?.verb&&filter.verb!==ctx.verb||
        filter?.event&&filter.event!==event?.title||filter?.success!==undefined&&filter.success!==ctx.success)continue;
      const actors=m.scope==='each'||m.scope==='local'?Object.values(w.agents).filter(a=>m.scope==='each'||a.site===site)
        :[m.scope==='player'?current(w):actor];
      for(const p of actors){
        if(!p?.alive)continue;
        if(--budget.left<0)throw new SimulationBudgetError('单条触发链超过设备安全预算，本批未保存。请减少连锁事件或筛选参与者。');
        const target=m.target?w.agents[ctx.target??event?.sides.find(id=>id!==p.id&&w.agents[id])??'']:undefined;
        if(!feasible(w,m,p,target,1))apply(w,m,p,target,1,ctx.source);
      }
    }
}

// Iterative dispatch preserves sibling ordering and does not recurse through the JS call stack.
const processing=new WeakMap<World,{trigger:Trigger;ctx:MechanismContext}[]>();
export function triggerMechanisms(w:World,trigger:Trigger,ctx:MechanismContext={}):void {
  if(!w.rules.mechanisms?.length)return;
  const active=processing.get(w);
  if(active){active.push({trigger,ctx});return;}
  const queue=[{trigger,ctx}];
  processing.set(w,queue);
  try{
    const budget={left:TRIGGER_WORK};
    for(const task of queue)dispatchTrigger(w,task.trigger,task.ctx,budget);
  }finally{processing.delete(w);}
}

export function nextMechanismTime(w:World):number{
  const s=w.mechanismState;
  if(!s)return Infinity;
  let earliest=Infinity;
  for(const list of [s.cooldowns,s.pending,s.statuses,s.permissions])
    for(const x of list)if(x.until>w.hour)earliest=Math.min(earliest,x.until);
  return earliest;
}
export function expireMechanisms(w:World):void{
  const s=w.mechanismState;
  if(!s)return;
  const ready=s.pending.filter(x=>x.until<=w.hour);
  s.pending=s.pending.filter(x=>x.until>w.hour);
  s.statuses=s.statuses.filter(x=>x.until>w.hour);
  s.permissions=s.permissions.filter(x=>x.until>w.hour);
  s.cooldowns=s.cooldowns.filter(x=>x.until>w.hour);
  for(const x of ready){
    const m=w.rules.mechanisms?.find(m=>m.name===x.name&&m.enabled);
    const e=(x.failed?m?.failure:m?.effects)?.[x.index];
    if(e?.kind==='event')follow(w,e,x.site,x.actor,x.target,x.source);
  }
}
