// `tx` is on the list of the rule; `run` writes past the access layer.
import { tx, run } from '../opslag/db.ts';

export const schrijf = [tx, run];
