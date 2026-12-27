import { describe,it,expect } from 'vitest';
import {book} from './fixture';
import {parseBook} from '@/sim/rules';
import {createSimulation} from '@/sim/start';
import {loadSnapshot} from '@/sim/snapshot';
import {current,type World} from '@/sim/model';
import {runText} from '@/sim/play';
import {previewPlan} from '@/sim/queue';
import {parseActions} from '@/sim/actions';
import {readSuggestion} from '@/ai/simulation';
import {archiveHistory} from '@/sim/memory';
import {record} from '@/sim/history';
import {parseMechanism,performMechanism,triggerMechanisms,expireMechanisms,setMechanismEnabled,nextMechanismTime,mechanismSuggestions} from '@/sim/mechanisms';

const rule = {
  name:'接续',enabled:true,trigger:'manual',aliases:['共忆'],target:true,consent:0,hours:2,cooldown:6,
  cost:{丝:1}, when:{all:[{kind:'role',key:'编者'}],any:[{kind:'species',key:'序列'},{kind:'bond',min:10}]},
  effects:[{kind:'transfer',key:'链接'},{kind:'status',key:'连接中',hours:4},{kind:'bond',delta:4},
    {kind:'event',title:'后继请求',days:2,delay:3}],
};
function setup(rules:unknown[]=[rule]){
  const b=book();
  b.actors[1].knowledge.push('链接');
  return createSimulation({...b,mechanisms:rules},'双向');
}
function go(w:World,text:string){
  const intent=parseMechanism(w,text);
  if(!intent)throw new Error('未知命令');
  return performMechanism(w,intent);
}

