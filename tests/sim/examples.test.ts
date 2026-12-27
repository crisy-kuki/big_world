import { it, expect } from 'vitest';
import on from '../../docs/examples/transfer-on.json';
import off from '../../docs/examples/transfer-off.json';
import { current } from '@/sim/model';
import { runText } from '@/sim/play';
import { loadSnapshot } from '@/sim/snapshot';
import { createSimulation } from '@/sim/start';

it('文档中的两本规则书可直接导入，只有启用的一本允许授权与执行',()=>{
  const initial=createSimulation(on,'example');
  const denied=createSimulation(off,'example');
  expect(()=>runText(denied,'请求授权 传递记录 甲二')).toThrow('已停用');
  expect(()=>runText(initial,'共忆 甲二')).toThrow('授权');
  const w=runText(initial,'请求授权 传递记录 甲二');
  const copy=loadSnapshot(JSON.parse(JSON.stringify(w)));
  const done=runText(copy,'共忆 甲二，然后等待 2 小时');
  expect(done).toEqual(runText(w,'共忆 甲二，然后等待 2 小时'));
  expect(done.events.some(e=>e.title==='核实来源')).toBe(true);
  expect(current(done).assets.份额).toBe(1);
  expect(current(done).knowledge).toContain('方法甲');
  expect(current(denied).knowledge).toHaveLength(0);
});
