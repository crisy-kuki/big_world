import { expect, it } from 'vitest';
import { book,fixture } from './fixture';
import { createSimulation } from '@/sim/start';
import { loadSnapshot } from '@/sim/snapshot';
import { parseBook } from '@/sim/rules';
import { current, period, year } from '@/sim/model';
import { addGoal, takeOver, transfer, act, runText, resume } from '@/sim/play';
import { goalPlan, cancelQueue, runBatch, previewPlan, editQueue } from '@/sim/queue';
import { parseActions } from '@/sim/actions';
import { openEvent } from '@/sim/history';
import { upgradeBook, renameDefinition } from '@/sim/versions';

it('导入的超大目标在展开前诊断预算，不影响实际行动计数',()=>{
 const w=fixture();
 const goal=addGoal(w,'追查','inspect','',1);
 goal.required=Number.MAX_SAFE_INTEGER;
 const saved=loadSnapshot(JSON.parse(JSON.stringify(w)));
 expect(()=>goalPlan(saved,goal.id)).toThrow('分批');
 expect(current(runText(saved,'调查')).objectives[0].progress).toBe(1);
});

it('世界规则在旅行途中封路，立即从原地改道，跨检查点不多计时',()=>{
 const b=book();b.features=['environment'];b.groups=[];b.tensions=[];
 b.roads=[{from:'甲',to:'丙',hours:16},{from:'甲',to:'乙',hours:10},{from:'乙',to:'丙',hours:9}];
 b.mechanisms=[{name:'通行变化',enabled:true,trigger:'day',cooldown:100,
   effects:[{kind:'route',from:'甲',to:'丙',closed:true}]}];
 const w=createSimulation(b,'routes');
 const done=runText(w,'前往 丙');
 expect(done.hour).toBe(12+10+9);
 expect(done.visits.乙).toBeDefined();
 const mid=runBatch(w,{type:'start',intents:parseActions(w,'前往 丙')},{days:1,steps:5});
 expect(resume(loadSnapshot(JSON.parse(JSON.stringify(mid))))).toEqual(done);
 const id=Object.keys(w.rules.refs!).find(k=>w.rules.refs![k]==='丙')!;
 expect(renameDefinition(w.rules,id,'新地点').mechanisms![0].effects[0]).toMatchObject({to:'新地点'});
});

it('生产目标自动补齐训练、身份、当地学习、跨区寻路和物资前提',()=>{
 const b=book();b.features=['learning','production'];b.tensions=[];b.groups=[];
 b.actors[0].roles=[];b.actors[0].knowledge=[];
 b.sites[2].terrain='异地';b.roles[0].level=4;
 b.recipes[0]={...b.recipes[0],skill:undefined,role:'编者',knowledge:'交叠',terrain:'异地'};
 const w=createSimulation(b,'goal');
 const g=addGoal(w,'独自制网','produce','制网',1);
 const plan=goalPlan(w,g.id);
 expect(plan.map(c=>c.verb)).toEqual(['train','train','adopt','learn','move','produce']);
 expect(previewPlan(w,plan).steps.at(-1)?.cost).toEqual({丝:2});
 const result=act(w,plan);
 expect(current(result).objectives[0].complete).toBe(true);
 expect(current(result).site).toBe('丙');
 expect(current(w).skills.编织).toBe(2);
});

it('紧急介入可跨多批存读，遇阻保留已做步骤，完成后回到原中断点',()=>{
 const w=fixture();w.rules.features=['learning'];
 openEvent(w,{site:'甲',title:'介入',sides:['初'],days:100,urgent:true});
 const paused=runText(w,'等待 5 天');
 const cmds=Array(34).fill('调查').concat('赠送 未知 丝 1');
 const partial=runBatch(paused,{type:'start',intents:parseActions(paused,cmds.join('，'))});
 expect(partial.queue?.cursor).toBe(32);
 const blocked=runBatch(loadSnapshot(JSON.parse(JSON.stringify(partial))),{type:'continue'});
 expect(blocked.queue?.status).toBe('blocked');
 expect(blocked.hour).toBe(68);
 const back=resume(editQueue(blocked,parseActions(blocked,'调查')));
 expect(back.paused).toEqual(paused.paused);
 expect(back.queue).toEqual(paused.queue);
 expect(resume(back).hour).toBe(70+5*period(w));
 expect(cancelQueue(partial).paused).toEqual(paused.paused);
});

