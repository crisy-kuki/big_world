import { current, enabled, month, period, year, uid, type Verb, type World, type Objective } from './model';
import { deliver, knownEvents, record, visit } from './history';
import { dailyAgents } from './agents';
import { settlePromises } from './pledges';
import { expireEvents, monthlySociety } from './society';
import { archiveHistory, inheritMemory } from './memory';
import { expireMechanisms, nextMechanismTime, triggerMechanisms } from './mechanisms';
import { committedStep } from './queue';
export { act, resume, runText } from './queue';
import { agentFrom } from './start';
import { key } from './rules';

export function interrupt(w:World,remaining:number) {
  if(!remaining || w.paused) return false;
  const candidates=w.events.filter(e=>!e.outcome && e.urgent && !w.ignored.includes(e.id) &&
    (e.sides.includes(w.player) || e.site===current(w).site || e.sides.some(id=>w.contacts.includes(id))));
  if(!candidates.length) return false;
  const e=knownEvents(w).find(e=>candidates.includes(e));
  if(!e) return false;
  w.paused={remaining,event:e.id};
  return true;
}

/** Mutates a private draft. Boundaries are identical for single actions and long waits. */
export function advance(w:World,hours:number,canPause=false,afterYear?:(world:World)=>void) {
  const d=period(w),end=w.hour+hours;
  if(!Number.isSafeInteger(hours) || hours<0 || !Number.isSafeInteger(end)) throw new Error('时间超出可精确表示的整数范围');
  while(w.hour<end && current(w).alive) {
    if(canPause && interrupt(w,end-w.hour)) break;
    let next=Math.min(end,(Math.floor(w.hour/d)+1)*d,w.journey?.end??Infinity);
    for(const e of w.events) if(!e.outcome && e.deadline>w.hour) next=Math.min(next,e.deadline);
    for(const a of w.arrivals) if(a.at>w.hour) next=Math.min(next,a.at);
    for(const p of w.promises??[]) if(p.state==='open'&&p.due>w.hour) next=Math.min(next,p.due);
    const expiry=nextMechanismTime(w);
    if(expiry>w.hour)next=Math.min(next,expiry);
    if(next<=w.hour) throw new Error('时间记录异常，无法推进');
    w.hour=next;
    expireMechanisms(w);
    if(w.journey && next>=w.journey.end) {
      current(w).site=w.journey.to;
      delete w.journey;
      visit(w);
      triggerMechanisms(w,'arrival',{actor:w.player,site:current(w).site});
    }
    deliver(w);
    if(next%d!==0 && w.promises?.some(p=>p.state==='open'&&p.due<=next)) settlePromises(w);
    if(next%d===0) {
      dailyAgents(w);
      if(next%month(w)===0) monthlySociety(w);
      if(w.rules.mechanisms?.length){
        const context={actor:w.player,site:current(w).site};
        triggerMechanisms(w,'day',context);
        if(next%month(w)===0)triggerMechanisms(w,'month',context);
        if(next%year(w)===0)triggerMechanisms(w,'year',context);
      }
      archiveHistory(w);
    }
    if(w.events.some(e=>!e.outcome && (e.deadline<=next || e.sides.some(id=>w.agents[id]?.alive===false)))) expireEvents(w);
    if(afterYear && next%year(w)===0)afterYear(w);
    // A route may close at a scheduled boundary between two checkpoints.
    if(w.journey && w.rules.roads.some(r=>r.closed &&
       ((r.from===current(w).site&&r.to===w.journey!.to)||(r.to===current(w).site&&r.from===w.journey!.to)))){
      delete w.journey;
      break;
    }
  }
  if (!current(w).alive) { delete w.journey;delete w.paused; }
}

export function addGoal(w:World,title:string,verb:Verb,target:string,required:number) {
  if(!title.trim() || title.length>100 || !Number.isInteger(required) || required<1 || required>999) throw new Error('填写目标名称和 1 到 999 次的行动次数');
  const g:Objective={id:uid(w,'g'),title:title.trim(),verb,target:target.trim(),required,progress:0,complete:false,evidence:[]};
  current(w).objectives.push(g);
  return g;
}

