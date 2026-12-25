// The settings of a client of the API (the CLI and the MCP server): SAMEN_URL, SAMEN_TOKEN and
// SAMEN_AGENT from the environment, or else from ~/.config/samen/env (KEY=value lines;
// SAMEN_ENV_FILE points elsewhere). The environment wins.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function envFile(): Record<string, string> {
  const path = process.env.SAMEN_ENV_FILE ?? join(homedir(), '.config/samen/env');
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export type ClientEnv = { baseUrl: string; token: string; agent: string | undefined };

export function clientEnv(): ClientEnv {
  const file = envFile();
  const setting = (key: string) => process.env[key] ?? file[key];
  return {
    baseUrl: setting('SAMEN_URL') ?? 'http://127.0.0.1:8793',
    token: setting('SAMEN_TOKEN') ?? '',
    agent: setting('SAMEN_AGENT'),
  };
}

/** What the API answered: its JSON, or its refusal in `data.error`. Status 0: no connection. */
export type Antwoord = { ok: boolean; status: number; data: any };

/** One request to the API with the token and agent of `env`; the CLI and the MCP server share it. */
export async function stuur(
  env: ClientEnv,
  method: string,
  pad: string,
  body?: unknown,
  request: typeof fetch = fetch,
): Promise<Antwoord> {
  const headers: Record<string, string> = env.token ? { authorization: `Bearer ${env.token}` } : {};
  if (env.agent) headers['x-samen-agent'] = env.agent;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await request(new URL(pad, env.baseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const error = `kan ${env.baseUrl} niet bereiken (${(err as Error).message})`;
    return { ok: false, status: 0, data: { error } };
  }
  if (res.status === 204) return { ok: true, status: 204, data: null };
  const data = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as any;
  if (res.ok) return { ok: true, status: res.status, data };
  return { ok: false, status: res.status, data: { error: data?.error ?? `HTTP ${res.status}` } };
}
