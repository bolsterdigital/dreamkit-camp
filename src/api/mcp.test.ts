// The MCP server (SAM-6): its tools against the routes of v1.ts, and the server itself over
// stdio against a real API on a free port, with the owner token and with a project token.

import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { serve, type ServerType } from '@hono/node-server';
import { ROUTES } from '../toegang/access.ts';
import { createApp } from '../app.ts';
import { open } from '../opslag/db.ts';
import {
  handle,
  HANDELINGEN,
  inputSchema,
  NIET_ALS_TOOL,
  PROTOCOL_VERSIONS,
  tools,
} from './mcp.ts';
import { parseProjectTokens, sha256 } from '../toegang/project-tokens.ts';
import { TOKEN } from '../testing.ts';
import { v1App } from './v1.ts';

const MCP = join(import.meta.dirname, 'mcp.ts');
const PROJECT_TOKEN = 'p'.repeat(43);
let server: ServerType;
let url = '';

before(async () => {
  const app = createApp({
    version: 'test',
    db: open(':memory:'),
    token: TOKEN,
    projectTokens: parseProjectTokens(`tafel-agent ${sha256(PROJECT_TOKEN).toString('hex')} proef`),
  });
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve());
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

// ------------------------------------------------------------- the list of tools

test('every route of v1.ts is a tool or named with a reason; no tool without a route', () => {
  const routes = v1App({ db: open(':memory:'), clock: () => new Date(), publicUrl: 'x' })
    .routes.filter((r) => r.method !== 'ALL')
    .map((r) => `${r.method} ${r.path}`);
  const asTool: string[] = Object.values(HANDELINGEN).map((h) => h.route);

  assert.equal(new Set(asTool).size, asTool.length, 'twee tools voor dezelfde route');
  for (const route of asTool) assert.ok(routes.includes(route), `${route} bestaat niet in v1.ts`);
  for (const [route, reason] of Object.entries(NIET_ALS_TOOL)) {
    assert.ok(routes.includes(route), `${route} in NIET_ALS_TOOL bestaat niet in v1.ts`);
    assert.ok(!asTool.includes(route), `${route} is een tool én uitgezonderd`);
    assert.ok(reason.trim(), `${route}: geen reden`);
  }
  assert.deepEqual(
    new Set(routes),
    new Set([...asTool, ...Object.keys(NIET_ALS_TOOL)]),
    'een route van v1.ts is geen tool en niet uitgezonderd',
  );
});

test('each tool has a valid name and schema, and says when only the owner token works', () => {
  for (const t of tools()) {
    assert.match(t.name, /^[a-z_]{1,64}$/);
    if (t.name === 'opruim') continue; // several routes in one reading: opruim.test.ts
    const h = HANDELINGEN[t.name]!;
    assert.equal(t.inputSchema.type, 'object');
    for (const p of h.route.matchAll(/:([a-z]+)/g))
      assert.ok(t.inputSchema.required.includes(p[1]!), `${t.name}: ${p[1]} is niet verplicht`);
    assert.equal(
      t.description.includes('Alleen met het eigenaarstoken'),
      ![...ROUTES.projecttoken, ...ROUTES.deelnemer, ...ROUTES.beheerder].includes(h.route),
      `${t.name}: de eigenaarsnoot klopt niet met de routelijsten`,
    );
  }
  assert.deepEqual(inputSchema(HANDELINGEN.taak_nieuw!).required, ['project', 'titel']);
});

test('passage and concept tools are available over stdio only', async () => {
  const passageTools = Object.entries(HANDELINGEN)
    .filter(([, h]) => h.stdioOnly)
    .map(([name]) => name);
  assert.equal(passageTools.length, 9);
  for (const audience of ['remote', 'remote-owner'] as const) {
    const listed = tools(audience);
    for (const name of passageTools) {
      assert.ok(!listed.some((t) => t.name === name));
      const reply = await handle(
        { baseUrl: url, token: '', agent: undefined },
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } },
        () => assert.fail('an unpublished tool made an API request'),
        () => listed,
      );
      assert.ok(reply && 'error' in reply);
      assert.equal(reply.error.code, -32602);
    }
  }
});

