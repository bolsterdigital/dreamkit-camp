// A query of its own in web.ts: `get` is no longer on the list of the rule (SAM-92).
import { get, tx } from '../opslag/db.ts';

export const lees = [get, tx];
