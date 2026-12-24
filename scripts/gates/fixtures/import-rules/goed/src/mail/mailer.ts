// The mail itself uses its words.
import { EIGENAAR } from '../domein/auteur.ts';
import { renderDigest } from './mailtext.ts';

export const mail = () => renderDigest(EIGENAAR);
