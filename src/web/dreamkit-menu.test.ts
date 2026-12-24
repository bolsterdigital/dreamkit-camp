import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { bundledDreamkitCatalog, dreamkitMenu, readDreamkitCatalog } from './dreamkit-menu.ts';

const origins = [
  'https://portal.dreamkit.eu/',
  'https://docs.dreamkit.eu/',
  'https://support.dreamkit.eu/',
  '/',
];

function checkLinks(menu: string, hrefs = origins) {
  assert.deepEqual(
    [...menu.matchAll(/href="([^"]+)"/g)].map((match) => match[1]),
    hrefs,
  );
  assert.equal([...menu.matchAll(/aria-current="true"/g)].length, 1);
  assert.match(menu, /href="\/" aria-current="true">\s*<span[^>]*>\s*<span>Camp<\/span>/);
}

test('the bundled v1 menu shows public services in order and highlights the local Camp link', () => {
  assert.ok(bundledDreamkitCatalog);
  for (const [language, portal, docs, current] of [
    ['nl', 'Portaal', 'Handleidingen en Academy', 'Je bent hier'],
    ['en', 'Portal', 'Guides and Academy', 'You are here'],
    ['de', 'Portal', 'Anleitungen und Academy', 'Du bist hier'],
    ['it', 'Portale', 'Guide e Academy', 'Sei qui'],
  ] as const) {
    const menu = String(dreamkitMenu(language, bundledDreamkitCatalog));
    checkLinks(menu);
    for (const text of [portal, docs, current]) assert.ok(menu.includes('>' + text + '<'), text);
  }
});

test('missing, old or damaged catalogs fill in the three public services locally', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'samen-menu-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const file = pathToFileURL(join(temp, 'destinations.json'));

  const menu = () => String(dreamkitMenu('en', readDreamkitCatalog(file)));
  for (const invalid of [
    undefined,
    '{',
    '{"version":2,"links":{}}',
    '{"version":1,"links":null}',
  ]) {
    if (invalid) await writeFile(file, invalid);
    assert.equal(readDreamkitCatalog(file), undefined);
    checkLinks(menu());
  }

  const writeV1 = (links: object) => writeFile(file, JSON.stringify({ version: 1, links }));
  const portal = {
    href: `${origins[0]}start`,
    label: { nl: 'Portaal', en: 'Dreamkit Portal' },
  };
  await writeV1({ portal, support: { href: origins[2], label: { nl: 'Support', en: 'Support' } } });
  assert.ok(readDreamkitCatalog(file));
  checkLinks(menu(), [portal.href, ...origins.slice(1)]);
  assert.match(menu(), />Dreamkit Portal</);
  assert.match(menu(), />Guides and Academy</);
  assert.match(menu(), />Projects and invoices</);

  for (const href of [
    'https://example.test/',
    'blob:https://docs.dreamkit.eu/id',
    'https://naam@docs.dreamkit.eu/',
  ]) {
    await writeV1({
      portal,
      docs: { href, label: { nl: 'Ongeldig', en: 'Invalid' } },
      support: { href: origins[2], description: { nl: null, en: [] } },
      projects: [{ href: 'https://example.test/' }],
    });
    checkLinks(menu(), [portal.href, ...origins.slice(1)]);
    assert.match(menu(), />Guides and Academy</);
    assert.match(menu(), />Ask and follow up on questions</);
    assert.doesNotMatch(menu(), /Invalid|example\.test/);
  }
});
