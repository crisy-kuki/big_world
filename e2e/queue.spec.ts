import { test,expect,type Page } from '@playwright/test';
import { book } from '../tests/sim/fixture';
import { largeBook } from '../tests/sim/scaleFixture';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
test('无寿命世界跨过两个旧等待上限，重读检查点并恢复整次操作',async({page})=>{
  const b=book();b.features=[];b.groups=[];b.tensions=[];delete b.species[0].lifespan;
  await importBook(page,b);
  await page.getByText('设备预算',{exact:true}).click();
  await page.getByLabel('每批日数').fill('10000');
  await page.getByLabel('自由行动').fill('等待 50001 天，然后等待 101 年');
  await button(page,'执行行动').click();
  await expect(page.locator('.scene')).toContainText('2602 轮 · 1 月 · 2 日 · 0 时',{timeout:25000});
  await page.reload();
  await page.getByRole('button',{name:/继续 测试样本/}).click();
  await expect(page.locator('.scene')).toContainText('2602 轮 · 1 月 · 2 日 · 0 时');
  await button(page,'恢复上一步').click();
  await expect(page.locator('.scene')).toContainText('1 轮 · 1 月 · 1 日 · 0 时');
});
async function importBook(page:Page,b:ReturnType<typeof book>){
  await page.goto('/#worlds');
  await page.locator('.rules-edit input[type=file]').setInputFiles({name:'world.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(b))});
  await expect(page.getByLabel('规则书名称')).toHaveValue(b.title);
  await button(page,'进入演化世界').click();
  await expect(page.getByLabel('自由行动')).toBeVisible();
}
test('跨地点 16 步预览、途中变故、存读续行和修改失败步骤',async({page})=>{
  const b=book();b.features=['learning'];b.groups=[];
  b.tensions=[{title:'途中变故',site:'乙',sides:['初','线'],days:30}];
  await importBook(page,b);
  await page.getByLabel('自由行动').fill(['前往 丙',...Array(15).fill('调查')].join('，'));
  await button(page,'预览计划').click();
  await expect(page.locator('.plan')).toContainText('16 步 · 预计 45 小时');
  await expect(page.locator('.plan')).toContainText('途经 乙 → 丙');
  await button(page,'执行预览的行动').click();
  await expect(page.locator('.pause')).toContainText('途中变故');
  await expect(page.locator('.scene h2')).toContainText('乙');
  await page.reload();
  await page.getByRole('button',{name:/继续 测试样本/}).click();
  await button(page,'继续剩余时间').click();
  await expect(page.locator('.scene h2')).toContainText('丙');
  await expect(page.locator('.scene')).toContainText('4 日 · 9 时');
  await page.getByLabel('自由行动').fill('调查，然后赠送 未知 丝 2');
  await button(page,'执行行动').click();
  await expect(page.locator('.plan')).toContainText('已完成 1 / 2 步');
  await page.getByText('查看和修改余下步骤').click();
  await page.getByLabel('余下步骤',{exact:true}).fill('调查');
  await button(page,'保存修改').click();
  await expect(page.getByLabel('余下步骤',{exact:true})).toHaveValue('');
  await button(page,'继续计划').click();
  await expect(page.locator('.scene')).toContainText('5 日 · 1 时');
});
test('千人开局、后台进度、暂停、读档和取消',async({page})=>{
  const t=performance.now();
  await importBook(page,largeBook());
  const opened=performance.now();
  await page.getByText('设备预算',{exact:true}).click();
  await page.getByLabel('每批日数').fill('2');
  await page.getByLabel('自由行动').fill('等待 101 年');
  await page.evaluate(()=>{
    let beat=0;
    const frame=()=>{document.documentElement.dataset.frames=String(++beat);requestAnimationFrame(frame);};
    requestAnimationFrame(frame);
  });
  await button(page,'执行行动').click();
  await button(page,'保存并暂停').click();
  await expect(button(page,'继续计划')).toBeEnabled();
  const frames=Number(await page.locator('html').getAttribute('data-frames'));
  console.log('密集世界开局毫秒',Math.round(opened-t),'后台首批至暂停毫秒',Math.round(performance.now()-opened),'期间帧数',frames);
  expect(frames).toBeGreaterThan(1);
  const clock=await page.locator('.scene small').first().textContent();
  await page.reload();
  await page.getByRole('button',{name:/继续 规模验证/}).click();
  await expect(page.locator('.scene small').first()).toHaveText(clock!);
  await button(page,'取消余下计划').click();
  await expect(page.locator('.plan')).toHaveCount(0);
  await button(page,'恢复上一步').click();
  await expect(button(page,'继续计划')).toBeVisible();
});
