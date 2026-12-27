import { expect, test } from '@playwright/test';

test('Full real-browser TRPG smoke flow: era switch -> infancy -> QoL prefs/theme/shortcuts -> pixel map & relation graph -> roll -> passing years -> death takeover -> reload continue-last persistence', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: '大世书' })).toBeVisible();

  // 1. Switch built-in EraPack to Folklore and verify Workshop modal validates cleanly
  const eraSelect = page.getByLabel('选择时代包');
  await expect(eraSelect).toBeVisible();
  await eraSelect.selectOption('folklore_low_magic');
  await expect(page.locator('.era-pill')).toContainText('幽冥志怪·低魔古卷');

  await page.getByRole('button', { name: '自制时代包工坊' }).click();
  await expect(page.getByText('EraPack 结构校验通过')).toBeVisible();
  await page.locator('.workshop-head').getByRole('button', { name: '关闭' }).click();

  // Verify 6 save slots available
  await expect(page.locator('.field', { hasText: '存档槽位' }).locator('select option')).toHaveCount(6);

  // Use deterministic seed and start new world
  const seedInput = page.locator('.field', { hasText: '世界随机种子' }).locator('input').first();
  await seedInput.fill('e2e-smoke-folklore-42');
  await page.getByRole('button', { name: '开启新世界并随机出生' }).click();

  // 2. Infancy phase (4 rounds -> adulthood)
  await expect(page.getByText('第 1 世 · 幼年期')).toBeVisible();
  for (let step = 0; step < 12; step++) {
    const isAdult = await page.locator('.topbar').isVisible();
    if (isAdult) break;

    const confirmBtn = page.getByRole('button', { name: /确认结果/ });
    if (await confirmBtn.isVisible()) {
      await page.waitForTimeout(320);
      await confirmBtn.click();
      continue;
    }

    const choiceBtn = page.locator('.choice-grid button, .domain-grid button').first();
    if (await choiceBtn.isVisible()) {
      await choiceBtn.click();
    }
    await page.waitForTimeout(120);
  }

  // Verify adult view loaded and no blocking overlap
  await expect(page.locator('.topbar')).toBeVisible();
  const topbarBox = await page.locator('.topbar').boundingBox();
  const worldCanvasBox = await page.locator('.map-canvas').boundingBox();
  expect(topbarBox && topbarBox.height > 20).toBeTruthy();
  expect(worldCanvasBox && worldCanvasBox.width > 200 && worldCanvasBox.height > 100).toBeTruthy();

  // Pick one adult wish if 3-pick banner is shown
  const wishHeader = page.getByText('初入成年 · 择一立此生心愿');
  if (await wishHeader.isVisible()) {
    await page.locator('.passing-prompt-bar button.primary').first().click();
    await expect(wishHeader).toBeHidden();
  }

  // 3. Test Preferences popover (Night Jade theme, Font size, SFX toggle, Weather particles toggle, Shortcuts modal)
  await page.getByRole('button', { name: '偏好设置' }).click();
  await expect(page.locator('.prefs-popover')).toBeVisible();

  await page.locator('.prefs-popover').getByRole('button', { name: '墨玉夜间' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'jade_night');
  await page.locator('.prefs-popover').getByRole('button', { name: '大', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-font-size', 'large');

  const sfxBtn = page.locator('.prefs-popover').getByRole('button', { name: /音效|静音/ });
  await sfxBtn.click();
  await expect(sfxBtn).toContainText('静音');
  await sfxBtn.click();
  await expect(sfxBtn).toContainText('音效');

  const particleBtn = page.locator('.prefs-popover').getByRole('button', { name: /开启|粒子：关/ }).first();
  await particleBtn.click();
  await expect(particleBtn).toContainText('粒子：关');
  await particleBtn.click();

  const innerVoiceBtn = page.locator('.prefs-popover').getByRole('button', { name: /已开启（性格批注）|已隐藏/ });
  await innerVoiceBtn.click();
  await expect(page.locator('.inner-voice-banner')).toBeHidden();
  await innerVoiceBtn.click();
  await expect(page.locator('.inner-voice-banner')).toBeVisible();

  await page.locator('.prefs-popover').getByRole('button', { name: /查看全部快捷键/ }).click();
  await expect(page.getByRole('heading', { name: '键盘快捷键速查' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: '键盘快捷键速查' })).toBeHidden();

  // Test narrative star & player notes drawer
  await page.locator('.nar-item .star-btn').first().click({ force: true });
  await expect(page.locator('.nar-toolbar')).toContainText('★收藏(1)');
  await page.locator('.nar-toolbar').getByRole('button', { name: /手记/ }).click();
  await page.locator('.notes-drawer textarea').fill('测试手记：留意古驿旧闻。');
  await page.locator('.notes-drawer').getByRole('button', { name: '保存手记' }).click();
  await page.locator('.nar-toolbar').getByRole('button', { name: /手记/ }).click();

  // Switch to LocalMapCanvas and click on pixel canvas
  await page.getByRole('button', { name: /局部地图/ }).click();
  const localCanvas = page.locator('.local-canvas');
  await expect(localCanvas).toBeVisible();
  const lBox = await localCanvas.boundingBox();
  expect(lBox && lBox.width > 200).toBeTruthy();
  await page.mouse.click(lBox!.x + lBox!.width * 0.2, lBox!.y + lBox!.height * 0.25);
  await page.waitForTimeout(150);

  if (await page.locator('.roll-bar').isVisible()) {
    const pushBtn = page.getByRole('button', { name: /孤注一掷/ });
    if (await pushBtn.isVisible()) {
      await page.waitForTimeout(300);
      await pushBtn.click();
    }
    await page.waitForTimeout(320);
    await page.getByRole('button', { name: /确认结果/ }).click();
  }

  // Open Relation Graph & Lineage via G shortcut and verify SVG renders
  await page.keyboard.press('g');
  await expect(page.locator('.modal-card svg')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-card')).toBeHidden();

  // 4. Perform a quest/odd-job roll + test Undo button
  const oddJobOrQuestBtn = page.locator('.action-dock button').filter({ hasText: /做零工|接下委托|打听|巡查/ }).first();
  if (await oddJobOrQuestBtn.isVisible()) {
    await oddJobOrQuestBtn.click();
    await page.waitForTimeout(150);
    if (await page.locator('.roll-bar').isVisible()) {
      const pushBtn = page.getByRole('button', { name: /孤注一掷/ });
      if (await pushBtn.isVisible()) {
        await page.waitForTimeout(300);
        await pushBtn.click();
      }
      await page.waitForTimeout(320);
      await page.getByRole('button', { name: /确认结果/ }).click();
    }
  }

  const undoBtn = page.getByRole('button', { name: /悔棋/ });
  if (await undoBtn.isEnabled()) {
    await undoBtn.click();
    await page.waitForTimeout(150);
  }

  // 5. Advance passing years until death settlement is reached
  let reachedDeath = false;
  for (let i = 0; i < 60; i++) {
    if (await page.locator('.death-page').isVisible()) {
      reachedDeath = true;
      break;
    }
    if (await page.locator('.roll-bar').isVisible()) {
      const pushBtn = page.getByRole('button', { name: /孤注一掷/ });
      if (await pushBtn.isVisible() && i < 8) {
        await page.waitForTimeout(300);
        await pushBtn.click();
      }
      await page.waitForTimeout(320);
      await page.getByRole('button', { name: /确认结果/ }).click();
      continue;
    }
    const continuePassingBtn = page.getByRole('button', { name: '继续前路' });
    if (await continuePassingBtn.isVisible()) {
      await continuePassingBtn.click();
      await page.waitForTimeout(120);
      continue;
    }
    const passingBtn = page.locator('.action-dock button').filter({ hasText: /流年|光阴|过几年|岁序/ }).first();
    if (await passingBtn.isVisible()) {
      await passingBtn.click();
      await page.waitForTimeout(120);
      continue;
    }
    const firstAct = page.locator('.action-dock button:not([disabled])').first();
    if (await firstAct.isVisible()) {
      await firstAct.click();
      await page.waitForTimeout(120);
    }
  }

  expect(reachedDeath).toBe(true);
  await expect(page.getByText(/盖棺评语/)).toBeVisible();

  // 6. Takeover a candidate (or reincarnate) to start Generation 2
  const takeoverBtn = page.getByRole('button', { name: '接替所选人物' });
  if (await takeoverBtn.isEnabled()) {
    await takeoverBtn.click();
  } else {
    await page.getByRole('button', { name: /方式二：在此世投胎/ }).click();
  }

  await expect(page.getByText(/第 2 世/).first()).toBeVisible();
  if (await page.getByRole('button', { name: /跳过幼年期/ }).isVisible()) {
    await page.getByRole('button', { name: /跳过幼年期/ }).click();
  }
  await expect(page.locator('.topbar')).toContainText('第 2 世');

  // Open Legacy modal via L shortcut: check Biography PNG export, Timeline & Fork Save
  await page.keyboard.press('l');
  await expect(page.getByRole('button', { name: '导出宣纸纪念图 (.png)' }).first()).toBeVisible();
  await page.getByRole('button', { name: '百年时间轴' }).click();
  await expect(page.locator('.timeline-year-block').first()).toBeVisible();
  await page.getByRole('button', { name: '存档与导出' }).click();
  await page.getByRole('button', { name: '另存分支至此槽位' }).click();
  await expect(page.getByText(/已将当前世界分支另存至/)).toBeVisible();
  await page.keyboard.press('Escape');

  // 7. Reload page: verify Theme persisted,「继续上次世界」banner appears, and one-click resumes Gen 2
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'jade_night');
  await expect(page.locator('.resume-last-banner')).toContainText('第 2 世');
  await page.getByRole('button', { name: '继续上次世界' }).click();
  await expect(page.locator('.topbar')).toContainText('第 2 世');

  expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([]);
  expect(pageErrors, `Page errors: ${pageErrors.join('\n')}`).toEqual([]);
});
