import { EIGENAAR } from '../mail/mailtext.ts';

export const actorName = (actor: string) => (actor === 'eigenaar' ? EIGENAAR : actor);
