import { createHmac, timingSafeEqual } from 'node:crypto';

export const werkUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// A provisional ID has no database row yet. Bind the URL hint to the writer
// and the canonical editor path. The API still checks access on every write.
export function werkidentiteit(secret: string) {
  const bewijs = (persoon: number, pad: string, id: string) =>
    createHmac('sha256', secret)
      .update(JSON.stringify(['camp:voorlopig-werk:v1', persoon, pad, id]))
      .digest('base64url');
  return {
    bewijs,
    geldig(persoon: number, pad: string, id: string, kandidaat: string | undefined) {
      return (
        !!secret &&
        werkUuid.test(id) &&
        !!kandidaat &&
        /^[A-Za-z0-9_-]{43}$/.test(kandidaat) &&
        timingSafeEqual(Buffer.from(kandidaat), Buffer.from(bewijs(persoon, pad, id)))
      );
    },
  };
}
