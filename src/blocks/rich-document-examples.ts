const tabel = `| Zaal | Stand |
| --- | --- |
| Noord | {:status positive Vrij} |
| Zuid | {:status negative Bezet} |
| West | {:status unknown Onbekend} |`;

const kolommen = (inhoud: string) => '\x60\x60\x60samen:kolommen\n' + inhoud + '\n\x60\x60\x60';
const twee = `titel: Doel

Kies een zaal voor de bijeenkomst.

titel: Peildatum

De stand is die van maandagochtend.`;

export const opmaakVoorbeelden = [
  tabel,
  kolommen(twee),
  kolommen(`${twee}

titel: Volgende stap

Vraag de beheerder om bevestiging.`),
] as const;
