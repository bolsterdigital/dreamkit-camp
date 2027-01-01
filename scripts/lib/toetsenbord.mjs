import assert from 'node:assert/strict';

/** Tab to a control, as someone without a mouse would. */
export async function tabTo(page, control) {
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  const tab = webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const stops = await page
    .locator('a,button,input,select,textarea,summary,[tabindex],[contenteditable]')
    .count();
  for (let i = 0; i < Math.max(80, stops + 2); i++) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(tab);
  }
  assert.fail('The control must be reachable by keyboard');
}
