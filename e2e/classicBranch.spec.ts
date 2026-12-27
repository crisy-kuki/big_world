import { test, expect, type Page } from '@playwright/test';

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const classic=(page:Page)=>page.locator('section.classic');
const branchButton=(page:Page,name:string|RegExp)=>classic(page).getByRole('button',{name,exact:typeof name==='string'});

async function adult(page:Page) {
  await page.goto('/');
  await page.locator('.field').filter({hasText:'世界随机种子'}).locator('input').first().fill('playability-2');
  await page.getByRole('button',{name:/成年直接出发/}).click();
  await page.getByRole('button',{name:/开启新世界并随机出生/}).click();
  await page.getByRole('button',{name:/寻回被征走的亲人/}).first().click();
  await button(page,'拆开旧家书').click();
  await expect(page.locator('.life-thread')).toContainText('军籍');
}

async function fork(page:Page) {
  await button(page,'演化世界分支').click();
  await button(page,'从当前进度创建分支').click();
  await expect(classic(page).getByRole('heading',{name:'经典故事'})).toBeVisible();
  await expect(classic(page).getByRole('alert')).toHaveCount(0);
}

async function reloadBranch(page:Page) {
  await page.reload();
  const timelines=page.locator('.timelines').getByRole('button',{name:/^继续 /});
  await expect(timelines).toHaveCount(1);
  await timelines.click();
  await expect(classic(page)).toBeVisible();
}

test('成年原档待决寻亲骰分支后可重载、结算并续接，原槽保留原骰和原进度',async({page})=>{
  await adult(page);
  await page.getByRole('button',{name:/循线前往/}).first().click();
  await page.getByRole('button',{name:/查阅旧军籍/}).first().click();
  const pending=page.locator('.roll-bar');
  await expect(pending).toContainText('军籍');
  const original=await pending.innerText();
  const originalStats=await page.getByRole('complementary').first().innerText();
  await fork(page);
  const branchRoll=classic(page).getByRole('status');
  await expect(branchRoll).toContainText(/待决.*军籍/);
  await expect(page.getByLabel('自由行动',{exact:true})).toHaveCount(0);
  const savedRoll=await branchRoll.innerText();
  await reloadBranch(page);
  await expect(branchRoll).toHaveText(savedRoll,{useInnerText:true});
  await branchButton(page,'确认结果').click();
  await expect(branchButton(page,'确认结果')).toHaveCount(0);
  await expect(branchButton(page,/循线前往/)).toBeVisible();
  await reloadBranch(page);
  await expect(branchButton(page,'确认结果')).toHaveCount(0);
  await branchButton(page,/循线前往/).click();
  await branchButton(page,'接回故乡').click();
  await expect(branchButton(page,'接回故乡')).toHaveCount(0);
  await expect(classic(page).locator('.wish')).toHaveCount(0);
  await classic(page).getByText('查看经典故事近况').click();
  await expect(classic(page).locator('details p').filter({hasText:'两半旧信'})).toHaveCount(1);
  await button(page,'返回标题页').click();
  await page.getByRole('button',{name:/继续上次世界/}).first().click();
  await expect(pending).toHaveText(original,{useInnerText:true});
  await expect(page.getByRole('complementary').first()).toHaveText(originalStats,{useInnerText:true});
  await expect(page.locator('.nar-item').filter({hasText:'两半旧信'})).toHaveCount(0);
});

test('取消经典流年后台推演后读档仍在原日，重试推进恰好一年，可恢复上一步',async({page})=>{
  await adult(page);
  await fork(page);
  const date=classic(page).locator('header small');
  const start=await date.innerText();
  const before=await classic(page).locator('.meta').innerText();
  const year=Number(start.match(/(\d+) 年第/)?.[1]);
  expect(year).toBeGreaterThan(0);
  const created=page.waitForEvent('worker',w=>w.url().includes('classic.worker'));
  await branchButton(page,'度过一年').click();
  await branchButton(page,'取消推演').click();
  await created;
  await expect(classic(page).getByRole('status')).toContainText('已取消推演');
  await expect(date).toHaveText(start);
  await reloadBranch(page);
  await expect(date).toHaveText(start);
  await expect(classic(page).locator('.meta')).toHaveText(before,{useInnerText:true});
  const retry=page.waitForEvent('worker',w=>w.url().includes('classic.worker'));
  await branchButton(page,'度过一年').click();
  await retry;
  await expect(date).toHaveText(start.replace(year+' 年第',year+1+' 年第'),{timeout:25_000});
  await reloadBranch(page);
  await expect(date).toHaveText(start.replace(year+' 年第',year+1+' 年第'));
  await button(page,'恢复上一步').click();
  await expect(date).toHaveText(start);
  await expect(classic(page).locator('.meta')).toHaveText(before,{useInnerText:true});
  await expect(branchButton(page,'度过一年')).toBeEnabled();
});
