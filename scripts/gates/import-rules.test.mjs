// Imports between the folders of src/ that a review already found wrong (SAM-88). Not a layer
// order: the folders still lean on each other both ways (domein <-> opslag, toegang <-> api; the
// PR planning#77 review), so a rule here comes from a concrete finding and names it. A new rule names
// its review, says what it guards against, and gets a fixture under fixtures/import-rules/ that
// must fail. Runs in `npm test`, so in `npm run verify` (SAM-85).
//
// Imports are read with TypeScript's own parser, not a regex: `import`, `export … from` and
// `import()` all count, an import in a comment or a string does not. `import type` and a
// `type` specifier carry no code and pass every rule here. A dynamic `import()`, a default and a
// namespace import name no symbols, so they count as the whole module. An `import()` whose
// argument is not a plain string (a template, a variable, a sum) names no module the gate can
// read, so it is an error of its own in every file under src/ (SAM-92).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const FIXTURES = fileURLToPath(new URL('fixtures/import-rules', import.meta.url));

const isTest = (path) => /\.test\.[cm]?[jt]s$/.test(path);

export const REGELS = [
  {
    naam: 'mailtekst',
    // PR planning#60 (SAM-71), blocking finding: web.ts took EIGENAAR from the mail's words and wrote
    // its own author rule beside actorName in meldingen.ts; its copy showed a private page
    // concept with the shared name, so the agent's name was gone. The rule and EIGENAAR now
    // live in src/domein/auteur.ts. The mail's words are the mail's own.
    van: (path) => !path.startsWith('src/mail/') && !isTest(path),
    naar: (doel) => doel === 'src/mail/mailtext.ts',
    reden:
      'alleen mail/ gebruikt de mailteksten; de naam van een auteur en EIGENAAR staan in src/domein/auteur.ts (PR planning#60)',
  },
  {
    naam: 'web-via-toegang',
    // PR planning#3 (SAM-2), review: the pages read and write only through the access layer as the
    // person, with one direct read (the own name in the header). That keeps what a person
    // sees on the page the same as what the API gives them (frozen decision 4). From the data
    // folders web/ takes types, constants and pure functions; a read or write of its own goes
    // on this list in review, with its reason, or through the access layer. Since PR planning#79's
    // review (SAM-92) a read is a named function, never `get` itself: with `get` on the list a
    // new query in web.ts went unnoticed.
    van: (path) => path.startsWith('src/web/') && !isTest(path),
    naar: (doel) => /^src\/(opslag|domein|meldingen)\//.test(doel),
    toegestaan: {
      'src/opslag/bijlagen.ts': {
        IMAGE_FORM_MAX: 'constante',
        SCREENSHOT_MIB: 'constante',
        MAX_SCREENSHOTS: 'constante',
      },
      'src/opslag/db.ts': {
        tx: 'pauzeren en afmelden met een ondertekende link: de link is de toestemming',
      },
      'src/domein/people.ts': {
        owner: 'of de lezer Jaap is',
        eigenNaam: 'de eigen naam in de kop (PR planning#3)',
        eigenTaal: 'de eigen profieltaal van wie is ingelogd',
        linkPersoon: 'de persoon achter een geverifieerde ondertekende maillink',
        MAILNIVEAUS: 'constante',
      },
      'src/domein/auteur.ts': {
        EIGENAAR: 'constante',
        gedeeldeNaam: 'de auteursregel (PR planning#60)',
        naamVoorJaap: 'de auteursregel (PR planning#60)',
      },
      'src/domein/tasks.ts': { ASSIGNMENT_WARNINGS: 'constante' },
      'src/domein/reacties.ts': { BEWERKTERMIJN: 'constante' },
      'src/domein/paginas.ts': {
        PAGINA_SOORTEN: 'constante',
        beschikbarePaginaVermeldingen: 'rekent op de projectleden uit de toegangslaag',
      },
      'src/domein/verzoeken.ts': {
        HOE_VAAK: 'constante',
        VERZOEK_STATUSSEN: 'constante',
        VERZOEK_TYPES: 'constante',
      },
      'src/domein/passages.ts': {
        citaatFragmenten: 'rekent op wat de toegangslaag gaf',
        oorspronkelijkeVersies: 'rekent op wat de toegangslaag gaf',
      },
      'src/meldingen/meldingen.ts': { makerOf: 'rekent op een actor' },
    },
    reden:
      'web/ leest via de toegangslaag (PR planning#3); een eigen lezing komt in de lijst van deze regel',
  },
  {
    naam: 'testhulp',
    // PR planning#77 (SAM-87), review: src/testing.ts is loaded only by tests and the proof scripts;
    // it builds databases and principals that production must never have.
    van: (path) => !isTest(path),
    naar: (doel) => doel === 'src/testing.ts',
    reden: 'src/testing.ts is testhulp en komt nooit in productie (PR planning#77)',
  },
];

