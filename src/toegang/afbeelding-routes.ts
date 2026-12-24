import { eisPaginaPubliek, lezerVan } from '../domein/publiek.ts';
import type { z } from 'zod';
import { Id, Versie } from '../api/v1.ts';
import type { Db } from '../opslag/db.ts';
import {
  BIJLAGE_PATH,
  BIJLAGEN_PATH,
  bewaarBijlage,
  downloadBijlage,
  leesBijlage,
  leesScreenshot,
} from '../opslag/bijlagen.ts';
import {
  TAAK_BIJLAGEN,
  TAAK_BIJLAGE,
  afbeeldingUpload,
  bewaarTaakAfbeelding,
  controleerAfbeelding,
  downloadTaakAfbeelding,
  downloadReactieAfbeelding,
  listTaakBijlagen,
  leesReactie,
  reactieAfbeeldingPad,
} from '../opslag/afbeeldingen.ts';
import { isSessionOwner, unknownRoute, type Req } from './access.ts';
import type { RouteFn } from './verzoek-routes.ts';

export const AFBEELDING_ROUTES = [
  `POST ${TAAK_BIJLAGEN}`,
  `GET ${TAAK_BIJLAGE}`,
  `GET ${reactieAfbeeldingPad('taken')}`,
  `GET ${reactieAfbeeldingPad('paginas')}`,
] as const;

export function taakBijlagenVoor(db: Db, r: Req, id: string) {
  if (r.p.soort !== 'persoon' || r.p.machtiging !== undefined) return {};
  return {
    bijlagen: listTaakBijlagen(db, id),
    screenshot_upload: afbeeldingUpload(isSessionOwner(db, r.p)),
  };
}

export function afbeeldingRoutes(
  db: Db,
  route: RouteFn,
  allowPagina: (r: Req, id: string) => unknown,
  allowTask: (r: Req, id: string) => unknown,
) {
  const idVan = (r: Req) => Id.parse(r.c.req.param('id') ?? '');
  const bijlageVan = (r: Req) => Versie.parse(r.c.req.param('bijlage') ?? '');
  route('GET', BIJLAGE_PATH, (r) => {
    const id = idVan(r);
    allowPagina(r, id);
    return downloadBijlage(db, id, bijlageVan(r), r.c.req.raw);
  });
  route('POST', BIJLAGEN_PATH, async (r) => {
    const id = idVan(r);
    const bijlage = await leesBijlage(r.c);
    return r.c.json(
      r.write(() => {
        if (!isSessionOwner(db, r.p)) throw unknownRoute(r.c);
        eisPaginaPubliek(db, id, lezerVan(db, r.p));
        return bewaarBijlage(r.ctx(), id, bijlage);
      }),
    );
  });
  route('POST', TAAK_BIJLAGEN, async (r) => {
    const id = idVan(r);
    allowTask(r, id);
    const bestand = await leesScreenshot(r.c, isSessionOwner(db, r.p));
    return r.c.json(
      r.write(() => {
        allowTask(r, id);
        controleerAfbeelding(bestand, isSessionOwner(db, r.p));
        return bewaarTaakAfbeelding(r.ctx(), id, bestand);
      }),
    );
  });
  route('GET', TAAK_BIJLAGE, (r) => {
    const id = idVan(r);
    allowTask(r, id);
    return downloadTaakAfbeelding(db, id, bijlageVan(r), r.c.req.raw);
  });
  for (const doel of ['taken', 'paginas'] as const) {
    route('GET', reactieAfbeeldingPad(doel), (r) => {
      const id = idVan(r);
      (doel === 'taken' ? allowTask : allowPagina)(r, id);
      return downloadReactieAfbeelding(
        db,
        doel,
        id,
        Versie.parse(r.c.req.param('reactie') ?? ''),
        r.c.req.raw,
      );
    });
  }
}

export function leesReactieVoor<S extends z.ZodType>(db: Db, r: Req, schema: S) {
  return leesReactie(
    r.c,
    schema,
    isSessionOwner(db, r.p),
    r.p.soort === 'persoon' && r.p.machtiging === undefined,
  );
}
