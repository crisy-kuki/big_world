import { z } from 'zod';
import { mechanismStateSchema } from './mechanismSchema';
import { verbs, type World } from './model';
import { group, key, origin, intentSchema, place } from './rules';
import { upgradeBook } from './versions';
import { classicState } from '../data/classicState';

const number=z.number().finite();
const time=number.int().nonnegative().safe();
// Runtime reports can aggregate many validated definitions. Bound total file bytes, not generated text.
const text=z.string();
const names=z.array(key);
const related=z.record(key,number);
const amounts=z.record(key,number.nonnegative().max(Number.MAX_SAFE_INTEGER));
const memoryEntry=z.object({at:time,site:key,text,other:key.optional(),source:key.optional(),count:time.positive(),
  kind:z.enum(['favor','grudge','family','promise','meeting','news'])});
const historyEntry=z.object({at:time,site:key.optional(),text,via:text,people:names,confirmed:z.boolean(),
  count:time.positive(),fact:key.optional(),source:key.optional()});
const pledge=z.object({id:key,from:key,to:key,site:key,item:key,amount:time.positive(),opened:time,due:time,
  source:key,inheritedFrom:key.optional(),state:z.enum(['open','kept','broken','cancelled']),result:key.optional()});
const strategy=z.object({goal:text,reason:text,index:time,review:time,attempts:time,
  steps:z.array(z.enum(['study','work','trade','cooperate','compete','move','listen','deliver'])).min(1).max(16),
  target:key.optional(),evidence:key.optional(),item:key.optional()});
const objective=z.object({id:key,title:text,verb:z.enum(verbs).optional(),target:text.optional(),
  required:time.positive(),progress:time,complete:z.boolean(),inheritedFrom:key.optional(),evidence:names});
const agent=origin.extend({
  recollections:z.array(memoryEntry).optional(),memoryTimes:z.array(time).optional(),strategy:strategy.optional(),
  life:z.object({limit:time.positive().optional(),lastBirth:time.optional(),attempted:time.optional(),
    children:names.optional(),parents:names.optional()}).optional(),
  id:key,born:number,alive:z.boolean(),retired:z.boolean(),reputation:number,bonds:related,
  family:names,partner:key.optional(),memories:z.array(text),known:names,hearsay:z.record(key,text).optional(),goal:text,plan:text,
  nextPlan:number,lastContact:number,lastSim:time,objectives:z.array(objective),
  // Skills, possessions and roles may grow beyond the starting allocation.
  knowledge:names,roles:names,assets:amounts,skills:amounts,age:time,
});
const pauseSchema=z.object({remaining:time,event:key,goals:names.optional()});
const queueSchema=z.object({
    owner:key,steps:z.array(intentSchema).min(1),cursor:time,elapsed:time,
    status:z.enum(['running','event','paused','blocked']),quiet:z.boolean().optional(),reason:text.optional(),
    flight:z.object({from:key,to:key.optional(),left:time.positive(),fact:key,success:z.boolean(),goals:names}).strict().optional(),
}).strict();
const snapshot=z.object({
  promises:z.array(pledge).optional(),archive:z.array(historyEntry).optional(),historyBoundary:time.optional(),
  classic: classicState.optional(),
  mechanismState:mechanismStateSchema.optional(),
  queue:queueSchema.optional(),
  suspended:z.object({queue:queueSchema.optional(),paused:pauseSchema}).strict().optional(),
  version:z.union([z.literal(1),z.literal(2)]),rules:z.unknown().transform(upgradeBook),rng:time.max(4294967295),seq:time,hour:time,
  generation:time.positive(),player:key,agents:z.record(key,agent),
  sites:z.record(key,place.extend({stock:amounts,prices:amounts,tech:time,population:time,pressures:number,lastSim:time,
    economy:z.object({at:time,opening:amounts,produced:amounts,consumed:amounts,imports:amounts,exports:amounts,
      repairs:amounts,other:related,closing:amounts,missing:amounts,shortages:amounts,carry:amounts,
      innovations:z.record(key,key),lost:names,practice:amounts,resistance:amounts}).optional()})),
  groups:z.record(key,group.extend({influence:number,relations:related,holdings:amounts,territory:names,members:names})),
  events:z.array(z.object({id:key,title:text,site:key,sides:names,resource:key.optional(),opened:time,deadline:time,
    severity:number,cause:key.optional(),outcome:z.enum(['help','oppose','mediate','profit','neglect','proposal']).optional(),
    detail:text.optional(),urgent:z.boolean()})),
  facts:z.array(z.object({id:key,at:time,site:key,text,actor:key.optional(),subjects:names,
    source:key.optional(),incident:key.optional(),personal:z.boolean(),witnesses:names})),
  reports:z.array(z.object({fact:key,at:time,text,via:text,confirmed:z.boolean()})),tracked:key.optional(),contacts:names,
  visits:z.record(key,z.object({at:time,condition:number,stock:amounts,tech:time,population:time,institution:text})),
  paused:pauseSchema.optional(),ignored:names,
  lineage:z.array(z.object({id:key,at:time,successor:key,died:z.boolean()})),
  arrivals:z.array(z.object({fact:key,site:key,at:time,hops:time})),
  journey:z.object({to:key,end:time}).optional(),pastWorlds:names,
}).strict();