/** The code files under src/ of `root`, repo-relative with forward slashes. */
function bronbestanden(root) {
  const uit = [];
  const loop = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = posix.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'fixtures' && e.name !== 'node_modules') loop(path);
      } else if (/\.[cm]?[jt]s$/.test(e.name)) uit.push(path);
    }
  };
  loop('src');
  return uit.sort();
}

/** The error for an `import()` the gate cannot read: its argument is not a plain string. */
const ONLEESBAAR =
  'import() zonder gewone string [import-onleesbaar] de controle kan het doel niet lezen; schrijf het pad als gewone string (SAM-92)';

/**
 * The relative imports of one file: the module as a repo path, and the value symbols it takes
 * from it (`null`: the whole module). Type-only imports are left out. An `import()` whose
 * argument is not a plain string gives `naar: null`: no module the gate can name.
 */
export function imports(path, text) {
  const bron = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const uit = [];
  const doel = (spec) => posix.normalize(posix.join(posix.dirname(path), spec));
  const kijk = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.startsWith('.')
    ) {
      const naar = doel(node.moduleSpecifier.text);
      if (ts.isImportDeclaration(node)) {
        const c = node.importClause;
        if (!c) uit.push({ naar, namen: null });
        else if (!c.isTypeOnly) {
          const b = c.namedBindings;
          if (c.name || (b && ts.isNamespaceImport(b))) uit.push({ naar, namen: null });
          else if (b) {
            const namen = b.elements
              .filter((e) => !e.isTypeOnly)
              .map((e) => (e.propertyName ?? e.name).text);
            if (namen.length) uit.push({ naar, namen });
          }
        }
      } else if (!node.isTypeOnly) {
        const c = node.exportClause;
        if (!c || !ts.isNamedExports(c)) uit.push({ naar, namen: null });
        else {
          const namen = c.elements
            .filter((e) => !e.isTypeOnly)
            .map((e) => (e.propertyName ?? e.name).text);
          if (namen.length) uit.push({ naar, namen });
        }
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const spec = node.arguments[0];
      if (!spec || !ts.isStringLiteral(spec)) uit.push({ naar: null, namen: null });
      else if (spec.text.startsWith('.')) uit.push({ naar: doel(spec.text), namen: null });
    }
    ts.forEachChild(node, kijk);
  };
  kijk(bron);
  return uit;
}

/** Every import under `root`/src that breaks a rule, and the allowances nothing uses. */
export function overtredingen(root, regels = REGELS) {
  const fouten = [];
  const gebruikt = new Set();
  for (const path of bronbestanden(root)) {
    const text = readFileSync(join(root, ...path.split('/')), 'utf8');
    for (const { naar, namen } of imports(path, text)) {
      if (naar === null) {
        fouten.push(`${path}: ${ONLEESBAAR}`);
        continue;
      }
      for (const regel of regels) {
        if (!regel.van(path) || !regel.naar(naar)) continue;
        const mag = regel.toegestaan?.[naar] ?? {};
        if (namen === null) {
          fouten.push(`${path}: importeert heel ${naar} [${regel.naam}] ${regel.reden}`);
          continue;
        }
        for (const naam of namen) {
          if (Object.hasOwn(mag, naam)) gebruikt.add(`${regel.naam} ${naar} ${naam}`);
          else
            fouten.push(`${path}: importeert ${naam} uit ${naar} [${regel.naam}] ${regel.reden}`);
        }
      }
    }
  }
  const ongebruikt = regels.flatMap((regel) =>
    Object.entries(regel.toegestaan ?? {}).flatMap(([naar, namen]) =>
      Object.keys(namen)
        .filter((naam) => !gebruikt.has(`${regel.naam} ${naar} ${naam}`))
        .map((naam) => `${regel.naam}: ${naam} uit ${naar} wordt niet meer geïmporteerd`),
    ),
  );
  return { fouten, ongebruikt };
}

