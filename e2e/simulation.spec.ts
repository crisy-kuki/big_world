import { test, expect, type Page } from '@playwright/test';
import { book } from '../tests/sim/fixture';

function button(page:Page, name:string) { return page.getByRole('button',{name,exact:true}); }
async function run(page:Page, text:string) {
  await page.getByLabel('自由行动').fill(text);
  await button(page,'执行行动').click();
  await expect(page.getByLabel('自由行动')).toHaveValue('');
}
test('规则书创建、消息和目标、旅行重访、接替和跨界、刷新读档',async({page})=>{
  await page.goto('/');
  await button(page,'世界书与演化模拟').click();
  await expect(page.getByRole('heading',{name:'世界书工坊'})).toBeVisible();
  await page.getByText('编辑全部规则 · JSON').click();
  const editor=page.getByLabel('规则 JSON');
  const b=book();
  await editor.fill(JSON.stringify({...b,title:'另一时空'}));
  await button(page,'保存规则书').click();
  await expect(page.getByRole('status')).toContainText('已保存');
  await editor.fill(JSON.stringify(b));
  await button(page,'进入演化世界').click();
  await page.getByText('自定目标',{exact:true}).click();
  await page.getByLabel('目标名称',{exact:true}).fill('回访乙');
  await page.getByLabel('行动对象',{exact:true}).fill('乙');
  await button(page,'立下目标').click();
  await expect(page.locator('.objective')).toContainText('回访乙');
  await run(page,'前往 乙，然后调查');
  await expect(page.locator('.objective')).toContainText('已实现');
  await run(page,'前往 甲');
  await expect(page.locator('.recent')).toContainText('重返甲');
  await page.getByText('延续与交接',{exact:true}).click();
  await page.getByLabel('接续角色').selectOption('弦');
  page.once('dialog',d=>d.accept());
  await button(page,'在世交棒').click();
  await expect(page.locator('.scene h2')).toContainText('弦');
  await page.getByLabel('跨界目的地').selectOption('另一时空');
  await button(page,'跨界并创建时间线').click();
  await expect(page.getByRole('heading',{name:'另一时空'})).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:/继续 测试样本 · 弦/}).click();
  await expect(page.locator('.scene h2')).toContainText('弦');
  await button(page,'恢复上一步').click();
  await expect(page.locator('.scene h2')).toContainText('初');
});
test('切身事件可中断等待，重载后介入并继续',async({page})=>{
  await page.goto('/#worlds');
  await page.getByText('编辑全部规则 · JSON').click();
  const b=book();
  b.tensions[0].sides=['初','弦'];
  await page.getByLabel('规则 JSON').fill(JSON.stringify(b));
  await button(page,'进入演化世界').click();
  await run(page,'等待 3 天');
  await expect(page.locator('.pause')).toContainText('时间暂停');
  await page.reload();
  await page.getByRole('button',{name:/继续 测试样本/}).click();
  await button(page,'追踪此事').first().click();
  await run(page,'调查，然后提议 用丝修补');
  await button(page,'继续剩余时间').click();
  await expect(page.locator('.scene')).toContainText('4 日');
});
test('小屏无货币、无寿命、无组织，离线分项生成和跨周期行动',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto('/#worlds');
  await page.getByLabel('描述你的世界').fill('名称：浮点\n个体：光斑、细纹\n地点：面、环\n物种：标记\n技能：回旋\n模块：学习与传授');
  await button(page,'离线生成草案').click();
  await button(page,'进入演化世界').click();
  await run(page,'训练 回旋，然后等待 2 年');
  await expect(page.locator('.scene')).toContainText('3 周期');
  await expect(page.locator('.play')).not.toContainText(/银两|成年|武艺|寿命|货币|官府|门派|岁|国家/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('已有存档可创建独立分支，退出后保留当前进度',async({page})=>{
  await page.goto('/');
  await button(page,'快速开始 · 成年入世').click();
  await page.getByRole('button',{name:/寻回被征走的亲人/}).first().click();
  await button(page,'拆开旧家书').click();
  await button(page,'演化世界分支').click();
  await button(page,'从当前进度创建分支').click();
  await run(page,'调查');
  await button(page,'返回原存档').click();
  await expect(page.locator('.life-thread')).toContainText('军籍');
});
