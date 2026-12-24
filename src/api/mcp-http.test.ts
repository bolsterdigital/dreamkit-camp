import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../toegang/project-tokens.ts';
import { twoProjects, PUBLIC_URL, PROJECT_TOKEN, TOKEN } from '../testing.ts';

test('Claude consent, code exchange and project rights through Streamable HTTP', async () => {
  const t = await twoProjects();
  try {
    const resource = PUBLIC_URL + '/mcp';
    const verifier = 'x'.repeat(48);
    const callback = 'https://claude.ai/api/mcp/auth_callback';
    const query = new URLSearchParams({
      client_id: 'camp-claude',
      redirect_uri: callback,
      resource,
      response_type: 'code',
      state: 'test-state',
      code_challenge_method: 'S256',
      code_challenge: sha256(verifier).toString('base64url'),
    });
    const authorize = '/oauth/authorize?' + query;
    const visitor = await t.app.request(resource);
    assert.equal(visitor.status, 401);
    const metadata = /resource_metadata="([^"]+)"/.exec(
      visitor.headers.get('www-authenticate')!,
    )![1]!;
    assert.equal((await (await t.app.request(metadata)).json()).resource, resource);
    assert.equal((await t.app.request(authorize)).status, 302);
    const cookie = t.cookies.deelnemerA;
    const page = await t.app.request(authorize, { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('referrer-policy'), 'same-origin');
    const missingOrigin = await t.app.request(authorize, { method: 'POST', headers: { cookie } });
    assert.equal(missingOrigin.status, 403);
    const consent = (url: string, origin: string) =>
      t.app.request(url, { method: 'POST', headers: { cookie, origin } });
    assert.equal((await consent(authorize, 'https://example.org')).status, 403);
    assert.equal(
      (
        await consent(
          authorize.replace(encodeURIComponent(callback), 'https://example.org'),
          PUBLIC_URL,
        )
      ).status,
      400,
    );
    const redirect = await consent(authorize, PUBLIC_URL);
    assert.equal(redirect.status, 303);
    const location = new URL(redirect.headers.get('location')!);
    assert.equal(location.origin + location.pathname, callback);
    assert.equal(location.searchParams.get('state'), 'test-state');
    const exchange = (v: string, r = resource) =>
      t.app.request('/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: location.searchParams.get('code')!,
          code_verifier: v,
          client_id: 'camp-claude',
          redirect_uri: callback,
          resource: r,
        }),
      });
    assert.equal((await exchange('y'.repeat(48))).status, 400);
    assert.equal((await exchange(verifier, PUBLIC_URL)).status, 400);
    const bearer = (await (await exchange(verifier)).json()).access_token;
    assert.ok(bearer);
    assert.equal((await exchange(verifier)).status, 400);
    assert.equal((await t.as({ bearer })('GET', '/v1/projecten')).status, 401);
    const tool = (token: string, name: string, args?: unknown) =>
      t.as({ bearer: token })('POST', '/mcp', {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      });
    for (const token of [bearer, PROJECT_TOKEN]) {
      const list = (await tool(token, 'project_lijst')).body.result;
      assert.deepEqual(
        JSON.parse(list.content[0].text).map((p: { slug: string }) => p.slug),
        ['a'],
      );
      assert.equal((await tool(token, 'taak_toon', { id: t.ids.taakB })).body.result.isError, true);
      assert.equal((await tool(token, 'persoon_lijst')).body.result.isError, true);
    }
    const made = await tool(bearer, 'taak_nieuw', { project: 'a', titel: 'Telefoonproef' });
    assert.ok(JSON.parse(made.body.result.content[0].text).id);
    assert.equal((await tool(TOKEN, 'project_lijst')).status, 401);
    assert.equal((await t.asDeelnemerA('POST', '/mcp', {})).status, 401);
    t.db.prepare('DELETE FROM lidmaatschappen WHERE persoon_id=?').run(t.people.deelnemerA.id);
    assert.deepEqual(
      JSON.parse((await tool(bearer, 'project_lijst')).body.result.content[0].text),
      [],
    );
    t.at(new Date(t.now().getTime() + 8 * 3600000).toISOString());
    assert.equal((await tool(bearer, 'project_lijst')).status, 401);
  } finally {
    t.db.close();
  }
});

