// PR planning#60: the page writes its own author rule with the mail's EIGENAAR.
import { EIGENAAR } from '../mail/mailtext.ts';

export const wie = (actor: string) => (actor.startsWith('agent:') ? EIGENAAR : actor);