export function takeOver(world:World,target:string,goals:string[],rebirth=false) {
  if(committedStep(world))throw new Error('请先完成已生效的行动。');
  const w=structuredClone(world);
  const old=current(w);
  if(!enabled(w,rebirth?'rebirth':'succession')) throw new Error('该世界未开放这种延续方式');
  if(rebirth){
    const name=key.parse(target);
    if(w.agents[name] || w.groups[name]) throw new Error('名称已被使用');
    const template=w.rules.actors.find(a=>a.species===old.species)??w.rules.actors[0];
    w.agents[name]=agentFrom(w,{...template,name,age:0,roles:[],skills:{},assets:{},knowledge:[],site:old.site});
  }
  const next=w.agents[target];
  if(!next?.alive || old.id===target || next.retired) throw new Error('无法交棒给该角色');
  if(old.alive) old.retired=true;
  for(const [k,q] of Object.entries(old.assets)) {
    const share=old.alive ? Math.floor(q/2) : q;
    next.assets[k]=(next.assets[k]??0)+share; old.assets[k]-=share;
  }
  if(enabled(w,'learning')) {
    next.knowledge=[...new Set([...next.knowledge,...old.knowledge])];
    for(const [k,v] of Object.entries(old.skills)) next.skills[k]=Math.max(next.skills[k]??0,Math.floor(v/2));
  }
  for (const [id,b] of Object.entries(old.bonds)) if(id!==next.id && id!==old.id)
    next.bonds[id]=Math.max(-100,Math.min(100,(next.bonds[id]??0)+Math.trunc(b/2)));
  next.reputation=Math.max(-100,Math.min(100,next.reputation+Math.trunc(old.reputation/2)));
  for(const group of Object.values(w.groups)) if(group.members.includes(old.id)) {
    if(!group.members.includes(next.id)) group.members.push(next.id);
    if(!old.alive) group.members=group.members.filter(m=>m!==old.id);
  }
  for(const g of old.objectives) if(!g.complete && goals.includes(g.id))
    next.objectives.push({...structuredClone(g),id:uid(w,'g'),inheritedFrom:old.id});
  w.lineage.push({id:old.id,successor:next.id,at:w.hour,died:!old.alive});
  w.player=next.id; w.generation++;
  delete w.suspended;
  delete w.queue;
  inheritMemory(w,old,next);
  delete w.paused; delete w.journey; delete w.tracked;
  w.ignored=[];
  // News passed down stays hearsay. The successor also knows what they personally saw.
  const witnessed=new Set(w.facts.filter(f=>f.witnesses.includes(next.id)).map(f=>f.id));
  for(const r of w.reports) if(!witnessed.has(r.fact)) {r.confirmed=false; r.via=old.name+'留下的记录';}
  const reports=new Map(w.reports.map(r=>[r.fact,r]));
  for(const f of w.facts) if(next.known.includes(f.id)) {
    const prior=reports.get(f.id);
    const confirmed=f.witnesses.includes(next.id);
    if(prior && !confirmed) continue;
    const report={fact:f.id,at:w.hour,text:confirmed?f.text:next.hearsay?.[f.id]??f.text,via:next.name,confirmed};
    if(prior) Object.assign(prior,report); else w.reports.push(report);
  }
  record(w,{site:next.site,actor:next.id,subjects:[old.id],text:old.name+(old.alive?'在世交棒，':'生命结束，')+next.name+'接续。'});
  visit(w);
  triggerMechanisms(w,'handover',{actor:w.player,target:old.id,site:next.site});
  return w;
}

/** Transfer only compatible, locally supported knowledge. Source and destination remain independent. */
export function transfer(world:World,destination:World) {
  if(committedStep(world))throw new Error('请先完成已生效的行动。');
  if(!enabled(world,'crossing') || !enabled(destination,'crossing')) throw new Error('双方世界都须允许跨界');
  const w=structuredClone(destination);
  const from=current(world), to=current(w);
  w.pastWorlds.push(world.rules.title);
  if (enabled(w,'learning')) {
    to.knowledge=[...new Set([...to.knowledge,...from.knowledge.filter(k=>w.rules.technology.includes(k))])];
    for(const k of w.rules.skills) to.skills[k]=Math.max(to.skills[k]??0,Math.floor((from.skills[k]??0)/2));
  }
  record(w,{site:to.site,actor:to.id,text:'来自「'+world.rules.title+'」的经历由'+to.name+'延续，行动仍受此地规则约束。'});
  return w;
}
