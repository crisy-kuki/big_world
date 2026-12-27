import { current, enabled, period, uid, type Agent, type Fact, type Incident, type Report, type World } from './model';
import { triggerMechanisms } from './mechanisms';

// Reuse an index only during a synchronous turn. Clones and saves never depend on cache state.
const indexes = new WeakMap<World, Map<string, Agent[]>>();
export function indexResidents(w: World, agents: Agent[]) {
  const residents = new Map<string, Agent[]>();
  for (const a of agents) if (a.alive) {
    const list = residents.get(a.site);
    if (list) list.push(a);
    else residents.set(a.site, [a]);
  }
  indexes.set(w, residents);
  return residents;
}
export function clearResidents(w: World) { indexes.delete(w); }
function localAudience(w: World, site: string, involved: string[], offset: number) {
  const index = indexes.get(w);
  const all = index ? index.get(site) ?? [] : Object.values(w.agents).filter(a => a.alive && a.site === site);
  if (all.length <= 48) {
    const audience = all.filter(a => a.alive && a.site === site);
    for (const id of involved) {
      const a = w.agents[id];
      if (a?.alive && a.site === site && !audience.includes(a)) audience.push(a);
    }
    return audience;
  }
  // In a crowd, named participants and the local player always witness the event.
  const seen = new Set([w.player, ...involved]);
  for (let i = 0; i < 16; i++) seen.add(all[(i + offset) % all.length].id);
  return [...seen].map(id => w.agents[id]).filter(a => a?.alive && a.site === site);
}

type Entry = Pick<Fact,'site'|'text'> & Partial<Pick<Fact,'source'|'incident'|'subjects'|'personal'|'actor'>>;
function learn(w:World, id:string, f:Fact, version=f.text) {
  const a=w.agents[id];
  if (!a || a.known.includes(f.id)) return;
  a.known.push(f.id);
  if(version!==f.text) (a.hearsay??={})[f.id]=version;
  if (a.known.length>160) {
    const forgotten=a.known.shift()!;
    if(a.hearsay)delete a.hearsay[forgotten];
  }
}
const byFact = new WeakMap<Report[],Map<string,Report>>();
function hear(w:World,f:Fact,via:string,confirmed:boolean,text=f.text) {
  let reports = byFact.get(w.reports);
  if (!reports || reports.size !== w.reports.length) {
    reports = new Map(w.reports.map(r => [r.fact,r]));
    byFact.set(w.reports,reports);
  }
  const old=reports.get(f.id);
  if (old?.confirmed || (old && !confirmed)) return false;
  if (old) Object.assign(old,{text,via,confirmed,at:w.hour});
  else {
    const r={fact:f.id,text,at:w.hour,via,confirmed};
    w.reports.push(r);
    reports.set(f.id,r);
  }
  learn(w,w.player,f,text);
  if(confirmed) delete current(w).hearsay?.[f.id];
  return true;
}
function spread(w:World,f:Fact) {
  if(!enabled(w,'messaging')) return;
  const links = new Map<string, string[]>();
  for (const road of w.rules.roads) if (!road.closed) {
    for (const [from, to] of [[road.from, road.to], [road.to, road.from]]) {
      const list = links.get(from);
      if (list) list.push(to);
      else links.set(from, [to]);
    }
  }
  const seen=new Set([f.site]);
  const queue=[{site:f.site,hops:0}];
  for (const {site,hops} of queue) for(const name of links.get(site) ?? []){
    if (seen.has(name)) continue;
    seen.add(name);
    queue.push({site:name,hops:hops+1});
    w.arrivals.push({fact:f.id,site:name,hops:hops+1,at:w.hour+w.rules.signal.hoursPerHop*(hops+1)});
  }
}
export function record(w:World, input:Entry):Fact {
  const witnesses=localAudience(w,input.site,[...(input.subjects??[]),...(input.actor?[input.actor]:[])],w.seq).map(a=>a.id);
  const f:Fact={id:uid(w,'f'),at:w.hour,subjects:[],personal:input.actor===w.player,witnesses,...input};
  w.facts.push(f);
  for (const id of witnesses) learn(w,id,f);
  if(f.actor===w.player || witnesses.includes(w.player)) hear(w,f,f.personal?'亲历':'目击',true);
  spread(w,f);
  return f;
}

