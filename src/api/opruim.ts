// What was left behind in a project (SAM-142): answered tasks and passage threads that nobody
// closed. The CLI (`samen opruim`) and the MCP server (tool `opruim`) share this one reading.
// It only reads, through routes that exist, so it shows what the token may see and nothing
// more; closing is a command of its own, which every point names.
//
// "Jaap or an agent" is the rule of domein/auteur.ts. Which person is Jaap only the owner token
// can read (/v1/personen); with a project token an answer he gave in the app himself stays in
// the group that waits, and the answer says so.

import { isJaap } from '../domein/auteur.ts';
import type { Antwoord } from './clientenv.ts';

/** How a point names its command: for the shell, or as a tool with its arguments. */
export type Vorm = 'cli' | 'mcp';

export type Punt = {
  id: string;
  /** The number of the passage thread on page `id`. */
  gesprek?: number;
  titel: string;
  citaat?: string;
  url: string;
  stil_sinds: string;
  stil_dagen: number;
  commando: string;
};
export type Groep = { groep: string; titel: string; uitleg: string; punten: Punt[] };
export type Opruimlijst = { project: string; url: string; groepen: Groep[]; let_op?: string };

/** The API's own refusal, as its one Dutch line. */
export class Weigering extends Error {}

const DAG = 24 * 60 * 60 * 1000;
const tool = (naam: string, args: Record<string, unknown>) => `${naam} ${JSON.stringify(args)}`;

const COMMANDO = {
  cli: {
    afronden: (id: string) => `samen taak afronden ${id}`,
    deadline: (id: string, datum: string) => `samen taak wijzig ${id} --deadline ${datum}`,
    toewijzen: (id: string) => `samen taak wijzig ${id} --voor <persoon> --vraag "<vraag>"`,
    oplossen: (id: string, g: number) => `samen pagina gesprek ${id} ${g} opgelost`,
    antwoorden: (id: string, g: number) => `samen pagina reactie ${id} "<antwoord>" --gesprek ${g}`,
  },
  mcp: {
    afronden: (id: string) => tool('taak_afronden', { id }),
    deadline: (id: string, deadline: string) => tool('taak_wijzig', { id, deadline }),
    toewijzen: (id: string) =>
      tool('taak_wijzig', { id, toegewezen_aan: '<persoon>', vraag: '<vraag>' }),
    oplossen: (id: string, g: number) =>
      tool('pagina_passage_status', { id, thread: String(g), status: 'opgelost' }),
    antwoorden: (id: string, g: number) =>
      tool('pagina_passage_reactie', { id, thread: String(g), tekst: '<antwoord>' }),
  },
} as const;

export async function opruim(
  get: (pad: string) => Promise<Antwoord>,
  project: string,
  vorm: Vorm,
  nu: Date = new Date(),
): Promise<Opruimlijst> {
  const lees = async (pad: string) => {
    const { ok, data } = await get(pad);
    if (!ok) throw new Weigering(data.error);
    return data;
  };
  const slug = encodeURIComponent(project);
  const { url } = await lees(`/v1/projecten/${slug}`);
  const basis = String(url).slice(0, String(url).lastIndexOf('/p/'));
  const commando = COMMANDO[vorm];
  const stil = (sinds: string) => ({
    stil_sinds: sinds,
    stil_dagen: Math.max(0, Math.floor((nu.getTime() - Date.parse(sinds)) / DAG)),
  });

  const personen = await get('/v1/personen');
  // 404 is how the API hides a route from a token; anything else is a real failure.
  if (!personen.ok && personen.status !== 404) throw new Weigering(personen.data.error);
  const eigenaar: number | null = personen.ok
    ? (personen.data.find((p: any) => p.eigenaar)?.id ?? null)
    : null;

  const beantwoord: Punt[] = [];
  const vanNiemand: Punt[] = [];
  for (const t of await lees(`/v1/taken?project=${slug}&status=open`)) {
    const punt = { id: t.id, titel: t.titel, url: `${basis}/t/${t.id}` };
    if (t.aan_zet === 'maker')
      beantwoord.push({
        ...punt,
        ...stil(t.aan_zet_sinds),
        // An open request for more time is settled by a date, not by closing the task.
        commando: t.uitstel ? commando.deadline(t.id, t.uitstel.deadline) : commando.afronden(t.id),
      });
    else if (!t.toegewezen_aan) {
      // A comment does not touch `gewijzigd` of the task, so the list alone cannot tell.
      const { reacties } = await lees(`/v1/taken/${t.id}`);
      const laatste = [t.gewijzigd, ...reacties.map((r: any) => r.aangemaakt)].sort().at(-1);
      vanNiemand.push({ ...punt, ...stil(laatste), commando: commando.toewijzen(t.id) });
    }
  }

  const gesprekBeantwoord: Punt[] = [];
  const gesprekWacht: Punt[] = [];
  // One page at a time: placing quotes in a long text is work for the server.
  for (const p of await lees(`/v1/paginas?project=${slug}`)) {
    // On a concept the API takes no answer and no status, so there is nothing to handle.
    if (p.status === 'concept') continue;
    for (const g of await lees(`/v1/paginas/${p.id}/passages`)) {
      if (g.status !== 'open') continue;
      const dicht = isJaap(g.reacties.at(-1)?.auteur ?? g.auteur, eigenaar);
      (dicht ? gesprekBeantwoord : gesprekWacht).push({
        id: p.id,
        gesprek: g.id,
        titel: p.titel,
        citaat: g.citaat,
        url: `${basis}/b/${p.id}#passage-${g.id}`,
        ...stil(g.gewijzigd),
        commando: (dicht ? commando.oplossen : commando.antwoorden)(p.id, g.id),
      });
    }
  }

  const groep = (naam: string, titel: string, uitleg: string, punten: Punt[]): Groep => ({
    groep: naam,
    titel,
    uitleg,
    punten: punten.sort((a, b) => a.stil_sinds.localeCompare(b.stil_sinds)),
  });
  return {
    project,
    url,
    groepen: [
      groep(
        'taken_beantwoord',
        'Beantwoorde open taken',
        'Is het antwoord verwerkt, rond de taak dan af. Is er nog iets nodig, leg hem terug met een reactie met beurt vraagt. Vraagt iemand uitstel, geef de taak dan een datum.',
        beantwoord,
      ),
      groep(
        'taken_zonder_toegewezene',
        'Open taken zonder toegewezene',
        'Wijs de taak toe met een vraag, of laat hem vervallen.',
        vanNiemand,
      ),
      groep(
        'gesprekken_beantwoord',
        'Passagegesprekken met het laatste woord van Jaap of een agent',
        'Is het verwerkt, zet het gesprek dan op opgelost. Wacht je nog op de ander, laat het dan open.',
        gesprekBeantwoord,
      ),
      groep(
        'gesprekken_wachten',
        'Passagegesprekken die op Jaap of een agent wachten',
        'Beantwoord het gesprek en zet het op opgelost zodra het verwerkt is.',
        gesprekWacht,
      ),
    ],
    ...(!personen.ok && {
      let_op:
        'dit token ziet niet welke persoon Jaap is: een gesprek waarin hij zelf in de app antwoordde, staat bij de gesprekken die wachten',
    }),
  };
}
