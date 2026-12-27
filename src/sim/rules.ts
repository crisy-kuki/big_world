import { z } from 'zod';
import { checkCapacity } from './limits';
import { assignRefs } from './versions';
import { mechanismSchema, validateMechanisms } from './mechanismSchema';
import { features, verbs, type RuleBook } from './model';

export const key = z.string().trim().min(1).max(64).refine(v => !(v in Object.prototype) && !/[\r\n]/.test(v), '名称无效');
const prose = z.string().max(65536);
const list = z.array(key);
const bounded = z.number().finite().min(0).max(1e9);
const integer = bounded.int();
const count = integer.min(1);
export const amounts = z.record(key, bounded);
const object = <S extends z.ZodRawShape>(s:S) => z.object(s).strict();
const lifeSettings = {
  reproduction:z.enum(['pair','solo','both','none']).optional(), intervalDays:count.optional(),
  minimumCondition:bounded.max(100).optional(), maxOffspring:integer.optional(), cost:amounts.optional(),
  probability:bounded.max(1).optional(), maxAge:count.optional(), maxParentAge:integer.optional(),
  lifespanVariation:integer.optional(), annualHazard:bounded.max(1).optional(),
};
const lifePolicy = object({
  ...lifeSettings, compatibility:z.array(z.tuple([key,key])).optional(),
  populationLimit:count.optional(), forbiddenKinship:z.boolean().optional(),
  bySpecies:z.record(key,object(lifeSettings)).optional(),
});
export const origin = object({
  name:key,species:key,site:key,age:integer,traits:list,desire:prose,fear:prose,boundary:prose,secret:prose,
  attributes:z.record(key,z.number().finite().min(-1e9).max(1e9)),skills:amounts,assets:amounts,roles:list,knowledge:list,
});
export const place = object({
  name:key,terrain:key,stock:amounts,supply:amounts,demand:amounts,condition:bounded.max(100),
  knowledge:list,institution:prose,population:integer.optional(),
});
export const group = object({name:key,site:key,members:list,purpose:prose});
export const intentSchema = object({
  verb:z.enum(verbs),target:key.optional(),item:key.optional(),amount:z.number().int().positive().safe().optional(),detail:prose.optional(),
});
const schema = object({
  mechanisms:z.array(mechanismSchema).optional(),
  lifePolicy:lifePolicy.optional(),
  version:z.union([z.literal(1),z.literal(2)]),refs:z.record(key,key).optional(),title:key,description:prose,terms:object({actor:key,site:key,group:key,cycle:key,medium:key}),
  calendar:object({hoursPerDay:count.max(1000),daysPerMonth:count.max(1000),monthsPerYear:count.max(1000),firstCycle:z.number().int().safe().optional()}),
  features:z.array(z.enum(features)).max(features.length),
  species:z.array(object({name:key,lifespan:count.optional(),maturity:integer.optional(),habitats:list.optional(),abilities:list})).min(1),
  attributes:list,skills:list,resources:list,items:list,currency:key.optional(),
  roles:z.array(object({name:key,skill:key.optional(),level:integer,output:key.optional(),bonus:bounded})),
  recipes:z.array(object({name:key,inputs:amounts,outputs:amounts,skill:key.optional(),role:key.optional(),knowledge:key.optional(),terrain:key.optional(),hours:count})),
  abilities:z.array(object({name:key,cost:amounts,effects:amounts,skill:key.optional(),hours:count,minimumTech:integer})),
  laws:z.array(object({verb:z.enum(verbs),site:key.optional(),institution:key.optional(),exceptRole:key.optional(),reason:prose.min(1)})),
  technology:list,institutions:list,sites:z.array(place).min(1),
  roads:z.array(object({from:key,to:key,hours:count,closed:z.boolean().optional()})),
  actors:z.array(origin).min(1),groups:z.array(group),
  tensions:z.array(object({title:key,site:key,sides:list,resource:key.optional(),days:count})),
  signal:object({hoursPerHop:count,distortion:bounded.max(1)}),
});

