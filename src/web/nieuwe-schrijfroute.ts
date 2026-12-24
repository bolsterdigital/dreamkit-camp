import type { Answer, Person } from './web.ts';
import { DEELNEMER_SOORTEN } from '../toegang/paginaweigering.ts';
import { PAGINA_SOORTEN, type PaginaSoort } from '../domein/paginas.ts';
import type { werkidentiteit } from './werkidentiteit.ts';

// A role can change while an editor is open. An existing document, or the
// signed identity of a provisional document, determines its storage route.
// The APIs continue to enforce the writer's current rights on that route.
export async function nieuweSchrijfroute(
  ask: (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>,
  identiteit: ReturnType<typeof werkidentiteit>,
  me: Person,
  slug: string,
  deelnemer: boolean,
  id?: string,
  bewijs?: string,
  vereistWerk = false,
) {
  const pad = `/p/${slug}/nieuw`;
  const werkBewijs = !!id && identiteit.geldig(me.persoon, pad, id, bewijs);
  const bewaardBewijs = !!id && identiteit.geldig(me.persoon, `${pad}#bewaard`, id, bewijs);
  const kladBewijs = !!id && identiteit.geldig(me.persoon, `${pad}#klad`, id, bewijs);
  const werk = id ? await ask(me, 'GET', `/werkversies/${id}`) : undefined;
  const eigenWerk = werk?.status === 200 && werk.body.project === slug && !werk.body.bron;
  const klad =
    id && !eigenWerk && !werkBewijs && !bewaardBewijs
      ? await ask(
          me,
          'GET',
          `/persoonlijke-concepten/klad?project=${slug}&sleutel=${id}&afgesloten=1`,
        )
      : undefined;
  const eigenKlad = klad?.status === 200;
  const persoonlijk =
    !eigenWerk &&
    !werkBewijs &&
    !bewaardBewijs &&
    (eigenKlad || kladBewijs || (!vereistWerk && deelnemer));
  // A provisional proof can survive a lost save response. If the ID now
  // exists but the API denies access, it must never become provisional again.
  const bezet = werkBewijs && !eigenWerk && (werk?.status !== 404 || werk.veld === 'werk');
  return {
    persoonlijk,
    werk: eigenWerk ? werk.body : undefined,
    klad: eigenKlad ? klad.body : undefined,
    voorlopig: persoonlijk ? kladBewijs || (deelnemer && !bewijs) : werkBewijs,
    ongeldigBewijs: !!bewijs && !werkBewijs && !bewaardBewijs && !kladBewijs,
    ontoegankelijkWerk: (bewaardBewijs || bezet) && !eigenWerk,
    magSoortHerstellen: !persoonlijk && (eigenWerk || (werkBewijs && !bezet)),
  };
}

// Only a known kind refused by the current role on an authorized work route
// gets a recoverable editor response. The private APIs still return 404.
export function geweigerdeSoort(
  route: Awaited<ReturnType<typeof nieuweSchrijfroute>>,
  deelnemer: boolean,
  soort?: string,
) {
  return (
    deelnemer &&
    route.magSoortHerstellen &&
    PAGINA_SOORTEN.includes(soort as PaginaSoort) &&
    soort !== 'verzoek' &&
    !DEELNEMER_SOORTEN.includes(soort as PaginaSoort)
  );
}
