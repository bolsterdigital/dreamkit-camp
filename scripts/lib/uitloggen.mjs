/** Logs out the way a person does: through the menu behind the name in the bar, which ends on the start page. */
export async function logUit(page) {
  await page.locator('.camp-menu > summary').click();
  await page.locator('.camp-menu form[action="/auth/uitloggen"] button').click();
  await page.waitForURL((url) => url.pathname === '/');
}
