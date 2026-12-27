import { expect, it } from 'vitest';
import { book,fixture } from './fixture';
import { current, period, year } from '@/sim/model';
import { advance, addGoal, act, resume, runText, takeOver, transfer } from '@/sim/play';
import { openEvent, knownEvents } from '@/sim/history';
import { loadSnapshot } from '@/sim/snapshot';
import { createSimulation } from '@/sim/start';

it('初始分配上限不会令后续积累和交接损坏存档，不接受无法继续的在途导入',()=>{
  const b=book();
  for(const a of b.actors) a.assets['丝']=1e9;
  b.sites[0].stock['丝']=1e9;
  b.sites[0].supply['丝']=35;
  b.features=['production','succession'];
  const w=createSimulation(b,'abundant');
  advance(w,period(w)*5);
  // Accumulated inventory may exceed the initial allocation even when high stock slows production.
  w.sites['甲'].stock['丝']+=100;
  const after=takeOver(w,'弦',[]);
  expect(loadSnapshot(after).sites['甲'].stock['丝']).toBeGreaterThan(1e9);
  expect(current(loadSnapshot(after)).assets['丝']).toBeGreaterThan(1e9);
  const gift=act(after,[{verb:'give',target:'初',item:'丝',amount:1}]);
  expect(current(gift).assets['丝']).toBe(current(after).assets['丝']-1);
  expect(()=>loadSnapshot({...w,journey:{to:'乙',end:w.hour+1}})).toThrow();
});

it('远地求助在消息抵达后才会打断等待，关闭传播时须亲自到访',()=>{
  for (const connected of [true,false]) {
    const w=fixture();
    if (!connected) w.rules.features=w.rules.features.filter(f=>f!=='messaging');
    const e=openEvent(w,{site:'丙',sides:['末',w.player],title:'请求支援',days:4,urgent:true});
    expect(knownEvents(w)).not.toContain(e);
    advance(w,10,true);
    expect(w.hour).toBe(connected?8:10);
    expect(w.paused?.event).toBe(connected?e.id:undefined);
  }
});

it('按制度禁止行动，切换制度后同一地点恢复可用',()=>{
  const b=book();
  b.laws=[{verb:'inspect',institution:'分立',reason:'拒绝查阅'}];
  const w=createSimulation(b,'rule');
  expect(runText(w,'调查').hour).toBeGreaterThan(0);
  w.sites['甲'].institution='分立';
  expect(()=>runText(w,'调查')).toThrow('拒绝查阅');
});

it('自由行动逐小时结算，去而复返显示变迁，读档后重放完全一致',()=>{
  const w=fixture();
  addGoal(w,'实地查访','inspect','乙',1);
  const s=runText(w,'前往 乙，然后调查');
  expect(current(s).site).toBe('乙');
  expect(current(s).objectives[0].complete).toBe(true);
  expect(current(s).objectives[0].evidence.length).toBeGreaterThan(0);
  const reloaded=loadSnapshot(JSON.parse(JSON.stringify(s)));
  expect(runText(reloaded,'前往 甲')).toEqual(runText(s,'前往 甲'));
  expect(runText(s,'前往 甲').facts.some(f=>f.text.includes('重返甲'))).toBe(true);
  expect(current(w).site).toBe('甲');
});
it('切身变故打断流年，处理或跳过后恢复剩余时间，分段推进和一次推进等价',()=>{
  const w=fixture();
  const e=openEvent(w,{site:'甲',sides:[w.player,'弦'],title:'突变',urgent:true,days:2});
  const end=period(w)*4;
  advance(w,end,true);
  expect(w.paused?.event).toBe(e.id);
  const reloaded=loadSnapshot(JSON.parse(JSON.stringify(w)));
  const s=resume(reloaded);
  expect(s.hour).toBe(end);
  expect(s.events.find(v=>v.id===e.id)?.outcome).toBe('neglect');
  const left=fixture(),right=fixture();
  advance(left,year(left)); for(let i=0;i<20;i++) advance(right,period(right));
  expect(right).toEqual(left);
});
it('被打断的等待在继续完毕后只计一次目标，不启用环境时不会自动迁徙',()=>{
  const w=fixture();
  w.rules.features=['production'];
  const s=w.sites['甲']; s.condition=10; s.pressures=95; s.population=200;
  addGoal(w,'等候','wait','',1);
  openEvent(w,{site:'甲',sides:[w.player],title:'变故',urgent:true,days:2});
  const paused=act(w,[{verb:'wait',amount:year(w)}]);
  expect(current(paused).objectives[0].progress).toBe(0);
  const next=resume(loadSnapshot(JSON.parse(JSON.stringify(paused))));
  expect(current(next).objectives[0].progress).toBe(1);
  expect(next.sites['甲'].population).toBe(200);
});
it('交接可以放弃一项目标，承继另一项并保留自身经历，平行分支互不覆盖',()=>{
  const w=fixture(), a=current(w);
  const first=addGoal(w,'追查','inspect','乙',1);
  addGoal(w,'自学','train','编织',3);
  a.bonds['线']=-45;
  const after=takeOver(w,'弦',[first.id]);
  expect(current(after).objectives.map(g=>g.title)).toEqual(['追查']);
  expect(after.agents['初']).toMatchObject({retired:true,alive:true});
  expect(current(after).assets['丝']).toBeGreaterThan(8);
  expect(current(after).bonds['线']).toBeLessThan(0);
  expect(current(w).assets['丝']).toBe(8);
  const other=book(); other.technology=[]; other.actors.forEach(x=>x.knowledge=[]); other.sites.forEach(x=>x.knowledge=[]);
  const next=transfer(after,createSimulation(other,'elsewhere'));
  expect(current(next).knowledge).toEqual([]);
  expect(next.pastWorlds).toContain(w.rules.title);
  expect(current(after).knowledge).toContain('交叠');
});
it('无寿命、无组织、无货币的单体世界可以跨越数个周期',()=>{
  const b=book();
  b.features=[]; delete b.currency; b.actors=b.actors.slice(0,1); b.tensions=[];b.groups=[];b.actors[0].roles=[];b.roles=[];
  b.recipes=[];b.abilities=[];b.species=[{name:'序列',abilities:[]}];
  const w=createSimulation(b,'only');
  const next=act(w,[{verb:'wait',amount:year(w)*3}]);
  expect(current(next).alive).toBe(true);expect(next.hour).toBe(year(w)*3);
  expect(knownEvents(next)).toEqual([]);
  expect(()=>act(next,[{verb:'found',target:'无'}])).toThrow();
});