test('only the current Camp owner can create a project through the Claude connector', async () => {
  const t = await twoProjects();
  try {
    const resource = PUBLIC_URL + '/mcp';
    const verifier = 'x'.repeat(48);
    const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
    const client_id = 'camp-claude';
    const query = new URLSearchParams({
      resource,
      redirect_uri,
      client_id,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: sha256(verifier).toString('base64url'),
    });
    const grant = async (cookie: string, projectCreate = true) => {
      const consent = await t.app.request('/oauth/authorize?' + query, {
        method: 'POST',
        headers: { cookie, origin: PUBLIC_URL },
        body: new URLSearchParams(projectCreate ? { projecten_aanmaken: '1' } : {}),
      });
      assert.equal(consent.status, 303);
      const code = new URL(consent.headers.get('location')!).searchParams.get('code')!;
      const response = await t.app.request('/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client_id,
          redirect_uri,
          resource,
        }),
      });
      assert.equal(response.status, 200);
      return (await response.json()).access_token as string;
    };
    const rpc = async (bearer: string, method: string, params?: unknown) =>
      (await t.as({ bearer })('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params })).body
        .result;
    const createTool = async (bearer: string) =>
      (await rpc(bearer, 'tools/list')).tools.find(
        (tool: { name: string }) => tool.name === 'project_nieuw',
      );
    const project = { slug: 'nieuw', naam: 'Nieuw project' };
    const create = (bearer: string, args: unknown = project) =>
      rpc(bearer, 'tools/call', { name: 'project_nieuw', arguments: args });
    const refused = async (bearer: string) => {
      assert.equal(await createTool(bearer), undefined);
      const result = await create(bearer);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /^onbekende route POST /);
    };
    const projectAdminBearer = await grant(t.cookies.beheerderA);
    await refused(projectAdminBearer);
    await refused(await grant(t.cookies.deelnemerA));
    await refused(PROJECT_TOKEN);

    const person = t.people.beheerderA.id;
    assert.equal(
      (await t.owner('PATCH', `/v1/personen/${person}`, { eigenaar: true })).status,
      200,
    );
    await refused(projectAdminBearer);
    await refused(await grant(t.cookies.beheerderA, false));
    const page = await t.app.request('/oauth/authorize?' + query, {
      headers: { cookie: t.cookies.beheerderA },
    });
    const html = await page.text();
    assert.match(html, /toestemming om projecten aan te maken/);
    assert.match(html, /name="projecten_aanmaken" value="1"/);
    const adminBearer = await grant(t.cookies.beheerderA);
    assert.equal((await t.asBeheerderA('POST', '/v1/projecten', project)).status, 404);
    assert.deepEqual(Object.keys((await createTool(adminBearer)).inputSchema.properties), [
      'slug',
      'naam',
    ]);
    assert.equal(
      (await create(adminBearer, { ...project, register_ref: 'project:nieuw' })).isError,
      true,
    );
    assert.equal(
      (await create(adminBearer, { ...project, organisatie: 'Organisatie' })).isError,
      true,
    );
    const created = await create(adminBearer);
    assert.equal(created.isError, undefined);
    const row = JSON.parse(created.content[0].text);
    assert.equal(row.slug, project.slug);
    assert.equal(row.status, 'actief');
    assert.equal(row.url, `${PUBLIC_URL}/p/nieuw`);
    const shown = await rpc(adminBearer, 'tools/call', {
      name: 'project_toon',
      arguments: { slug: project.slug },
    });
    assert.equal(JSON.parse(shown.content[0].text).url, row.url);
    assert.equal(
      t.db
        .prepare(
          "SELECT actor FROM gebeurtenissen WHERE project_id = ? AND soort = 'project.aangemaakt'",
        )
        .get(row.id)?.actor,
      `persoon:${person}`,
    );
    const repeat = await create(adminBearer);
    assert.equal(repeat.isError, true);
    assert.equal(repeat.content[0].text, 'project nieuw bestaat al');
    const task = await rpc(adminBearer, 'tools/call', {
      name: 'taak_nieuw',
      arguments: { project: project.slug, titel: 'Proef vanaf iPhone' },
    });
    assert.ok(JSON.parse(task.content[0].text).id);
    assert.equal(
      (
        await rpc(adminBearer, 'tools/call', {
          name: 'project_wijzig',
          arguments: { slug: 'nieuw', status: 'gearchiveerd' },
        })
      ).isError,
      true,
    );

    assert.equal(
      (await t.owner('PATCH', `/v1/personen/${person}`, { eigenaar: false })).status,
      200,
    );
    await refused(adminBearer);
  } finally {
    t.db.close();
  }
});

