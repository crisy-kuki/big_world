import { enabled, startingEvents, year, type World, type Agent, type Origin } from './model';
import { openEvent, visit } from './history';
import { upgradeBook } from './versions';

export function agentFrom(w:World, spec:Origin):Agent {
  const fill=(keys:string[], values:Record<string,number>)=>Object.fromEntries(keys.map(k=>[k,values[k]??0]));
  return {
    ...structuredClone(spec), id:spec.name,born:w.hour-spec.age*year(w),alive:true,retired:false,reputation:0,
    bonds:{},family:[],memories:[],known:[],goal:spec.desire,plan:'',nextPlan:w.hour,lastContact:-year(w),lastSim:w.hour,objectives:[],
    attributes:fill(w.rules.attributes,spec.attributes),skills:fill(w.rules.skills,spec.skills),
    assets:fill([...w.rules.resources,...w.rules.items],spec.assets),
  };
}

export function createSimulation(raw:unknown,seed:string,player?:string):World {
  const rules=upgradeBook(raw);
  let rng=2166136261;
  for(const c of seed) rng=Math.imul(rng^c.charCodeAt(0),16777619)>>>0;
  const w:World={
    version:2, rules,rng,seq:0,hour:0,generation:1,player:player??rules.actors[0].name,
    agents:{},sites:{},groups:{},events:[],facts:[],reports:[],contacts:[],visits:{},ignored:[],lineage:[],arrivals:[],pastWorlds:[],
  };
  for (const s of rules.sites) w.sites[s.name]={
    ...structuredClone(s),tech:s.knowledge.length,pressures:0,lastSim:0,population:s.population??0,
    prices:Object.fromEntries([...rules.resources,...rules.items].map(k=>[k,1])),
  };
  for (const a of rules.actors) w.agents[a.name]=agentFrom(w,a);
  if(!Object.hasOwn(w.agents,w.player)) throw new Error('出发角色不存在');
  if(enabled(w,'organizations')) for (const g of rules.groups) w.groups[g.name]={
    ...structuredClone(g),influence:50,relations:{},holdings:{},territory:[g.site],
  };
  for (const t of startingEvents(rules)) openEvent(w,{...structuredClone(t),urgent:t.sides.includes(w.player)});
  visit(w);
  return w;
}
