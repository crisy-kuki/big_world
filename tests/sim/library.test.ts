import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { expect, it } from 'vitest';
import { library } from '@/sim/library';
import { fixture, book } from './fixture';
import { runText } from '@/sim/play';
import { loadSnapshot } from '@/sim/snapshot';
import { fromOutline } from '@/sim/author';
import { aiContext, readSuggestion } from '@/ai/simulation';

it('v1 原行可无损迁移，主分片丢失时能直接从列表恢复备份',async()=>{
  const name='recover-v1';
  const v1=await openDB(name,1,{upgrade(db){
    db.createObjectStore('runs',{keyPath:'id'});
    db.createObjectStore('books',{keyPath:'title'});
  }});
  await v1.put('runs',{id:'original',title:'原档',revision:1,world:{...fixture(),version:1,rules:book()}});
  await v1.put('books',book());
  v1.close();
  const db=library(name);
  const first=await db.read('original');
  expect(first.world).toEqual(fixture());
  expect(await db.books()).toEqual([book()]);
  const next=await db.write(runText(first.world,'调查'),first.edition);
  const disk=await openDB(name);
  await disk.delete('parts','original/'+next.edition.revision+'/0');
  disk.close();
  await expect(db.read('original')).rejects.toThrow('分片缺失');
  await expect(db.restore(first.edition)).rejects.toThrow('其他窗口');
  const restored=await db.restore((await db.list())[0]);
  expect(restored.world).toEqual(first.world);
  expect(await db.read('original')).toEqual(restored);
});

it('规则书可回滚，时间线跨分片与连续检查点恢复时仍保留操作前版本',async()=>{
  const db=library('chunks-v2');
  const b=book();await db.keep(b);
  await db.keep({...b,description:'改动'});
  await db.restoreBook(b.title);
  expect(await db.books()).toEqual([b]);
  const w=fixture();
  w.agents.初.memories=Array.from({length:300},(_,i)=>i+'字'.repeat(3000));
  const initial=await db.write(w);
  const next=await db.write(runText(w,'调查'),initial.edition);
  const checkpoint=await db.write(runText(next.world,'调查'),next.edition,false,true);
  const restored=await db.write(checkpoint.world,checkpoint.edition,true);
  expect(restored.world).toEqual(initial.world);
  expect((await db.read(initial.edition.id)).world).toEqual(initial.world);
});

it('工坊离线组合多物种，拒绝不会执行的自造模块',()=>{
  const b=fromOutline('名称：场\n物种：一、二\n地点：卷、页\n个体：起、承\n技能：转\n模块：学习与传授、交接');
  expect(b.actors[1].species).toBe('二');
  expect(b.currency).toBeUndefined();
  const free=fromOutline('名称：场\n寿命：无限\n货币：无');
  expect(free.currency).toBeUndefined();
  expect(free.species[0].lifespan).toBeUndefined();
  expect(()=>fromOutline('模块：虚构规则')).toThrow();
});
it('时间线与规则书独立保存，恢复上一步并拒绝另页旧写入',async()=>{
  const db=library('test-world-rules');
  await db.keep(book());
  expect(await db.books()).toEqual([book()]);
  const first=await db.write(fixture());
  const second=await db.write(runText(first.world,'前往 乙'),first.edition);
  await expect(db.write(first.world,first.edition)).rejects.toThrow();
  const back=await db.write(second.world,second.edition,true);
  expect(back.world).toEqual(first.world);
  expect(await db.read(back.edition.id)).toEqual(back);
  expect(()=>loadSnapshot({...back.world,player:'不存在'})).toThrow();
});
it('AI 只接收可见信息和已追踪事件，不能直接写入奖励、秘密和远地候选事件',()=>{
  const w=fixture();
  w.agents['末'].secret='远方密文';w.tracked=w.events[0].id;
  expect(JSON.stringify(aiContext(w))).not.toContain('远方密文');
  expect(aiContext(w).tracked?.title).toBe('交换之争');
  expect(()=>readSuggestion(w,{commands:['调查'],assets:{点:100}})).toThrow();
  expect(()=>readSuggestion(w,{commands:[],event:{title:'伪造',sides:['末'],days:2}})).toThrow();
  const candidate=readSuggestion(w,{commands:['前往 乙','调查']});
  expect(candidate.commands).toHaveLength(2);
  expect(w.hour).toBe(0);
});
