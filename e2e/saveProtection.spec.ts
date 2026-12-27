import { expect, test, type Page } from '@playwright/test';

async function respondToConfirmation(
  page: Page,
  action: () => Promise<void>,
  accept: boolean,
  expected: RegExp,
) {
  const confirmation = page.waitForEvent('dialog').then(async (dialog) => {
    const message = dialog.message();
    if (accept) await dialog.accept();
    else await dialog.dismiss();
    return message;
  });
  await action();
  expect(await confirmation).toMatch(expected);
}

test('quick start, choose an empty slot, cancel or undo an overwrite, delete and recover', async ({ page }) => {
  await page.goto('/');
  const slots = page.getByLabel('存档槽位', { exact: true });
  const quick = page.getByRole('button', { name: /快速开始/ });
  await expect(quick).toBeInViewport();
  await quick.click();
  await expect(page.locator('.topbar')).toBeVisible();
  await page.reload();
  await expect(slots).toHaveValue('slot_2');
  const active = page.locator('.slot-item').filter({ hasText: '继续' });
  const previous = page.locator('.slot-item').filter({ hasText: '恢复备份' });
  const firstTitle = await active.locator('strong').innerText();
  await slots.selectOption('slot_1');
  await page.getByLabel('选择时代包').selectOption('folklore_low_magic');
  await page.getByRole('button', { name: /成年直接出发/ }).click();
  const start = () => page.getByRole('button', { name: '开启新世界并随机出生' }).click();
  await respondToConfirmation(page, start, false, /新建世界.*覆盖.*第 1 世/s);
  await expect(active).toHaveCount(1);
  await expect(previous).toHaveCount(0);
  await respondToConfirmation(page, start, true, /覆盖/);
  await expect(page.locator('.topbar')).toBeVisible();
  await page.reload();
  await expect(previous).toContainText(firstTitle);
  await expect(active).not.toContainText(firstTitle);
  const recover = () => previous.getByRole('button', { name: '恢复备份' }).click();
  await respondToConfirmation(page, recover, true, /将恢复.*覆盖/s);
  await expect(active).toContainText(firstTitle);
  const remove = () => active.getByRole('button', { name: '删除' }).click();
  await respondToConfirmation(page, remove, false, /删除存档/);
  await expect(active).toHaveCount(1);
  await respondToConfirmation(page, remove, true, /删除存档/);
  await expect(active).toHaveCount(0);
  await expect(previous).toContainText(firstTitle);
  await respondToConfirmation(page, recover, true, /将恢复/);
  await expect(previous).toHaveCount(0);
  await expect(active).toContainText(firstTitle);
  await active.getByRole('button', { name: '继续' }).click();
  await expect(page.locator('.topbar')).toContainText(firstTitle);
});

test('branch and import refuse unconfirmed changes', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /快速开始/ }).click();
  await page.getByRole('button', { name: '历代 / 传说 / 存档' }).click();
  await page.getByRole('button', { name: '存档与导出' }).click();
  const choose = page.getByLabel('分支存档槽位');
  await expect(choose).toHaveValue('slot_2');
  const fork = () => page.getByRole('button', { name: '另存分支至此槽位' }).click();
  await fork();
  await expect(choose).toHaveValue('slot_3');
  await choose.selectOption('slot_2');
  await respondToConfirmation(page, fork, false, /另存分支.*覆盖/s);
  const file = { name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') };
  const upload = () => page.locator('.modal-card input[type="file"]').setInputFiles(file);
  await respondToConfirmation(page, upload, false, /导入存档.*覆盖/s);
  await expect(page.locator('.modal-card .error-banner')).toHaveCount(0);
  await respondToConfirmation(page, upload, true, /导入存档/);
  await expect(page.locator('.modal-card .error-banner')).toContainText('校验失败');
  await page.reload();
  await expect(page.getByLabel('存档槽位', { exact: true })).toHaveValue('slot_3');
  await expect(page.getByRole('button', { name: '恢复备份' })).toHaveCount(0);
});
