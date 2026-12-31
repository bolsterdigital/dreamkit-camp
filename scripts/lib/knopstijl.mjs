import assert from 'node:assert/strict';

/** Buttons change colour over 150 ms (dreamkit-menu/shell.css): wait for the end of it. */
export const uitgekleurd = (locator) =>
  locator.evaluate((el) =>
    Promise.all(el.getAnimations().map((beweging) => beweging.finished.catch(() => {}))),
  );

/** Points at the control and checks that it answers with another surface. */
export async function kleurtBijHover(locator) {
  const vlak = () => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
  const rust = await vlak();
  await locator.hover();
  await uitgekleurd(locator);
  assert.notEqual(await vlak(), rust);
}
