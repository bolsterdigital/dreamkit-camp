import type { Rol } from './access.ts';
import { BIJLAGE_DOWNLOAD } from '../opslag/bijlagen.ts';
import { AFBEELDING_ROUTES } from './afbeelding-routes.ts';
import { VERZOEK_ROUTES } from './verzoek-routes.ts';
import { WERKVERSIE_ROUTES } from './werkversie-routes.ts';
import { PERSOONLIJKE_ROUTES } from './persoonlijke-concept-routes.ts';

/**
 * The fixed route list per role, as `METHOD /path` under /v1. Nothing else is reachable for
 * a person or a project token. Changing this list asks for an
 * independent review (CLAUDE.md, frozen decision 4).
 */
export const INBOX_ROUTES = [
  'GET /mijn-meldingen',
  'GET /mijn-meldingen/stand',
  'POST /mijn-meldingen/gelezen',
  'POST /mijn-meldingen/:id/open',
] as const;

export const ZELF_MAIL_ROUTES = [
  'GET /mijn-mailinstellingen',
  'PATCH /mijn-mailinstellingen',
] as const;

const PAGINA_VERSIE_ROUTES = [
  'GET /paginas/:id/versies',
  'GET /paginas/:id/versies/:versie',
] as const;

const PASSAGE_ROUTES = [
  'GET /paginas/:id/passages',
  'POST /paginas/:id/passages',
  'POST /paginas/:id/passages/:thread/reacties',
  'PATCH /paginas/:id/passages/:thread',
  'GET /paginas/:id/vermeldingen',
] as const;

/**
 * Names to mention in a reaction under a task (SAM-58) or a page (SAM-66), reactievermeldingen.ts:
 * for whoever sees the task or page, so a deelnemer not under a concept. Posting the mention is
 * `POST /taken/:id/reacties` or `POST /paginas/:id/reacties`. Not for the Dash grant: it comments
 * on tasks without mentions and not on pages at all.
 */
const REACTIE_VERMELDING_ROUTES = [
  'GET /taken/:id/vermeldingen',
  'GET /paginas/:id/reacties/vermeldingen',
] as const;

/**
 * Following a task or not (SAM-60, volgen.ts): a person's own choice, so for deelnemer and
 * beheerder, on a task they see. Not for a project token: it is nobody, and follows nothing.
 */
const TAAK_VOLGEN_ROUTE = 'POST /taken/:id/volgen';

export const ROUTES: Record<Rol, readonly string[]> = {
  deelnemer: [
    ...VERZOEK_ROUTES.deelnemer,
    ...PERSOONLIJKE_ROUTES,
    ...WERKVERSIE_ROUTES,
    ...ZELF_MAIL_ROUTES,
    ...INBOX_ROUTES,
    ...PAGINA_VERSIE_ROUTES,
    ...PASSAGE_ROUTES,
    'GET /projecten',
    'GET /projecten/:slug',
    'GET /projecten/:slug/leden',
    'GET /paginas',
    'GET /paginas/:id',
    BIJLAGE_DOWNLOAD,
    ...AFBEELDING_ROUTES,
    'POST /paginas',
    'PATCH /paginas/:id',
    'GET /taken',
    'GET /taken/:id',
    ...REACTIE_VERMELDING_ROUTES,
    TAAK_VOLGEN_ROUTE,
    'POST /taken',
    'POST /projecten/:slug/vraag',
    'PATCH /taken/:id',
    'POST /taken/:id/uitstel',
    'POST /taken/:id/afronden',
    'POST /taken/:id/vervallen',
    'POST /taken/:id/heropenen',
    'POST /taken/:id/reacties',
    'POST /paginas/:id/reacties',
    'POST /paginas/:id/reacties/:reactie/bewerken',
    'POST /paginas/:id/reacties/:reactie/intrekken',
    'POST /taken/:id/reacties/:reactie/bewerken',
    'POST /taken/:id/reacties/:reactie/intrekken',
    'POST /taken/:id/klaar-melden',
  ],
  beheerder: [
    ...VERZOEK_ROUTES.beheerder,
    ...PERSOONLIJKE_ROUTES,
    ...WERKVERSIE_ROUTES,
    ...ZELF_MAIL_ROUTES,
    ...INBOX_ROUTES,
    ...PAGINA_VERSIE_ROUTES,
    ...PASSAGE_ROUTES,
    'GET /projecten',
    'GET /projecten/:slug',
    'GET /projecten/:slug/leden',
    'GET /paginas',
    'GET /paginas/:id',
    BIJLAGE_DOWNLOAD,
    ...AFBEELDING_ROUTES,
    'POST /paginas',
    'PATCH /paginas/:id',
    'GET /taken',
    'GET /taken/:id',
    ...REACTIE_VERMELDING_ROUTES,
    TAAK_VOLGEN_ROUTE,
    'POST /taken',
    'PATCH /taken/:id',
    'POST /taken/:id/uitstel-behandelen',
    'POST /taken/:id/reacties',
    'POST /paginas/:id/reacties',
    'POST /paginas/:id/reacties/:reactie/bewerken',
    'POST /paginas/:id/reacties/:reactie/intrekken',
    'POST /taken/:id/reacties/:reactie/bewerken',
    'POST /taken/:id/reacties/:reactie/intrekken',
    'POST /taken/:id/klaar-melden',
    'POST /taken/:id/afronden',
    'POST /taken/:id/vervallen',
    'POST /taken/:id/heropenen',
  ],
  projecttoken: [
    ...VERZOEK_ROUTES.projecttoken,
    ...PASSAGE_ROUTES,
    'GET /projecten',
    'GET /projecten/:slug',
    'GET /projecten/:slug/leden',
    'GET /paginas',
    'GET /paginas/:id',
    'POST /paginas',
    'PATCH /paginas/:id',
    'GET /taken',
    'GET /taken/:id',
    ...REACTIE_VERMELDING_ROUTES,
    'POST /taken',
    'PATCH /taken/:id',
    'POST /taken/:id/reacties',
    'POST /paginas/:id/reacties',
    'POST /paginas/:id/reacties/:reactie/bewerken',
    'POST /paginas/:id/reacties/:reactie/intrekken',
    'POST /taken/:id/reacties/:reactie/bewerken',
    'POST /taken/:id/reacties/:reactie/intrekken',
    'POST /taken/:id/afronden',
    'POST /taken/:id/vervallen',
    'POST /taken/:id/heropenen',
  ],
};

export const PERSOON_TAAK_ROUTES = [
  'POST /projecten/:slug/vraag',
  'POST /taken/:id/uitstel',
  'POST /taken/:id/uitstel-behandelen',
] as const;