export function parseBook(raw: unknown): RuleBook {
  const result=schema.safeParse(raw);
  if (!result.success) throw new Error('规则不支持或不完整 · '+result.error.issues.slice(0,4).map(i=>i.path.join('.')+' '+i.message).join(' / '));
  const b=result.data;
  checkCapacity(b);
  const indexes=new WeakMap<string[],Set<string>>();
  function unique(label:string,keys:string[]) {
    if (new Set(keys).size!==keys.length) throw new Error(label+'有重名或重复项');
    return keys;
  }
  function refs(label:string,allowed:string[],...keys:(string|undefined)[]) {
    let index=indexes.get(allowed);
    if(!index){index=new Set(allowed);indexes.set(allowed,index);}
    for (const k of keys) if(k!==undefined && !index.has(k)) throw new Error(label+'引用了未定义的「'+k+'」');
  }
  const names=(l:{name:string}[])=>l.map(o=>o.name);
  unique('规则模块',b.features);
  const sites=unique('地点',names(b.sites));
  const agents=unique('角色',names(b.actors));
  const sides=unique('角色和组织',[...agents,...names(b.groups)]);
  const arts=unique('能力',names(b.abilities));
  const goods=unique('资源和物品',[...b.resources,...b.items]);
  const kinds=unique('物种',names(b.species));
  for (const pair of b.lifePolicy?.compatibility ?? []) refs('相容物种',kinds,...pair);
  refs('生命规则',kinds,...Object.keys(b.lifePolicy?.bySpecies ?? {}));
  for (const policy of [b.lifePolicy,...Object.values(b.lifePolicy?.bySpecies ?? {})]) {
    refs('繁衍消耗',goods,...Object.keys(policy?.cost ?? {}));
  }
  const roles=unique('身份',names(b.roles));
  unique('属性',b.attributes); unique('技能',b.skills); unique('技术',b.technology);
  unique('生产方式',names(b.recipes)); unique('制度',b.institutions);
  refs('交换媒介',b.resources,b.currency);
  const terrains=b.sites.map(s=>s.terrain);
  for (const s of b.species) {
    refs(s.name,arts,...s.abilities); refs(s.name,terrains,...s.habitats??[]);
    if (s.lifespan && (s.maturity??0)>=s.lifespan) throw new Error(s.name+'的成熟期应早于寿命终点');
  }
  for (const a of b.actors) {
    refs(a.name,kinds,a.species); refs(a.name,sites,a.site); refs(a.name,roles,...a.roles);
    refs(a.name,b.skills,...Object.keys(a.skills)); refs(a.name,b.attributes,...Object.keys(a.attributes));
    refs(a.name,goods,...Object.keys(a.assets)); refs(a.name,b.technology,...a.knowledge);
    const kind=b.species.find(s=>s.name===a.species)!;
    if (kind.habitats?.length && !kind.habitats.includes(b.sites.find(s=>s.name===a.site)!.terrain)) throw new Error(a.name+'的起点不适合该物种');
  }
  for(const s of b.sites){
    refs(s.name,goods,...Object.keys(s.stock),...Object.keys(s.demand),...Object.keys(s.supply));
    refs(s.name,b.technology,...s.knowledge); if(s.institution) refs(s.name,b.institutions,s.institution);
  }
  for (const r of b.roles) { refs(r.name,b.skills,r.skill); refs(r.name,goods,r.output); }
  for (const r of b.recipes) {
    refs(r.name,goods,...Object.keys(r.inputs),...Object.keys(r.outputs)); refs(r.name,b.skills,r.skill);
    refs(r.name,roles,r.role); refs(r.name,terrains,r.terrain); refs(r.name,b.technology,r.knowledge);
  }
  for (const a of b.abilities) {
    refs(a.name,goods,...Object.keys(a.cost),...Object.keys(a.effects)); refs(a.name,b.skills,a.skill);
    if(a.minimumTech>b.technology.length) throw new Error(a.name+'的技术要求超出范围');
  }
  for (const l of b.laws) {refs('限制',roles,l.exceptRole); refs('限制',sites,l.site); refs('限制',b.institutions,l.institution);}
  const roads=b.roads.map(r=>{
    refs('路径',sites,r.from,r.to);
    if (r.from===r.to) throw new Error('路径两端必须不同');
    return JSON.stringify([r.from,r.to].sort());
  });
  unique('路径',roads);
  for (const g of b.groups) {refs(g.name,agents,...g.members); refs(g.name,sites,g.site);}
  for (const t of b.tensions) {
    refs(t.title,sides,...t.sides);
    refs(t.title,sites,t.site); refs(t.title,goods,t.resource);
  }
  validateMechanisms(b);
  if (b.version===2) b.refs=assignRefs(b);
  return b;
}