test('src keeps every import rule, and every allowance is still used', () => {
  const { fouten, ongebruikt } = overtredingen(ROOT);
  assert.deepEqual(fouten, [], 'zie de regel in scripts/gates/import-rules.test.mjs');
  assert.deepEqual(ongebruikt, [], 'haal deze uit de lijst van de regel');
});

test('every rule names its review and the reason of an allowance', () => {
  const bron = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  for (const regel of REGELS) {
    assert.match(regel.reden, /\(PR (?:planning)?#\d+\)/, `${regel.naam}: de reden noemt de PR`);
    const blok = bron.slice(bron.indexOf(`naam: '${regel.naam}'`));
    assert.match(
      blok.slice(0, 400),
      /\/\/ PR (?:planning)?#\d+/,
      `${regel.naam}: een commentaar noemt de review`,
    );
    for (const [naar, namen] of Object.entries(regel.toegestaan ?? {}))
      for (const [naam, waarom] of Object.entries(namen))
        assert.ok(waarom.length > 5, `${regel.naam}: ${naam} uit ${naar} noemt een reden`);
  }
});

test('a tree that keeps the rules passes, with the forms that look like a breach', () => {
  const { fouten } = overtredingen(join(FIXTURES, 'goed'));
  assert.deepEqual(fouten, []);
});

/** Per rule, a tree that breaks it once, and the one line the gate must give. */
const MOET_FALEN = {
  'mailtekst-web': 'src/web/web.ts: importeert EIGENAAR uit src/mail/mailtext.ts [mailtekst]',
  'mailtekst-meldingen':
    'src/meldingen/meldingen.ts: importeert EIGENAAR uit src/mail/mailtext.ts [mailtekst]',
  'mailtekst-export': 'src/web/naam.ts: importeert EIGENAAR uit src/mail/mailtext.ts [mailtekst]',
  'web-leest-zelf': 'src/web/web.ts: importeert run uit src/opslag/db.ts [web-via-toegang]',
  'web-leest-get': 'src/web/web.ts: importeert get uit src/opslag/db.ts [web-via-toegang]',
  'import-template': 'src/web/web.ts: import() zonder gewone string [import-onleesbaar]',
  'import-variabele': 'src/domein/tasks.ts: import() zonder gewone string [import-onleesbaar]',
  'web-domein-dynamisch': 'src/web/web.ts: importeert heel src/domein/tasks.ts [web-via-toegang]',
  'web-namespace': 'src/web/web.ts: importeert heel src/meldingen/meldingen.ts [web-via-toegang]',
  testhulp: 'src/domein/tasks.ts: importeert maakDb uit src/testing.ts [testhulp]',
};

for (const [naam, regel] of Object.entries(MOET_FALEN))
  test(`${naam} fails`, () => {
    const { fouten } = overtredingen(join(FIXTURES, naam));
    assert.equal(fouten.length, 1, fouten.join('\n'));
    assert.ok(fouten[0].startsWith(regel), `expected "${regel}" in:\n${fouten[0]}`);
  });

test('every fixture is tested', () => {
  const mappen = readdirSync(FIXTURES).filter((m) => m !== 'goed');
  assert.deepEqual(mappen.sort(), Object.keys(MOET_FALEN).sort());
});
