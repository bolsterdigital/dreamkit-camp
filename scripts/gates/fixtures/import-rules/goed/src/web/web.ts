// Forms that look like a breach and are not. In a comment:
// import { EIGENAAR } from '../mail/mailtext.ts';
import type { Db } from '../opslag/db.ts';
import { type Row, tx } from '../opslag/db.ts';
import { eigenNaam } from '../domein/people.ts';
import { EIGENAAR } from '../domein/auteur.ts';
import { signLink } from '../mail/maillinks.ts';
export { paginaWeigering } from '../toegang/access.ts';
export type { TaakView } from '../domein/tasks.ts';

export const inEenString = "import { run } from '../opslag/db.ts'";
export const gebruik = (db: Db, row: Row) => [tx, eigenNaam, EIGENAAR, signLink, db, row];

// A plain string in import() is read, a package as well as a file on the list.
export const later = async () => [
  await import('tinyld/heavy'),
  await import('../mail/maillinks.ts'),
];
