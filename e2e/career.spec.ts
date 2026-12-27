import { expect, test } from '@playwright/test';

test('从学徒到开业，可以看到进阶、消耗和落地后的营生', async ({ page }) => {
  await page.goto('/');
  const button = (name: RegExp) => page.getByRole('button', { name }).first();
  await page.locator('.field').filter({ hasText: '世界随机种子' }).locator('input').first().fill('playability-2');
  await button(/成年直接出发/).click();
  await button(/开启新世界并随机出生/).click();
  await button(/寻回被征走的亲人/).click();
  await button(/营生与家门/).click();
  const career = page.getByRole('region', { name: '百业立身' });
  await expect(page.getByRole('region', { name: '家门传艺' })).toBeVisible();
  await career.getByRole('button', { name: /医者/ }).click();
  for (let i = 1; i <= 3; i++) {
    await career.getByRole('button', { name: /随诊施药/ }).click();
    await expect(career).toContainText(`历练 ${i} / 3`);
  }
  await career.getByRole('button', { name: /独立开设医馆/ }).click();
  await expect(career).toContainText('每年额外进账 16 钱');
  await page.keyboard.press('Escape');
  await page.reload();
  await button(/继续上次世界/).click();
  await expect(page.locator('.brief-head')).toContainText('坐堂大夫');
});