describe('按包加载机制',()=>{
  it('延迟事件的行动来源跨越历史压缩、读档和触发仍可查证',()=>{
    const w=setup([{name:'延后',enabled:true,trigger:'action',when:{verb:'inspect'},
      effects:[{kind:'event',title:'已到时',days:1,delay:50}]}]);
    w.rules.features=[];
    const after=runText(w,'调查');
    const ref=after.mechanismState!.pending[0].source;
    for(let i=0;i<2700;i++)record(after,{site:'甲',actor:'初',text:'日常'+i});
    archiveHistory(after);
    const done=runText(loadSnapshot(JSON.parse(JSON.stringify(after))),'等待 51 小时');
    expect(done.events.find(e=>e.title==='已到时')?.cause).toBe(ref);
    expect(done.facts.some(f=>f.id===ref)).toBe(true);
  });
  it('冷却随实际与预览时钟走，停用再启用或重读都不会清空',()=>{
    const w=setup([{name:'返回值',enabled:true,trigger:'manual',hours:1,cooldown:10,effects:[{kind:'asset',key:'网',delta:1}]}]);
    const commands=['返回值','等待 12 小时','返回值'];
    const preview=previewPlan(w,parseActions(w,commands.join('，')));
    expect(preview.hours).toBe(14);
    expect(readSuggestion(w,{commands}).commands).toEqual(commands);
    const off=setMechanismEnabled(runText(w,'返回值'),'返回值',false);
    const on=setMechanismEnabled(loadSnapshot(JSON.parse(JSON.stringify(off))),'返回值',true);
    expect(()=>runText(on,'返回值')).toThrow('冷却');
    expect(runText(w,commands.join('，')).hour).toBe(preview.hours);
  });
  it('实机行动触发后续事件链，拒绝跨多个规则构成的循环',()=>{
    const start={name:'提出',enabled:true,trigger:'manual',effects:[{kind:'event',title:'一次',days:4}]};
    const middle={name:'扩散',enabled:true,trigger:'event',when:{event:'一次'},effects:[{kind:'event',title:'二次',days:3}]};
    const end={name:'反应',enabled:true,trigger:'event',when:{event:'二次'},effects:[{kind:'asset',key:'网',delta:2}]};
    const w=setup([start,middle,end]);
    const after=runText(w,'提出');
    expect(current(after).assets.网).toBe(3);
    expect(after.events.filter(e=>e.title==='二次')).toHaveLength(1);
    expect(()=>setup([start,middle,{...end,effects:[{kind:'event',title:'一次',days:3,delay:5}]}])).toThrow(/循环/);
  });

  it('角色筛选、身份和法律均能限制自定义效果，数量参数与时钟重放一致',()=>{
    const m={name:'联结',enabled:true,trigger:'manual',aliases:['接入'],maxAmount:4,cost:{丝:1},hours:2,cooldown:3,
      effects:[{kind:'asset',key:'网',delta:2},{kind:'status',key:'活动',hours:4}]};
    const w=setup([m]);
    const after=runText(w,'接入 2');
    expect(after.hour).toBe(2);
    expect(current(after).assets).toMatchObject({网:5,丝:6});
    expect(()=>runText(after,'接入 3')).toThrow(/冷却/);
    expect(()=>runText(w,'接入 7')).toThrow(/倍率/);
    const done=runText(loadSnapshot(JSON.parse(JSON.stringify(after))),'等待 2 小时');
    expect(done.mechanismState?.statuses).toEqual([]);
    expect(done).toEqual(runText(after,'等待 2 小时'));
    done.rules.laws.push({verb:'use',reason:'仅供观察'});
    expect(()=>runText(done,'联结')).toThrow(/仅供观察/);
    expect(()=>setup([{...m,target:true,effects:[{kind:'bond',who:'target',delta:100}]}])).toThrow(/授权/);
  });
  it('一次同意后转移具体知识，关闭机制后命令无效，读档后同籽重放一致',()=>{
    const w=setup(),peer=w.agents.弦;
    peer.memories.push('核对链接过程所得的记忆');
    expect(()=>go(w,'共忆 弦')).toThrow(/授权/);
    expect(mechanismSuggestions(w)).toContain('请求授权 接续 弦');
    expect(go(w,'请求授权 接续 弦').success).toBe(true);
    const restored=loadSnapshot(JSON.parse(JSON.stringify(w)));
    for(const x of [w,restored]){
      expect(go(x,'共忆 弦')).toMatchObject({hours:2,success:true});
      expect(current(x).knowledge).toContain('链接');
      expect(current(x).memories.some(m=>m.includes('核对链接'))).toBe(true);
      expect(current(x).assets.丝).toBe(7);
      expect(nextMechanismTime(x)).toBe(3);
      x.hour=3;expireMechanisms(x);
      expect(x.events.some(e=>e.title==='后继请求')).toBe(true);
      x.hour=7;expireMechanisms(x);
      expect(()=>go(x,'共忆 弦')).toThrow(/授权/);
    }
    expect(w).toEqual(restored);
    const off=setMechanismEnabled(setup(),'接续',false);
    expect(()=>go(off,'共忆 弦')).toThrow();
    expect(current(off).knowledge).not.toContain('链接');
    expect(mechanismSuggestions(off)).toEqual([]);
  });
  it('自动机制筛选参与者，失手也会付出成本，冷却和限时状态可重放',()=>{
    const a={name:'样例',trigger:'day',enabled:true,scope:'each',when:{all:[{kind:'site',key:'甲'}]},
      cost:{丝:1},check:{skill:'编织',dc:50},cooldown:20,effects:[{kind:'asset',key:'网',delta:2}],
      failure:[{kind:'status',key:'滞留',hours:4}]};
    const b={name:'恢复',trigger:'month',enabled:true,when:{all:[{kind:'status',key:'滞留'}]},
      effects:[{kind:'asset',key:'网',delta:2}]};
    const w=setup([a,b]);
    triggerMechanisms(w,'day');triggerMechanisms(w,'day');
    expect(w.agents.初.assets.丝).toBe(7);
    expect(w.agents.弦.assets.丝).toBe(7);
    expect(w.agents.线.assets.丝).toBe(8);
    triggerMechanisms(w,'month');expect(current(w).assets.网).toBe(3);
    w.hour=4;expireMechanisms(w);triggerMechanisms(w,'month');
    expect(current(w).assets.网).toBe(3);
  });
  it('拒绝脚本、危险键、未知引用和未经授权的记忆访问',()=>{
    for(const invalid of [{...rule,aliases:['探索'],enabled:false},{...rule,script:'arbitrary'},{...rule,consent:undefined},
      {...rule,effects:[{kind:'asset',key:'constructor',delta:100}]},
      {...rule,effects:[{kind:'knowledge',key:'未定义'}]},
      {...rule,effects:[{kind:'eval',text:'arbitrary'}]}]){
      expect(()=>parseBook({...book(),mechanisms:[invalid]})).toThrow(/mechanisms|机制/);
    }
  });
});
