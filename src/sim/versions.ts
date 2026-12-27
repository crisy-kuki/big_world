import type { RuleBook } from './model';
import { parseBook, key } from './rules';

const kinds=['sites','actors','groups','species','roles','abilities','recipes'] as const;
type Kind=typeof kinds[number];

/** References survive sorting and explicit renames. Existing names remain compatible with v1 commands. */
export function assignRefs(b:RuleBook):Record<string,string> {
  const refs={...b.refs};
  for(const k of kinds){
    const included=new Set(b[k].map(o=>o.name));
    const known=new Set<string>();
    for(const [id,name] of Object.entries(refs)) if(id.startsWith(k+'/')) {
      if(!included.has(name) || known.has(name)) throw new Error('稳定引用 '+id+' 失效或重复 · '+name+'。请在引用面板改名。');
      known.add(name);
    }
    let serial=0;
    for(const n of included) if(!known.has(n)){
      while(Object.hasOwn(refs,k+'/'+(++serial))) { /* skip retained identifiers */ }
      refs[k+'/'+serial]=n;
    }
  }
  if(Object.keys(refs).some(id=>!kinds.some(k=>id.startsWith(k+'/')) || !/^[a-z]+\/[1-9]\d*$/.test(id))) throw new Error('无效的稳定引用编号');
  return refs;
}
export function upgradeBook(raw:unknown):RuleBook {
  const b=parseBook(raw);
  return {...b,version:2,refs:assignRefs(b)};
}
export function renameDefinition(book:RuleBook,id:string,name:string):RuleBook {
  const b=upgradeBook(book);
  const kind=id.split('/')[0] as Kind;
  const old=b.refs![id]; const next=key.parse(name);
  if(!old)throw new Error('请选择已有定义');
  if(old===next)return b;
  const swap=(s:string)=>s===old?next:s;
  b[kind].find(o=>o.name===old)!.name=next;
  b.refs![id]=next;
  if(kind==='sites'){
    for(const r of b.roads){r.from=swap(r.from);r.to=swap(r.to);}
    for(const m of b.mechanisms??[])for(const e of [...m.effects,...m.failure??[]])
      if(e.kind==='route'){e.from=swap(e.from);e.to=swap(e.to);}
    for(const x of [...b.actors,...b.groups,...b.tensions])x.site=swap(x.site);
    for(const l of b.laws) if(l.site)l.site=swap(l.site);
  }
  if(kind==='actors') for(const g of b.groups) g.members=g.members.map(swap);
  if(kind==='actors'||kind==='groups') for(const e of b.tensions)e.sides=e.sides.map(swap);
  if(kind==='species') {
    for(const a of b.actors)a.species=swap(a.species);
    const policy=b.lifePolicy;
    if(policy?.compatibility)policy.compatibility=policy.compatibility.map(([a,c])=>[swap(a),swap(c)]);
    if(policy?.bySpecies?.[old]){policy.bySpecies[next]=policy.bySpecies[old];delete policy.bySpecies[old];}
  }
  if(kind==='roles'){
    for(const a of b.actors)a.roles=a.roles.map(swap);
    for(const l of b.laws)if(l.exceptRole)l.exceptRole=swap(l.exceptRole);
    for(const r of b.recipes)if(r.role)r.role=swap(r.role);
  }
  if(kind==='abilities')for(const s of b.species)s.abilities=s.abilities.map(swap);
  const predicateKind=kind==='species'?'species':kind==='sites'?'site':kind==='roles'?'role':undefined;
  if(predicateKind)for(const m of b.mechanisms??[]) {
    for(const p of [...m.when?.all??[],...m.when?.any??[],...m.when?.not??[],...m.effects,...m.failure??[]])
      if('key' in p && p.kind===predicateKind)p.key=swap(p.key);
  }
  return parseBook(b);
}
