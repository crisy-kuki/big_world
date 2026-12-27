import { expect, it } from 'vitest';
import { largeBook } from './scaleFixture';
import { createSimulation } from '@/sim/start';
import { loadSnapshot } from '@/sim/snapshot';
import { checkCapacity, checkFileBytes, checkText } from '@/sim/limits';
import { runText } from '@/sim/play';

it('上千个体、大地图、组织和长列表能实际开局、行动、存读，全量保留',()=>{
  const b=largeBook();
  const w=runText(createSimulation(b,'crowd'),'调查');
  const copy=loadSnapshot(JSON.parse(JSON.stringify(w)));
  expect(Object.keys(copy.agents)).toHaveLength(1050);
  expect(Object.keys(copy.sites)).toHaveLength(140);
  expect(Object.keys(copy.groups)).toHaveLength(140);
  expect(copy.events).toHaveLength(140);
  expect(copy.rules.species).toHaveLength(140);
  expect(copy.rules.roads).toHaveLength(560);
  expect(copy.rules.species[0].abilities).toHaveLength(301);
  expect(copy.rules.laws).toHaveLength(300);
  expect(copy.rules.recipes).toHaveLength(301);
  expect(copy.rules.roles).toHaveLength(301);
  expect(copy).toEqual(w);
});
it('输入、文件和展开预算分别诊断，不默默裁切数据',()=>{
  expect(()=>checkText('测'.repeat(400000))).toThrow('输入超过');
  expect(()=>checkFileBytes(129*1024*1024)).toThrow('文件超过');
  const b=largeBook();
  b.skills=Array.from({length:8500},(_,i)=>String(i));
  expect(()=>checkCapacity(b)).toThrow('初始展开');
});
it('合法长目标和调查得出的长库存记录都能存读',()=>{
  const b=largeBook(true);
  b.actors=b.actors.slice(0,3);
  b.actors[0].desire='持续'.repeat(13000);
  b.resources.push(...Array.from({length:3500},(_,i)=>'来源'+i));
  b.sites[0].stock=Object.fromEntries(b.resources.map(n=>[n,100]));
  const w=runText(createSimulation(b,'wide'),'调查');
  expect(w.facts.at(-1)!.text.length).toBeGreaterThan(20000);
  expect(loadSnapshot(JSON.parse(JSON.stringify(w)))).toEqual(w);
});