export function loadSnapshot(input:unknown):World {
  const result=snapshot.safeParse(input);
  if(!result.success) throw new Error('世界记录损坏 · '+result.error.issues.slice(0,2).map(i=>i.path.join('.')+' '+i.message).join(' / '));
  const w=result.data;
  w.version=2;
  const q=w.queue;
  const f=q?.flight;
  if(w.suspended){
    const parent=w.suspended.queue;
    if(!q || w.paused || !w.events.some(e=>e.id===w.suspended!.paused.event) ||
       (parent && (parent.status!=='event' || parent.cursor>=parent.steps.length || parent.owner!==w.player ||
        !['move','wait'].includes(parent.steps[parent.cursor].verb) ||
        (parent.flight && (!w.sites[parent.flight.from] || (!!parent.flight.to!==(parent.steps[parent.cursor].verb==='move')) ||
          (parent.flight.to&&!w.sites[parent.flight.to]))))))
      throw new Error('被中断的原计划与介入进度不符');
  }
  if(q && (q.owner!==w.player || q.cursor>=q.steps.length || (q.status==='event')!==!!w.paused ||
    (f && (!w.sites[f.from] || (!!f.to!==(q.steps[q.cursor].verb==='move')) || (f.to && !w.sites[f.to])))))
    throw new Error('计划的角色、当前位置或中断状态不合法');
  const sites=new Set(w.rules.sites.map(s=>s.name));
  const species=new Set(w.rules.species.map(s=>s.name));
  const goods=new Set([...w.rules.resources,...w.rules.items]);
  if (w.promises?.some(p=>!w.agents[p.from] || !w.agents[p.to] || !goods.has(p.item)
    || !sites.has(p.site) || p.due<=p.opened || (p.from===p.to && p.state==='open'))
    || Object.values(w.agents).some(a=>a.strategy && a.strategy.index>a.strategy.steps.length
      || [...a.life?.children??[],...a.life?.parents??[]].some(id=>id===a.id || !w.agents[id]))) {
    throw new Error('人物计划、约定或亲缘记录与世界不符');
  }
  if(!w.agents[w.player] || [...sites].some(name=>w.sites[name]?.name!==name) ||
    Object.entries(w.agents).some(([id,a])=>a.id!==id || a.name!==id || !sites.has(a.site) || !species.has(a.species)) ||
    w.events.some(e=>!sites.has(e.site)) ||
    (w.journey && (!f || f.to!==w.journey.to || w.hour+f.left!==w.journey.end || w.paused)) ||
    Object.values(w.groups).some(g=>!sites.has(g.site) || g.members.some(id=>!w.agents[id])) ||
    (w.paused && !w.events.some(e=>e.id===w.paused?.event))) throw new Error('世界记录与规则或时间线不符');
  const state=w.mechanismState;
  if (state) {
    const rules=new Map(w.rules.mechanisms?.filter(m=>m.enabled).map(m=>[m.name,m]));
    const defined=new Set(w.rules.mechanisms?.map(m=>m.name));
    const invalid=[...state.permissions,...state.statuses,...state.pending]
      .some(x=>!rules.has(x.name)||!w.agents[x.actor]) ||
      state.cooldowns.some(x=>!defined.has(x.name)||!w.agents[x.actor]);
    if(invalid || state.permissions.some(x=>!w.agents[x.target]||rules.get(x.name)?.consent===undefined)
      || state.pending.some(x=>{
        const m=rules.get(x.name)!;
        return !w.sites[x.site] || (x.target&&!w.agents[x.target]) || (x.failed?m.failure:m.effects)?.[x.index]?.kind!=='event';
      })) throw new Error('世界记录中的机制引用无效');
  }
  return w;
}
