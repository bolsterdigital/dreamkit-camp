// Who is asking: the one value the access layer decides on (access.ts). app.ts makes it from
// the request (owner token, project token or session cookie) and hands it to the routes as a
// binding, so a route cannot run without one.

export type Principal =
  /**
   * Jaap's CLI with SAMEN_TOKEN: the owner API. `actor` is agent:<naam> with X-Samen-Agent,
   * otherwise persoon:<id> of the person with the flag eigenaar, or eigenaar if nobody has it.
   */
  | { soort: 'eigenaar'; actor: string; persoon?: number }
  /** A person logged in with Dreamkit ID (`subject`, as the session says); actor persoon:<id>. */
  | { soort: 'persoon'; persoon: number; subject: string; actor: string; machtiging?: number }
  /** An agent with a project token; actor agent:<naam van het token>. */
  | { soort: 'projecttoken'; naam: string; project: string; actor: string };

export type Env = { Bindings: { principal: Principal; mcpProjectCreate?: boolean } };
