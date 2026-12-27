import { current, type World } from './model';

/** Rebuild from live road flags on each leg. Equal distances follow declaration order. */
export function routeTo(w:World,from:string,to:string) {
  if(!Object.hasOwn(w.sites,to)) throw new Error('目的地不存在 · '+to);
  if(from===to)return [];
  const allowed=w.rules.species.find(s=>s.name===current(w).species)?.habitats;
  const edges=new Map<string,{name:string;hours:number}[]>();
  function edge(a:string,b:string,hours:number) {
    if(allowed?.length&&!allowed.includes(w.sites[b].terrain))return;
    const list=edges.get(a)??[];
    list.push({name:b,hours});edges.set(a,list);
  }
  for(const r of w.rules.roads)if(!r.closed){edge(r.from,r.to,r.hours);edge(r.to,r.from,r.hours);}
  const costs=new Map([[from,0]]);
  const pending=new Set([from]);
  const previous=new Map<string,{from:string;hours:number}>();
  while(pending.size) {
    let at='',best=Infinity;
    for(const k of pending) if(costs.get(k)!<best){at=k;best=costs.get(k)!;}
    pending.delete(at);
    if(at===to)break;
    if(w.rules.laws.some(l=>l.verb==='move' && (!l.site||l.site===at) &&
      (!l.institution||l.institution===w.sites[at].institution) && (!l.exceptRole||!current(w).roles.includes(l.exceptRole))))continue;
    for(const e of edges.get(at)??[]) {
      const cost=best+e.hours;
      if(cost>=(costs.get(e.name)??Infinity))continue;
      costs.set(e.name,cost);previous.set(e.name,{from:at,hours:e.hours});pending.add(e.name);
    }
  }
  if(!previous.has(to))throw new Error('没有开放且符合生境与通行规则的路径 · '+from+' → '+to);
  const route:{name:string;hours:number}[]=[];
  let pos=to;
  while(pos!==from) {
    const edge=previous.get(pos)!;
    route.push({name:pos,hours:edge.hours});pos=edge.from;
  }
  return route.reverse();
}
