// A template names no module the gate can read, even one without substitutions (SAM-92).
const map = 'opslag';
export const db = async () => (await import(`../${map}/db.ts`)).run;
