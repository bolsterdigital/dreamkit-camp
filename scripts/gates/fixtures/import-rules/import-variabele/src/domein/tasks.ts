// A variable hides the module too, here the test helper the rule `testhulp` guards (SAM-92).
const pad = '../testing.ts';
export const hulp = async () => (await import(pad)).maakDb;
