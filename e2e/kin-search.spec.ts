import { test, expect } from '@playwright/test';

test('寻亲可以离线追查、读档、检定并见到失散族亲', async ({ page }) => {
  await page.goto('/');
  await page.locator('.field').filter({ hasText: '世界随机种子' }).locator('input').first().fill('playability-2');
  const button = (name: RegExp) => page.getByRole('button', { name }).first();
  await button(/成年直接出发/).click();
  await button(/开启新世界并随机出生/).click();
  await button(/寻回被征走的亲人/).click();
  await button(/拆开旧家书/).click();
  await expect(page.locator('.life-thread')).toContainText('军籍');
  const log = page.locator('.narrative-scroll');
  await expect.poll(() => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight),
    { timeout: 1800 }).toBeLessThan(3);
  await log.evaluate(el => { el.scrollTop = 0; });
  await expect(button(/回到最新/)).toBeVisible();
  await button(/搭话/).click();
  await expect(log.locator('.nar-item').last()).not.toContainText('夹着半张征调');
  await expect.poll(() => log.evaluate(el => el.scrollTop)).toBe(0);
  await page.reload();
  await button(/继续上次世界/).click();
  await button(/循线前往/).click();
  await button(/查阅旧军籍/).click();
  await expect(page.locator('.roll-bar')).toContainText('军籍');
  await page.reload();
  await button(/继续上次世界/).click();
  await button(/确认结果/).click();
  await button(/循线前往/).click();
  await button(/送回故里/).click();
  await expect(page.locator('.life-thread')).toContainText('夙愿已成');
  await expect(page.locator('.nar-item').filter({ hasText: '两半旧信' })).toHaveCount(1);
});