it('v1 存档升级不重掷，地点改名沿用稳定引用，同种子重放一致',()=>{
 const b=upgradeBook(book());
 const id=Object.keys(b.refs!).find(id=>b.refs![id]==='乙')!;
 const renamed=renameDefinition(b,id,'新址');
 expect(renamed.refs![id]).toBe('新址');
 expect(renamed.roads[0].to).toBe('新址');
 expect(parseBook(renamed).actors[2].site).toBe('新址');
 const original=fixture();
 const v1=JSON.parse(JSON.stringify(original)); v1.version=1; v1.rules=book();
 const upgraded=loadSnapshot(v1);
 expect(upgraded.version).toBe(2);
 expect(runText(upgraded,'调查')).toEqual(runText(original,'调查'));
 expect(()=>loadSnapshot({...v1,version:123})).toThrow();
});
it('可跨过原先两个时间上限，日常、分块与单次推进一致',()=>{
 const b=book();b.features=[];b.tensions=[];b.groups=[];
 const w=createSimulation(b,'long');
 const a=runText(w,'等待 50001 天');
 expect(a.hour).toBe(50001*period(a));
 expect(runText(w,'等待 101 年').hour).toBe(101*year(w));
 expect(runText(runText(w,'等待 10 天'),'等待 49991 天')).toEqual({...a,facts:expect.any(Array),seq:expect.any(Number),agents:expect.any(Object),reports:expect.any(Array)});
});
it('13 步以上计划经由多段路径，检查点和读档续行均无重复扣费',()=>{
 const w=fixture();w.rules.features=['learning'];
 const actions=parseActions(w,'前往 丙，'+Array(15).fill('调查').join('，'));
 expect(previewPlan(w,actions).steps[0].route).toEqual(['乙','丙']);
 const partial=runBatch(w,{type:'start',intents:actions},{steps:3,days:4});
 expect(partial.queue).toBeDefined();
 const second=runBatch(loadSnapshot(JSON.parse(JSON.stringify(partial))),{type:'continue'},{steps:30,days:50});
 expect(second.queue).toBeUndefined();
 expect(second.hour).toBe(9+6+15*2);
 expect(current(second).site).toBe('丙');
 expect(second).toEqual(act(w,actions));
});
it('到达途中可遇紧急事件，恢复时绕过已封闭的路，因不可行的步骤暂停并保留成果',()=>{
 const w=fixture();w.rules.features=['learning'];
 w.rules.sites.push({...structuredClone(w.rules.sites[0]),name:'丁'});
 w.sites.丁={...structuredClone(w.sites.甲),name:'丁'};
 w.rules.roads.push({from:'乙',to:'丁',hours:7},{from:'丁',to:'丙',hours:8});
 openEvent(w,{site:'乙',title:'途中',sides:['线'],days:3,urgent:true});
 const mid=runText(w,'前往 丙，然后训练 编织，然后赠送 不在场者 丝 3');
 expect(current(mid).site).toBe('乙');expect(mid.paused).toBeDefined();
 mid.rules.roads[1].closed=true;
 const after=resume(loadSnapshot(JSON.parse(JSON.stringify(mid))));
 expect(current(after).site).toBe('丙');expect(after.hour).toBe(9+7+8+3);
 expect(after.queue?.status).toBe('blocked');expect(current(after).skills.编织).toBe(3);
 const finish=runBatch(editQueue(after,parseActions(after,'调查')),{type:'continue'});
 expect(finish.queue).toBeUndefined();
 expect(finish.hour).toBe(after.hour+2);
});
it('已生效的长行动不能靠取消队列、交接或跨界逃掉时间',()=>{
 const w=fixture(); w.rules.abilities[0].hours=120; w.rules.features=['succession','crossing'];
 const mid=runBatch(w,{type:'start',intents:parseActions(w,'使用 聚合，然后调查')},{days:1,steps:3});
 const kept=cancelQueue(loadSnapshot(JSON.parse(JSON.stringify(mid))));
 expect(kept.queue?.steps).toHaveLength(1);
 expect(()=>takeOver(kept,'弦',[])).toThrow('完成');
 expect(()=>transfer(kept,fixture())).toThrow('完成');
 const done=resume(kept);
 expect(done.hour).toBe(120);
 expect(current(done).assets.网).toBe(2);
 expect(current(done).assets.丝).toBe(7);
 expect(done.queue).toBeUndefined();
});
it('同一长等待按小时分批、自动存读或一次结算，全部事件、时钟和随机流一致',()=>{
 const w=fixture();w.rules.features=['learning','production','messaging','aging','innovation'];
 const intents=parseActions(w,'等待 105 年');
 const all=runBatch(w,{type:'start',intents},{days:3000,steps:32});
 let copy=runBatch(w,{type:'start',intents},{days:51,steps:1});
 while(copy.queue?.status==='running')
   copy=runBatch(loadSnapshot(JSON.parse(JSON.stringify(copy))),{type:'continue'},{days:51,steps:1});
 expect(copy).toEqual(all);
});
