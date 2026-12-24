// The routes of verzoeken (SAM-96, src/domein/verzoeken.ts) in the access layer. Their own module
// so access.ts only shrinks (scripts/gates); the rules are the layer's own: a route here is open
// only to the roles whose list in ROUTES (access.ts) spreads VERZOEK_ROUTES in, and every route
// first asks allowPagina, so a verzoek a role does not see answers as an unknown page.
//
// Who does what (architectuur § Verzoeken):
//   - supporting is a person's own choice (deelnemer, beheerder), never a project token's;
//   - confirming the summary is the author's (verzoeken.ts checks the actor), reached as a person;
//   - status and summary are a beheerder's and a project token's, as other management is.

import { body } from '../api/bodies.ts';
import { BevestigBody, Id, SamenvattingBody, SteunBody, VerzoekStatusBody } from '../api/v1.ts';
import { get, type Db, type Row } from '../opslag/db.ts';
import { notFound } from '../errors.ts';
import { paginaDetail } from '../domein/paginas.ts';
import {
  bevestigSamenvatting,
  magScreenshotToevoegen,
  zetSamenvatting,
  zetSteun,
  zetVerzoekStatus,
} from '../domein/verzoeken.ts';
import { isSessionOwner, type Req } from './access.ts';
import {
  MAX_SCREENSHOTS,
  SCREENSHOT_MIB,
  SCREENSHOTS_PATH,
  bewaarBijlage,
  leesScreenshot,
  listBijlagen,
} from '../opslag/bijlagen.ts';

/** The access layer's own `route`: it refuses a key that is in no list. */
export type RouteFn = (
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  handler: (r: Req) => Response | Promise<Response>,
) => void;

const STEUN = 'POST /paginas/:id/steun';
const BEVESTIGEN = 'POST /paginas/:id/bevestigen';
const STATUS = 'POST /paginas/:id/verzoek-status';
const SAMENVATTING = 'POST /paginas/:id/samenvatting';
const SCREENSHOT = `POST ${SCREENSHOTS_PATH}`;

export const VERZOEK_ROUTES = {
  deelnemer: [STEUN, BEVESTIGEN, SCREENSHOT],
  beheerder: [STEUN, BEVESTIGEN, STATUS, SAMENVATTING, SCREENSHOT],
  projecttoken: [STATUS, SAMENVATTING],
} as const;

export function bijlagenVoor(db: Db, r: Req, id: string, pagina: Row) {
  if (r.p.soort !== 'persoon' || r.p.machtiging !== undefined) return {};
  const eigenaar = isSessionOwner(db, r.p);
  return {
    bijlagen: listBijlagen(db, id),
    screenshot_upload: magScreenshotToevoegen(pagina, r.p.actor, eigenaar)
      ? { mib: SCREENSHOT_MIB[eigenaar ? 'eigenaar' : 'deelnemer'], aantal: MAX_SCREENSHOTS }
      : undefined,
  };
}

type Deps = {
  db: Db;
  route: RouteFn;
  allowPagina: (r: Req, id: string) => unknown;
  /** The page as the access layer gives it: tasks as an outsider sees them. */
  toon: (detail: ReturnType<typeof paginaDetail>) => object;
};

export function verzoekRoutes({ db, route, allowPagina, toon }: Deps) {
  route('POST', SCREENSHOTS_PATH, async (r) => {
    const id = Id.parse(r.c.req.param('id') ?? '');
    const controleer = () => {
      allowPagina(r, id);
      const eigenaar = isSessionOwner(db, r.p);
      const pagina = get(db, 'SELECT soort, auteur FROM paginas WHERE id = ?', id);
      if (!pagina || !magScreenshotToevoegen(pagina, r.p.actor, eigenaar))
        throw notFound(`onbekende pagina ${id}`);
      return eigenaar;
    };
    const eigenaar = controleer();
    const bestand = await leesScreenshot(r.c, eigenaar);
    return r.c.json(
      r.write(() => {
        const nogEigenaar = controleer();
        if (eigenaar && !nogEigenaar) throw notFound(`onbekende pagina ${id}`);
        return bewaarBijlage(r.ctx(), id, bestand, true);
      }),
    );
  });

  const verzoekRoute = <T>(
    sleutel: string,
    lees: (r: Req) => Promise<T>,
    doe: (r: Req, id: string, invoer: T) => void,
  ) => {
    const [method, path] = sleutel.split(' ') as ['POST', string];
    route(method, path, async (r) => {
      const id = Id.parse(r.c.req.param('id') ?? '');
      const invoer = await lees(r);
      const detail = r.write(() => {
        allowPagina(r, id);
        doe(r, id, invoer);
        return paginaDetail(db, id);
      });
      return r.c.json(toon(detail));
    });
  };

  verzoekRoute(
    STATUS,
    (r) => body(r.c, VerzoekStatusBody),
    (r, id, b) => zetVerzoekStatus(r.ctx(), id, b, { eigenaar: isSessionOwner(db, r.p) }),
  );
  verzoekRoute(
    SAMENVATTING,
    (r) => body(r.c, SamenvattingBody),
    (r, id, b) => zetSamenvatting(r.ctx(), id, b.tekst),
  );
  verzoekRoute(
    BEVESTIGEN,
    (r) => body(r.c, BevestigBody),
    (r, id, b) => bevestigSamenvatting(r.ctx(), id, b.samenvatting_op),
  );
  verzoekRoute(
    STEUN,
    (r) => body(r.c, SteunBody),
    (r, id, b) => {
      // Only people reach this route (ROUTES); the check keeps the type honest.
      if (r.p.soort !== 'persoon') throw notFound(`onbekende pagina ${id}`);
      zetSteun(r.ctx(), id, r.p.persoon, b.steun);
    },
  );
}