export function deliver(w:World) {
  if (!w.arrivals.length) return;
  const due=w.arrivals.filter(a=>a.at<=w.hour);
  if(!due.length) return;
  w.arrivals=w.arrivals.filter(a=>a.at>w.hour);
  const ids=new Set(due.map(a=>a.fact));
  const facts=new Map<string,Fact>();
  for(let i=w.facts.length-1;i>=0 && facts.size<ids.size;i--) {
    const f=w.facts[i]; if(ids.has(f.id)) facts.set(f.id,f);
  }
  const indexed = indexes.has(w);
  if (!indexed) indexResidents(w, Object.values(w.agents));
  for (const a of due) {
    const f=facts.get(a.fact);
    if (!f) continue;
    const hash=(Math.imul(Number.parseInt(f.id.slice(1),10)+a.hops,2654435761)>>>0)/4294967296;
    const distorted=hash < 1-Math.pow(1-w.rules.signal.distortion,a.hops);
    const version=distorted ? f.site+'的消息有出入，传闻当地遇到了变故。' : f.text;
    for (const resident of localAudience(w,a.site,f.subjects,Number.parseInt(f.id.slice(1),10)||0)) learn(w,resident.id,f,version);
    if(current(w).site===a.site) hear(w,f,w.rules.terms.medium+' · '+a.hops+' 跳',false,version);
  }
  if (!indexed) clearResidents(w);
}

export function verifyLocal(w:World) {
  let n=0;
  for (const f of w.facts.filter(f=>f.site===current(w).site).slice(-40)) if (hear(w,f,'实地查证',true)) n++;
  return n;
}
export function exchangeNews(w:World,id:string) {
  const a=w.agents[id]; if(!a?.alive || a.site!==current(w).site) return 0;
  let n=0;
  for (const f of w.facts.filter(f=>a.known.includes(f.id)).slice(-24)){
    const witness=f.witnesses.includes(id);
    if (hear(w,f,a.name+(witness?'亲见':'转述'),witness,witness?f.text:a.hearsay?.[f.id]??f.text)) n++;
  }
  for (const f of w.facts.filter(f=>current(w).known.includes(f.id)).slice(-12)) learn(w,id,f,current(w).hearsay?.[f.id]??f.text);
  return n;
}

type Seed = {site:string;title:string;sides:string[];days:number;urgent?:boolean;resource?:string;cause?:string};
export function openEvent(w:World,seed:Seed):Incident {
  const {days,urgent=false,...rest}=seed;
  const e:Incident={...rest,id:uid(w,'e'),opened:w.hour,deadline:w.hour+days*period(w),severity:1,urgent};
  w.events.push(e);
  record(w,{site:e.site,text:e.title,incident:e.id,source:e.cause,subjects:e.sides,personal:e.site===current(w).site && e.sides.includes(w.player)});
  triggerMechanisms(w,'event',{event:e.id,site:e.site,actor:e.sides[0],target:e.sides[1]});
  return e;
}
export function knownEvents(w:World) {
  const known=new Set(w.reports.map(r=>r.fact));
  const ids=new Set(w.facts.filter(f=>f.incident && known.has(f.id)).map(f=>f.incident));
  return w.events.filter(e=>ids.has(e.id));
}

export function visit(w:World) {
  const a=current(w);
  const s=w.sites[a.site], before=w.visits[s.name];
  if (before) {
    const changes:string[]=[];
    function compare(name:string, old:number|string, next:number|string) {
      if(old!==next) changes.push(name+' '+old+' → '+next);
    }
    compare('状况',before.condition,s.condition);
    compare('规模',before.population,s.population);
    if(enabled(w,'innovation')) compare('技术',before.tech,s.tech);
    if (s.institution) compare('制度',before.institution,s.institution);
    for(const k of Object.keys(s.stock)) compare(k,before.stock[k]??0,s.stock[k]);
    record(w,{site:s.name,actor:a.id,text:'重返'+s.name+'，距上次到访 '+(w.hour-before.at)+' 小时。'+(changes.join('，')||'眼前景象依旧。')});
  }
  w.visits[s.name]={at:w.hour,condition:s.condition,stock:{...s.stock},tech:s.tech,population:s.population,institution:s.institution};
  for (const e of w.events) if (!e.outcome && e.site===s.name) {
    const f=w.facts.find(f=>f.incident===e.id);
    if(f) hear(w,f,'到访',true);
  }
}
