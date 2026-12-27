import { book } from './fixture';

/** Two independent loads. The crowded configuration exercises every import list.
 * The long run keeps all individuals but isolates the scheduler from event storms. */
export function largeBook(century=false) {
  const b=book();
  const list=<T>(n:number,make:(i:number)=>T)=>Array.from({length:n},(_,i)=>make(i));
  const site=(i:number)=>'位置'+(i%140);
  b.title='规模验证';
  b.calendar={hoursPerDay:24,daysPerMonth:30,monthsPerYear:12};
  b.features=century?['learning','production','aging']:['learning','production','organizations'];
  b.species=list(140,i=>({name:'类型'+i,abilities:['聚合']}));
  b.sites=list(140,i=>({...structuredClone(b.sites[0]),name:site(i),supply:{丝:3},demand:{丝:3}}));
  b.roads=b.sites.flatMap((s,i)=>list(4,j=>({from:s.name,to:site(i+j+1),hours:j+2})));
  b.actors=list(1050,i=>({...structuredClone(b.actors[0]),name:'个体'+i,site:site(i),species:'类型'+(i%140)}));
  b.groups=century?[]:list(140,i=>({name:'组合'+i,site:site(i),purpose:'联结',members:['个体'+i]}));
  b.tensions=century?[]:list(140,i=>({title:'变动'+i,site:site(i),sides:['组合'+i],days:30}));
  if(!century) {
    b.roles.push(...list(300,i=>({...b.roles[0],name:'角色'+i})));
    b.recipes.push(...list(300,i=>({...b.recipes[0],name:'配方'+i})));
    b.abilities.push(...list(300,i=>({...b.abilities[0],name:'能力'+i})));
    b.laws=list(300,i=>({verb:'give' as const,site:site(i),reason:'规则'+i}));
    b.species[0].abilities=b.abilities.map(a=>a.name);
  }
  return b;
}
