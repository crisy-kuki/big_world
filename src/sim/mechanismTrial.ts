import type {RuleBook} from './model';
import {parseBook} from './rules';
import {createSimulation} from './start';
import {performMechanism,triggerMechanisms} from './mechanisms';

/** Exercise one trigger on an isolated, reproducible opening state. Never write to the active timeline. */
export function trialMechanism(book:RuleBook,raw:unknown,actor:string,target?:string,n=1) {
  const isolated=parseBook({...book,mechanisms:[raw]});
  const m=isolated.mechanisms![0];
  m.enabled=false;
  const w=createSimulation(isolated,'mechanism-preview',actor);
  w.rules.mechanisms![0].enabled=true;
  const snapshot=()=>({
    道路:w.rules.roads,
    个体:Object.values(w.agents).map(a=>({名称:a.name,物资:a.assets,知识:a.knowledge,技能:a.skills,属性:a.attributes,身份:a.roles,关系:a.bonds,声望:a.reputation,记忆:a.memories})),
    地点:Object.values(w.sites).map(s=>({名称:s.name,库存:s.stock,状况:s.condition,压力:s.pressures,制度:s.institution})),
    事件:w.events.map(e=>e.title),状态:w.mechanismState?.statuses??[],延后事件:w.mechanismState?.pending??[],
  });
  const before=JSON.parse(JSON.stringify(snapshot()));
  const lines:string[]=[];
  if(m.trigger==='manual'){
    const intent={verb:'use' as const,target:m.name,item:m.target?target:undefined};
    if(m.consent!==undefined) lines.push(performMechanism(w,{...intent,detail:'mechanism:authorize'}).text);
    const result=performMechanism(w,{...intent,amount:n,detail:'mechanism'});
    lines.push(result.text+' · '+result.hours+' 小时');
  }else{
    const start=w.facts.length;
    const e=w.events.find(e=>!m.when?.event||e.title===m.when.event);
    triggerMechanisms(w,m.trigger,{actor,target,event:e?.id,verb:m.when?.verb,success:m.when?.success,site:w.agents[actor].site});
    lines.push(...w.facts.slice(start).map(f=>f.text));
  }
  function compare(a:unknown,b:unknown,path:string){
    if(a===b)return;
    if(a&&b&&typeof a==='object'&&typeof b==='object'){
      const x=a as Record<string,unknown>,y=b as Record<string,unknown>;
      for(const k of new Set([...Object.keys(x),...Object.keys(y)]))compare(x[k],y[k],path?path+'.'+k:k);
      return;
    }
    lines.push(path+'　'+(JSON.stringify(a)??'无')+' → '+(JSON.stringify(b)??'无'));
  }
  compare(before,snapshot(),'');
  return lines.join('\n')||'未触发。请核对参与者、法律、所需资源和触发条件。';
}
