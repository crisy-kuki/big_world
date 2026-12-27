import { expect, it } from 'vitest';
import { book, fixture } from './fixture';
import { parseBook } from '@/sim/rules';
import { createSimulation } from '@/sim/start';
import { current } from '@/sim/model';
import { record, exchangeNews, deliver } from '@/sim/history';
import { takeOver } from '@/sim/play';

it('关闭组织时停用依赖组织的冲突，重新启用仍保留初始配置',()=>{
  const b=book(); b.tensions[0].sides=['左','右'];
  b.features=b.features.filter(f=>f!=='organizations');
  const w=createSimulation(b,'no-groups');
  expect(w.groups).toEqual({});
  expect(w.events).toEqual([]);
  expect(w.rules.tensions).toHaveLength(1);
});

it('转述者与接续者只保留收到的失真内容，不能读出远方真相',()=>{
  const w=fixture();
  w.rules.signal.distortion=1;
  const f=record(w,{site:'丙',text:'尚未公开的事实',actor:'末'});
  w.hour=4;deliver(w);
  for(const copy of [takeOver(w,'线',[]),structuredClone(w)]){
    if(copy.player!=='线'){ current(copy).site='乙';exchangeNews(copy,'线'); }
    const received=copy.reports.find(r=>r.fact===f.id);
    expect(received?.confirmed).toBe(false);
    expect(received?.text).not.toContain('尚未公开的事实');
  }
});
it('接班者收到过前任亲历的消息，接班后仍须区分传下的记录和亲身目击',()=>{
  const w=fixture(); w.rules.signal.distortion=1;
  const f=record(w,{site:'甲',actor:w.player,text:'前任目击的事实'});
  w.hour=4;deliver(w);
  const next=takeOver(w,'线',[]);
  expect(next.reports.find(r=>r.fact===f.id)).toMatchObject({confirmed:false,via:'初留下的记录'});
});

it('拒绝不支持的能力、悬空地点和伪造的对象键，兼容无寿命和无经济的世界',()=>{
  const b=book();
  expect(()=>parseBook({...b,unlimitedPower:true})).toThrow();
  expect(()=>parseBook({...b,features:['wizards']})).toThrow();
  expect(()=>parseBook({...b,roads:[{from:'甲',to:'不存在',hours:1}]})).toThrow();
  expect(()=>parseBook({...b,skills:['constructor']})).toThrow();
  const w=createSimulation({...b,features:[],currency:undefined,roles:[],groups:[],tensions:[],recipes:[],abilities:[],
    species:[{name:'序列',abilities:[]}],actors:b.actors.map(a=>({...a,roles:[]}))},'0');
  expect(current(w).species).toBe('序列');
  expect(w.rules.currency).toBeUndefined();
  expect(w.events).toHaveLength(0);
});
it('远处事实先保留在目击者记忆中，延迟转述可以失真，直接交流可核实',()=>{
  const w=fixture();
  w.rules.signal.distortion=1;
  const f=record(w,{site:'丙',text:'信号消失',actor:'末'});
  expect(w.agents['末'].known).toContain(f.id);
  expect(current(w).known).not.toContain(f.id);
  w.hour+=7; deliver(w);
  expect(w.reports.some(r=>r.fact===f.id)).toBe(false);
  w.hour++; deliver(w);
  expect(w.reports.find(r=>r.fact===f.id)?.confirmed).toBe(false);
  current(w).site='丙'; exchangeNews(w,'末');
  expect(w.reports.find(r=>r.fact===f.id)).toMatchObject({confirmed:true,text:'信号消失'});
});
