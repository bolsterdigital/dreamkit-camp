import assert from 'node:assert/strict';
import type { webPages } from '../testing.ts';

type Browser = Awaited<ReturnType<typeof webPages>>['deelnemerA'];
export function hidden(page: string, name: string) {
  return page.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? '';
}
export function bewaarVelden(page: string) {
  return Object.fromEntries(
    ['werk', 'revisie', 'verzoek', 'gewijzigd']
      .map((name) => [name, hidden(page, name)])
      .filter(([, v]) => v),
  );
}
/** Explicit publication via the same two HTML forms a writer uses. */
export async function publishPage(browser: Browser, path: string, invoer: Record<string, string>) {
  const form = await browser.get(path);
  assert.equal(form.status, 200);
  const prive = /name="prive" value="delen"/.test(form.text);
  let res = await browser.post(path, {
    ...bewaarVelden(form.text),
    ...invoer,
    ...(prive ? { prive: 'delen' } : { werkactie: 'publiceren' }),
  });
  if (prive && res.status === 303) {
    path = res.headers.get('location')!;
    res = await browser.get(path);
    path = path.split('?')[0] + '/delen';
  }
  if (res.status !== 200) return res;
  if (!res.text.includes('name="delen"')) return res;
  return browser.post(path, {
    ...bewaarVelden(res.text),
    status: hidden(res.text, 'status'),
    delen: 'zonder',
  });
}