test("the owner's Claude connector sees concepts on a task and page; a participant's does not (SAM-54)", async () => {
  const t = await twoProjects();
  try {
    const resource = PUBLIC_URL + '/mcp';
    const verifier = 'x'.repeat(48);
    const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
    const client_id = 'camp-claude';
    const query = new URLSearchParams({
      resource,
      redirect_uri,
      client_id,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: sha256(verifier).toString('base64url'),
    });
    const grant = async (cookie: string) => {
      const consent = await t.app.request('/oauth/authorize?' + query, {
        method: 'POST',
        headers: { cookie, origin: PUBLIC_URL },
      });
      const code = new URL(consent.headers.get('location')!).searchParams.get('code')!;
      const response = await t.app.request('/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client_id,
          redirect_uri,
          resource,
        }),
      });
      return (await response.json()).access_token as string;
    };
    const show = async (bearer: string, name: string, id: string) => {
      const res = await t.as({ bearer })('POST', '/mcp', {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: { id } },
      });
      assert.equal(res.body.result.isError, undefined, `${name} ${id}`);
      return JSON.parse(res.body.result.content[0].text);
    };

    // The beheerder of A becomes the eigenaar; an agent sets a concept ready on a task and a page.
    const owner = t.people.beheerderA.id;
    assert.equal((await t.owner('PATCH', `/v1/personen/${owner}`, { eigenaar: true })).status, 200);
    const { taakA, gepubliceerdA } = t.ids;
    await t.owner('PATCH', `/v1/taken/${taakA}`, { kwestie: 'SAM-54' });
    const agent = { 'x-samen-agent': 'claude' };
    for (const pad of [`/v1/taken/${taakA}/reacties`, `/v1/paginas/${gepubliceerdA}/reacties`])
      assert.equal(
        (await t.owner('POST', pad, { tekst: 'Klaargezet', concept: true }, agent)).status,
        201,
      );

    // The connector of the eigenaar is the session owner: it gets the concepts with their kwestie.
    const ownerBearer = await grant(t.cookies.beheerderA);
    const taak = await show(ownerBearer, 'taak_toon', taakA);
    assert.deepEqual(
      taak.concepten.map((k: { tekst: string; kwestie: string }) => [k.tekst, k.kwestie]),
      [['Klaargezet', 'SAM-54']],
    );
    assert.equal(taak.kwestie, undefined);
    const pagina = await show(ownerBearer, 'pagina_toon', gepubliceerdA);
    assert.deepEqual(
      pagina.concepten.map((k: { tekst: string }) => k.tekst),
      ['Klaargezet'],
    );

    // A participant's connector reads the same task and page without them.
    const participantBearer = await grant(t.cookies.deelnemerA);
    for (const [name, id] of [
      ['taak_toon', taakA],
      ['pagina_toon', gepubliceerdA],
    ] as const) {
      const shown = await show(participantBearer, name, id);
      assert.equal('concepten' in shown, false, name);
      assert.doesNotMatch(JSON.stringify(shown), /Klaargezet|SAM-54/, name);
    }
  } finally {
    t.db.close();
  }
});
