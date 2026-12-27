import { reservedAction } from './vocabulary';
import {z} from 'zod';
import {features,verbs,type RuleBook} from './model';

const key=z.string().trim().min(1).max(64).refine(s=>!(s in Object.prototype)&&!/[\r\n]/.test(s),'名称无效');
const time=z.number().nonnegative().int().safe();
const duration=time.min(1).max(1e7);
const who=z.enum(['actor','target']).optional();
const numeric=z.number().finite().min(-1e6).max(1e6);
const named=['role','knowledge','status','site','species','terrain','institution','trait'] as const;
const sampled=['asset','attribute','skill','stock'] as const;
const score=['bond','condition','pressure','reputation'] as const;
const range={min:numeric.optional(),max:numeric.optional()};
const predicate=z.union([
  z.object({kind:z.enum(named),key,who}).strict(),
  z.object({kind:z.enum(sampled),key,who,...range}).strict(),
  z.object({kind:z.enum(score),who,...range}).strict(),
]).refine(v=>(!('min' in v)||!('max' in v)||(v.min??-Infinity)<=(v.max??Infinity)),'上下限顺序有误');
const effect=z.union([
  z.object({kind:z.enum(sampled),key,who,delta:numeric}).strict(),
  z.object({kind:z.enum(score),who,delta:numeric}).strict(),
  z.object({kind:z.enum(['role','knowledge']),key,who,remove:z.boolean().optional()}).strict(),
  z.object({kind:z.literal('transfer'),key}).strict(),
  z.object({kind:z.literal('status'),key,who,hours:duration}).strict(),
  z.object({kind:z.literal('memory'),text:z.string().trim().min(1).max(360),who}).strict(),
  z.object({kind:z.literal('event'),title:key,days:duration,delay:time.max(1e7).optional(),resource:key.optional()}).strict(),
  z.object({kind:z.literal('institution'),key}).strict(),
  z.object({kind:z.literal('route'),from:key,to:key,closed:z.boolean()}).strict(),
]);
const predicates=z.array(predicate).max(24);
const effects=z.array(effect).max(24);
export const mechanismSchema=z.object({
  name:key,enabled:z.boolean(),aliases:z.array(key).max(12).optional(),
  trigger:z.enum(['manual','action','arrival','day','month','year','handover','event','resolved']),
  scope:z.enum(['actor','player','local','each']).optional(),target:z.boolean().optional(),
  consent:z.number().int().min(-100).max(100).optional(),maxAmount:duration.max(1000).optional(),
  when:z.object({all:predicates.optional(),any:predicates.optional(),not:predicates.optional(),
    verb:z.enum(verbs).optional(),success:z.boolean().optional(),event:key.optional(),feature:z.enum(features).optional()}).strict().optional(),
  cost:z.record(key,numeric.nonnegative()).optional(),hours:duration.optional(),cooldown:time.max(1e7).optional(),
  check:z.object({skill:key.optional(),attribute:key.optional(),dc:duration}).strict().optional(),
  effects:effects.min(1),failure:effects.optional(),
}).strict();
export type Mechanism=z.infer<typeof mechanismSchema>;
export type Predicate=z.infer<typeof predicate>;
export type Effect=z.infer<typeof effect>;
const ref=z.object({name:key,actor:key,until:time}).strict();
export const mechanismStateSchema=z.object({
  cooldowns:z.array(ref),permissions:z.array(ref.extend({target:key})),statuses:z.array(ref.extend({status:key})),
  pending:z.array(ref.extend({site:key,target:key.optional(),index:time,failed:z.boolean(),source:key.optional()})),
}).strict();
export type MechanismState=z.infer<typeof mechanismStateSchema>;
export function validateMechanisms(b: RuleBook) {
  const used=new Set<string>();
  const outgoing=new Map<string,string[]>();
  const incoming=new Map<string,number>();
  const goods=[...b.items,...b.resources];
  const known:Record<string,string[]>={
    skill:b.skills,attribute:b.attributes,asset:goods,stock:goods,role:b.roles.map(r=>r.name),
    species:b.species.map(s=>s.name),knowledge:b.technology,transfer:b.technology,institution:b.institutions,
    site:b.sites.map(s=>s.name),terrain:b.sites.map(s=>s.terrain),
  };
  b.mechanisms?.forEach((m,i)=>{
    function error(field:string,message:string):never {throw new Error('机制 mechanisms.'+i+'.'+field+' · '+message);}
    function check(field:string,kind:string,k?:string){
      if(k!==undefined && known[kind] && !known[kind].includes(k)) error(field,'没有定义「'+k+'」');
    }
    for(const alias of [m.name,...m.aliases??[]]){
      if(used.has(alias)||reservedAction(alias)
        ||/[\n\r，,。；;、「“"]/.test(alias)) error('name','命令重名或含分隔符「'+alias+'」');
      used.add(alias);
    }
    if(m.trigger!=='manual'&&(m.aliases?.length||m.consent!==undefined||m.hours||m.maxAmount)) error('trigger','自动机制不能使用手动参数、授权或耗时');
    if(m.trigger==='manual'&&m.scope&&m.scope!=='actor') error('scope','手动操作只能由当前角色发起');
    if(m.consent!==undefined&&!m.target)error('consent','授权需要指定参与者');
    if(m.when?.verb&&m.trigger!=='action')error('when.verb','只适用于行动触发');
    if(m.when?.success!==undefined&&m.trigger!=='action')error('when.success','只适用于行动触发');
    if(m.when?.event&&!['event','resolved'].includes(m.trigger))error('when.event','只适用于事件触发');
    if(m.failure?.length&&!m.check)error('failure','失败结果需要检定');
    check('check.skill','skill',m.check?.skill); check('check.attribute','attribute',m.check?.attribute);
    for(const k of Object.keys(m.cost??{}))check('cost','asset',k);
    for(const field of ['all','any','not'] as const) m.when?.[field]?.forEach((p,j)=>{
      const path='when.'+field+'.'+j;
      if((p.who==='target'||p.kind==='bond')&&!m.target)error(path,'需要指定参与者');
      if('key' in p)check(path,p.kind,p.key);
    });
    for(const field of ['effects','failure'] as const)m[field]?.forEach((e,j)=>{
      const path=field+'.'+j;
      if('key' in e)check(path,e.kind,e.key);
      if(e.kind==='event')check(path,'stock',e.resource);
      if(e.kind==='route'&&!b.roads.some(r=>(r.from===e.from&&r.to===e.to)||(r.to===e.from&&r.from===e.to)))
        error(path,'未定义对应的道路');
      if((e.kind==='bond'||e.kind==='transfer'||('who' in e&&e.who==='target'))&&!m.target)error(path,'需要指定参与者');
      if((e.kind==='transfer'||('who' in e&&e.who==='target'))&&m.consent===undefined)error(path,'写入参与者或转移记忆需要一次性授权');
      if(e.kind==='event'&&['event','resolved'].includes(m.trigger)){
        const from=m.when?.event;
        if(!from)error(path,'打开后续事件必须指定 when.event，防止循环触发');
        if(!outgoing.has(from))outgoing.set(from,[]);
        outgoing.get(from)!.push(e.title);
        if(!incoming.has(from))incoming.set(from,0);
        incoming.set(e.title,(incoming.get(e.title)??0)+1);
      }
    });
  });
  // Include deferred effects and disabled rules. A later toggle must not create a hidden cycle.
  const queue=[...incoming.keys()].filter(name=>!incoming.get(name));
  for(const name of queue)for(const to of outgoing.get(name)??[]){
    const left=incoming.get(to)!-1;
    incoming.set(to,left);
    if(!left)queue.push(to);
  }
  if(queue.length!==incoming.size)throw new Error('机制后续事件形成循环 · '+[...incoming.keys()].find(k=>incoming.get(k)));
}
