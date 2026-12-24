// `samen:takenlijst`: the tasks under this page, as the reader sees them, optionally only
// those with one status or for one person (by numeric id, as people name each other).
//
//   ```samen:takenlijst
//   status: open
//   persoon: 12
//   ```

import { html } from 'hono/html';
import { z } from 'zod';
import { TASK_STATUSES } from '../domein/tasks.ts';
import type { Blok } from './types.ts';

const schema = z
  .object({
    status: z.enum(TASK_STATUSES).optional(),
    persoon: z
      .string()
      .regex(/^[1-9]\d{0,8}$/, 'persoon is een numeriek id')
      .transform(Number)
      .optional(),
  })
  .strict();

export const takenlijst: Blok<typeof schema> = {
  schema,
  render: ({ status, persoon }, lezer) => {
    const kopij = lezer.toon.kopij;
    const passend = lezer.takenVanPagina.filter(
      (t) =>
        (status === undefined || t.status === status) &&
        (persoon === undefined || t.toegewezen_aan?.id === persoon),
    );
    if (!passend.length)
      return html`<div class="blok blok-takenlijst">
        <p class="meta">${kopij.tekst('noMatchingTasks')}</p>
      </div>`;
    const taken = passend.filter((t) => !lezer.getoondeTaken.has(t.id));
    if (!taken.length) return html``;
    for (const t of taken) lezer.getoondeTaken.add(t.id);
    return html`<div class="blok blok-takenlijst">
      <ul class="lijst">
        ${taken.map(
          (t) =>
            html`<li>
              <a href="/t/${t.id}">${t.titel}</a>
              <p class="meta">
                ${kopij.html('taskSummary', lezer.toon.status(t.status), t.toegewezen_aan?.naam ?? kopij.tekst('unassignedValue'), lezer.toon.deadline(t))}
              </p>
            </li>`,
        )}
      </ul>
    </div>`;
  },
};
