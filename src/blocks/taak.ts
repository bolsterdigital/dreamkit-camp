// `samen:taak`: one task, embedded in a page, with its state as it is now (title, assignee,
// deadline, status) and a link to /t/<id>. The page is not edited when the task changes: the
// block reads the task at the moment the page is shown.
//
//   ```samen:taak
//   abc1234
//   ```

import { html } from 'hono/html';
import { z } from 'zod';
import { get } from '../opslag/db.ts';
import type { Blok } from './types.ts';

const schema = z.object({ id: z.string().regex(/^[0-9a-f]{7}$/, 'id is 7 hex-tekens') }).strict();

export const taak: Blok<typeof schema> = {
  schema,
  kaal: 'id',
  // A task of another project, or under a concept for one who does not see concepts, is
  // refused like one that does not exist: same line.
  controleer: ({ id }, { db, projectId, zonderConcept, pagina }) => {
    const row = get(
      db,
      `SELECT t.project_id, t.pagina_id, p.deelmodus, p.status AS pagina_status
       FROM taken t LEFT JOIN paginas p ON p.id = t.pagina_id WHERE t.id = ?`,
      id,
    );
    const seen =
      row &&
      Number(row.project_id) === projectId &&
      !(zonderConcept && row.pagina_status === 'concept') &&
      (row.deelmodus !== 'personen' || row.pagina_id === pagina);
    return seen
      ? null
      : 'Een taakblok verwijst naar een taak die je niet kunt zien. Haal het blok weg of vraag de beheerder.';
  },
  render: async ({ id }, lezer) => {
    const kopij = lezer.toon.kopij;
    const t = await lezer.taak(id);
    // Unknown, of another project, under a concept: one and the same line, without the id.
    if (!t)
      return html`<div class="blok blok-taak">
        <p class="meta">${kopij.tekst('unknownTask')}</p>
      </div>`;
    if (lezer.getoondeTaken.has(t.id)) return html``;
    lezer.getoondeTaken.add(t.id);
    return html`<div class="blok blok-taak">
      <p class="blok-titel"><a href="/t/${t.id}">${t.titel}</a></p>
      <p class="meta">
        ${kopij.html('taskSummary', lezer.toon.status(t.status), t.toegewezen_aan?.naam ?? kopij.tekst('unassignedValue'), lezer.toon.deadline(t))}
      </p>
    </div>`;
  },
};
