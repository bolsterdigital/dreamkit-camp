import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded, setup } from '../testing.ts';

test('organisations: create, list, a duplicate name is 409 whatever its case', async () => {
  const { call } = setup();
  assert.equal((await call('POST', '/v1/organisaties', { naam: 'Proefklant' })).status, 201);
  assert.equal((await call('POST', '/v1/organisaties', { naam: 'proefklant' })).status, 409);
  assert.equal((await call('POST', '/v1/organisaties', { naam: ' ' })).status, 422);
  assert.deepEqual(
    (await call('GET', '/v1/organisaties')).body.map((o: any) => o.naam),
    ['Proefklant'],
  );
});

test('projects: create with an organisation by name, refuse bad slugs and duplicates', async () => {
  const { call } = setup();
  await call('POST', '/v1/organisaties', { naam: 'Proefklant' });
  const made = await call('POST', '/v1/projecten', {
    slug: 'proef',
    naam: 'Proefproject',
    organisatie: 'Proefklant',
  });
  assert.equal(made.status, 201);
  assert.equal(made.body.organisatie, 'Proefklant');
  assert.equal((await call('POST', '/v1/projecten', { slug: 'proef', naam: 'X' })).status, 409);
  assert.equal((await call('POST', '/v1/projecten', { slug: 'Proef!', naam: 'X' })).status, 422);
  assert.equal(
    (await call('POST', '/v1/projecten', { slug: 'x', naam: 'X', organisatie: 'Nee' })).status,
    404,
  );
  assert.equal(
    (await call('POST', '/v1/projecten', { slug: 'x', naam: 'X', extra: 1 })).status,
    422,
  );
  assert.equal((await call('GET', '/v1/projecten/bestaat-niet')).status, 404);
});

test('an archived project leaves the default list and takes no new tasks', async () => {
  const { call } = await seeded();
  const patched = await call('PATCH', '/v1/projecten/proef', { status: 'gearchiveerd' });
  assert.equal(patched.body.status, 'gearchiveerd');
  assert.deepEqual((await call('GET', '/v1/projecten')).body, []);
  assert.equal((await call('GET', '/v1/projecten?alle=1')).body.length, 1);
  const task = await call('POST', '/v1/taken', { project: 'proef', titel: 'Te laat' });
  assert.equal(task.status, 409);
});

test('project detail shows members and task counts', async () => {
  const { call } = await seeded();
  await call('POST', '/v1/taken', { project: 'proef', titel: 'Een' });
  const detail = (await call('GET', '/v1/projecten/proef')).body;
  assert.deepEqual(
    detail.leden.map((l: any) => [l.naam, l.rol]),
    [
      ['Beheerder', 'beheerder'],
      ['Deelnemer', 'deelnemer'],
    ],
  );
  assert.deepEqual(detail.taken, { open: 1 });
});

test('people: create, find by id or mail address, refuse duplicates and bad mail', async () => {
  const { call } = setup();
  const made = await call('POST', '/v1/personen', { naam: 'Vormgever', email: 'vorm@example.org' });
  assert.equal(made.status, 201);
  assert.equal(made.body.digest, true);
  assert.equal(made.body.subject, null);
  assert.equal((await call('GET', `/v1/personen/${made.body.id}`)).body.naam, 'Vormgever');
  assert.equal((await call('GET', '/v1/personen/VORM@example.org')).body.id, made.body.id);
  assert.equal(
    (await call('POST', '/v1/personen', { naam: 'X', email: 'Vorm@Example.org' })).status,
    409,
  );
  assert.equal(
    (await call('POST', '/v1/personen', { naam: 'X', email: 'geen-adres' })).status,
    422,
  );
  assert.equal((await call('GET', '/v1/personen/999')).status, 404);
  const patched = await call('PATCH', '/v1/personen/vorm@example.org', { digest: false });
  assert.equal(patched.body.digest, false);
});

test('members: add, change role, remove; open work keeps a member in', async () => {
  const { call, deelnemer } = await seeded();
  const role = await call('PUT', `/v1/projecten/proef/leden/${deelnemer.id}`, { rol: 'beheerder' });
  assert.equal(role.body.rol, 'beheerder');
  assert.equal((await call('PUT', '/v1/projecten/proef/leden/999', {})).status, 404);
  assert.equal(
    (await call('PUT', `/v1/projecten/proef/leden/${deelnemer.id}`, { rol: 'baas' })).status,
    422,
  );

  const task = await call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Doen',
    toegewezen_aan: deelnemer.id,
  });
  const blocked = await call('DELETE', `/v1/projecten/proef/leden/${deelnemer.id}`);
  assert.equal(blocked.status, 409);
  await call('POST', `/v1/taken/${task.body.id}/afronden`);
  assert.equal((await call('DELETE', `/v1/projecten/proef/leden/${deelnemer.id}`)).status, 204);
  assert.equal((await call('DELETE', `/v1/projecten/proef/leden/${deelnemer.id}`)).status, 404);

  const soorten = (await call('GET', '/v1/gebeurtenissen?project=proef')).body
    .filter((e: any) => e.soort.startsWith('lid.'))
    .map((e: any) => e.soort);
  assert.deepEqual(soorten, [
    'lid.toegevoegd',
    'lid.toegevoegd',
    'lid.rol_gewijzigd',
    'lid.verwijderd',
  ]);
});
