import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, it } from 'vitest';
import LocalScene from '@/ui/sim/LocalScene.vue';
import { createSimulation } from '@/sim/start';
import type { World } from '@/sim/model';
import { book, fixture } from './fixture';

const render = (world: World) => renderToString(createSSRApp({render: () => h(LocalScene, {world})}));

it('转任、私下授业及身份容量在当地入口受到同一套约束',async()=>{
  const w=fixture();
  w.rules.roles.push({name:'观察者',level:0,bonus:0});
  w.agents.弦.knowledge.push('链接');
  w.agents.弦.bonds.初=50;
  const initial=await render(w);
  expect(initial).toContain('向弦学习 链接');
  expect(initial).toContain('改任并退出原身份');
  w.rules.laws.push({verb:'drop',reason:'不可卸任'},{verb:'teach',reason:'不可传授'});
  for(let i=2;i<256;i++) w.rules.roles.push({name:'类别'+i,level:0,bonus:0});
  const restricted=await render(w);
  expect(restricted).not.toContain('向弦学习 链接');
  expect(restricted).not.toContain('改任并退出原身份');
  expect(restricted).toContain('新身份名称');
  expect(restricted).toContain('兼任 观察者');
});

it('周边显示邻接路径、现场对象与规则支持的操作，隐藏远方行踪和秘密',async () => {
  const w = fixture();
  w.agents.线.name = '远方的唯一标记';
  const html = await render(w);
  for (const word of ['甲','乙','9 小时','弦','制网','聚合','编织','编者','左','丝','买入','卖出']) {
    expect(html).toContain(word);
  }
  for (const word of ['远方的唯一标记','记号','交换之争']) expect(html).not.toContain(word);
});

it('只存在一个地点、一名角色且无经济和成长模块的世界仍可以调查',async () => {
  const b = book();
  b.features=[];b.actors=[b.actors[0]]; b.sites=[b.sites[0]];b.roads=[];
  b.species=[{name:'序列',abilities:[]}];b.groups=[];b.tensions=[];
  b.actors[0].roles=[];b.roles=[];b.abilities=[];b.recipes=[];delete b.currency;
  const html = await render(createSimulation(b,'neutral'));
  expect(html).toContain('调查');
  for (const term of ['训练','结伴','买入','卖出','交换','身份','创立','组织','技艺','建立','年龄','金钱','库存','人类']) {
    expect(html).not.toContain(term);
  }
});

it('无货币时提供以物易物，并显示当地不可执行的法律原因',async () => {
  const w = fixture();
  delete w.rules.currency;
  w.rules.laws.push({verb:'move',site:'甲',reason:'通行中断'});
  const html = await render(w);
  expect(html).toContain('换取');
  expect(html).toContain('通行中断');
  expect(html).not.toContain('买入');
});

it('改制入口展示目标制度与适用限制，若没有技术演化则隐藏',async () => {
  const w=fixture();
  w.rules.laws.push({verb:'trade',institution:'分立',reason:'尚未建立交换渠道'});
  const html=await render(w);
  expect(html).toContain('改制为分立');
  expect(html).toContain('尚未建立交换渠道');
  expect(html).not.toContain('class="reason">尚未建立交换渠道');
  w.rules.features=w.rules.features.filter(f=>f!=='innovation');
  expect(await render(w)).not.toContain('改制为分立');
});