test('kwestie is offered over stdio only, and stdio passes it on to the API', async () => {
  const withKwestie = ['pagina_nieuw', 'pagina_wijzig', 'taak_lijst', 'taak_nieuw', 'taak_wijzig'];
  for (const audience of ['remote', 'remote-owner'] as const)
    assert.doesNotMatch(JSON.stringify(tools(audience)), /kwestie|VBM-/i, audience);
  const stdio = tools('stdio');
  for (const name of withKwestie) {
    const t = stdio.find((tool) => tool.name === name)!;
    assert.ok('kwestie' in t.inputSchema.properties, `${name}: geen kwestie over stdio`);
    assert.match(t.description, /Kwestie|kwestie/);
  }

  const asked: string[] = [];
  const request = (async (input: string | URL | Request) => {
    asked.push(String(input));
    return new Response('[]', { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const call = (publiek: 'stdio' | 'remote') =>
    handle(
      { baseUrl: url, token: '', agent: undefined },
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'taak_lijst', arguments: { kwestie: 'VBM-132' } },
      },
      request,
      () => tools(publiek),
      publiek,
    );

  const viaStdio = await call('stdio');
  assert.ok(viaStdio && 'result' in viaStdio);
  assert.equal(new URL(asked.pop()!).searchParams.get('kwestie'), 'VBM-132');

  const viaRemote = await call('remote');
  assert.ok(viaRemote && 'result' in viaRemote);
  assert.equal((viaRemote.result as { isError?: boolean }).isError, true);
  assert.equal(asked.length, 0, 'remote stuurde kwestie toch naar de API');
});

// ----------------------------------------------------------------- over stdio

type Client = {
  call: (method: string, params?: unknown) => Promise<any>;
  tool: (name: string, args?: unknown) => Promise<{ text: string; isError: boolean }>;
  json: (name: string, args?: unknown) => Promise<any>;
  close: () => void;
};

async function client(token: string, agent?: string): Promise<Client> {
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', MCP],
    {
      env: {
        PATH: process.env.PATH,
        SAMEN_URL: url,
        SAMEN_TOKEN: token,
        SAMEN_ENV_FILE: '/nonexistent',
        ...(agent ? { SAMEN_AGENT: agent } : {}),
      },
    },
  );
  const waiting = new Map<number, (reply: any) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  let next = 1;
  const call = (method: string, params?: unknown) =>
    new Promise<any>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const tool = async (name: string, args?: unknown) => {
    const reply = await call('tools/call', { name, arguments: args });
    assert.ok(reply.result, JSON.stringify(reply.error));
    return { text: reply.result.content[0].text as string, isError: !!reply.result.isError };
  };
  const json = async (name: string, args?: unknown) => {
    const r = await tool(name, args);
    assert.equal(r.isError, false, r.text);
    return JSON.parse(r.text);
  };
  const init = await call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return { call, tool, json, close: () => child.stdin.end() };
}

test('the protocol: initialize, ping, tools/list, unknown tool and method', async () => {
  const c = await client(TOKEN);
  try {
    const odd = await c.call('initialize', { protocolVersion: '1999-01-01' });
    assert.equal(odd.result.protocolVersion, PROTOCOL_VERSIONS[0]);
    assert.equal(odd.result.serverInfo.title, 'Camp');
    assert.deepEqual((await c.call('ping')).result, {});
    const listed = await c.call('tools/list');
    assert.deepEqual(
      listed.result.tools.map((t: any) => t.name),
      [...Object.keys(HANDELINGEN), 'opruim'],
    );
    assert.equal((await c.call('tools/call', { name: 'toString' })).error.code, -32602);
    assert.equal((await c.call('resources/list')).error.code, -32601);
  } finally {
    c.close();
  }
});

test('stdio starts, replies to, lists and resolves a passage thread', async () => {
  const c = await client(TOKEN);
  try {
    const project = 'passages';
    await c.json('project_nieuw', { slug: project, naam: 'Proefproject passages' });
    const page = await c.json('pagina_nieuw', {
      project,
      titel: 'Proefpagina',
      tekst: 'Een tekst om te citeren.',
      status: 'gepubliceerd',
    });
    const id = page.id;
    assert.deepEqual(await c.json('pagina_vermeldingen', { id }), []);
    const created = await c.json('pagina_passage_nieuw', {
      id,
      citaat: 'om te citeren',
      versie: page.gewijzigd,
      tekst: 'Kunt u dit toelichten?',
    });
    const thread = String(created.id);
    await c.json('pagina_passage_reactie', { id, thread, tekst: 'Zeker.' });
    await c.json('pagina_passage_status', { id, thread, status: 'opgelost' });
    const [listed] = await c.json('pagina_passages', { id });
    assert.equal(listed.status, 'opgelost');
    assert.equal(listed.reacties.length, 2);
  } finally {
    c.close();
  }
});

test('with the owner token: a task made, reported done and closed through MCP', async () => {
  const c = await client(TOKEN);
  try {
    await c.json('project_nieuw', { slug: 'proef', naam: 'Proefproject' });
    const p = await c.json('persoon_nieuw', { naam: 'Vormgever', email: 'vorm@example.org' });
    await c.json('lid_toevoegen', { slug: 'proef', persoon: 'vorm@example.org' });
    await c.json('persoon_wijzig', { persoon: String(p.id), afgemeld: true });
    const task = await c.json('taak_nieuw', {
      project: 'proef',
      titel: 'Schetsen',
      vraag: 'Lever je drie schetsen aan?',
      toegewezen_aan: p.id,
      deadline: '2026-12-10',
    });
    assert.match(task.id, /^[0-9a-f]{7}$/);
    assert.equal(task.toegewezen_aan.naam, 'Vormgever');
    assert.match(task.waarschuwing, /Er gaat geen mail/);

    const aanleverlink = 'https://example.test/werk';
    const reported = await c.json('taak_klaar_melden', {
      id: task.id,
      tekst: 'In de map.',
      aanleverlink,
    });
    assert.equal(reported.aanleverlink, aanleverlink);
    assert.equal(reported.status, 'klaar_gemeld');
    assert.equal((await c.json('taak_afronden', { id: task.id })).status, 'afgerond');

    const open = await c.json('taak_lijst', { project: 'proef' });
    assert.deepEqual(open, []);
    const all = await c.json('taak_lijst', { project: 'proef', alle: '1' });
    assert.deepEqual(
      all.map((t: any) => t.status),
      ['afgerond'],
    );
    const log = await c.json('log', { taak: task.id });
    assert.deepEqual(
      log.map((e: any) => [e.actor, e.soort]),
      [
        ['agent:mcp', 'taak.aangemaakt'],
        ['agent:mcp', 'taak.klaar_gemeld'],
        ['agent:mcp', 'taak.afgerond'],
      ],
    );
    const removed = await c.json('lid_verwijderen', { slug: 'proef', persoon: p.id });
    assert.deepEqual(removed, { ok: true });
    await c.json('lid_toevoegen', { slug: 'proef', persoon: p.id });
  } finally {
    c.close();
  }
});

test("a refusal is the API's one Dutch line as a tool error", async () => {
  const c = await client(TOKEN, 'claude');
  try {
    assert.deepEqual(await c.tool('taak_toon', { id: 'abcdef0' }), {
      text: 'onbekende taak abcdef0',
      isError: true,
    });
    const twice = await c.tool('taak_klaar_melden', { id: 'abcdef0', tekst: 'x' });
    assert.equal(twice.isError, true);
    assert.deepEqual(await c.tool('taak_toon', {}), { text: 'id ontbreekt', isError: true });
    assert.deepEqual(await c.tool('taak_lijst', { onzin: 1 }), {
      text: 'onbekend veld: onzin',
      isError: true,
    });
    const badBody = await c.tool('taak_nieuw', { project: 'proef', titel: 'X', onzin: 1 });
    assert.equal(badBody.isError, true);
    assert.match(badBody.text, /onzin/);
  } finally {
    c.close();
  }
  const wrong = await client('fout');
  try {
    assert.deepEqual(await wrong.tool('project_lijst'), {
      text: 'geen geldig token',
      isError: true,
    });
  } finally {
    wrong.close();
  }
});

test('with a project token: its own project only, and no owner routes', async () => {
  const c = await client(PROJECT_TOKEN);
  try {
    const task = await c.json('taak_nieuw', { project: 'proef', titel: 'Teksten' });
    assert.equal((await c.json('taak_vervallen', { id: task.id })).status, 'vervallen');
    const log = await c.json('taak_toon', { id: task.id });
    assert.equal(log.log[0].actor, 'agent:tafel-agent');

    const owner = await c.tool('organisatie_lijst');
    assert.equal(owner.isError, true);
    assert.match(owner.text, /^onbekende route/);
    const elsewhere = await c.tool('taak_nieuw', { project: 'elders', titel: 'X' });
    assert.deepEqual(elsewhere, { text: 'dit token ziet alleen project proef', isError: true });
  } finally {
    c.close();
  }
});

test('SAM-141: taak_reactie asks for the turn, taak_nieuw for the question of an assigned task', async () => {
  assert.deepEqual(inputSchema(HANDELINGEN.taak_reactie!).required, ['id', 'tekst', 'beurt']);
  const c = await client(TOKEN);
  try {
    await c.json('project_nieuw', { slug: 'beurt', naam: 'Proefproject' });
    const p = await c.json('persoon_nieuw', { naam: 'Vormgever', email: 'beurt@example.org' });
    await c.json('lid_toevoegen', { slug: 'beurt', persoon: p.id });
    const nieuw = { project: 'beurt', titel: 'Schetsen', toegewezen_aan: p.id };
    const kaal = await c.tool('taak_nieuw', nieuw);
    assert.equal(kaal.isError, true);
    assert.match(kaal.text, /geef vraag mee/);
    const { id } = await c.json('taak_nieuw', { ...nieuw, vraag: 'Welke schets kies je?' });
    const zonder = await c.tool('taak_reactie', { id, tekst: 'Dank.' });
    assert.equal(zonder.isError, true);
    assert.equal(zonder.text, 'beurt ontbreekt');
    assert.deepEqual((await c.json('taak_toon', { id })).reacties, []);
    const na = await c.json('taak_reactie', { id, tekst: 'Dank.', beurt: 'meldt' });
    assert.equal(na.reacties[0].beurt, 'meldt');
    assert.equal(na.aan_zet, 'toegewezene');
  } finally {
    c.close();
  }
});
