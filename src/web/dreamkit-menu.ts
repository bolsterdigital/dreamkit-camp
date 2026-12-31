import { readFileSync } from 'node:fs';
import { html } from 'hono/html';
import { z } from 'zod';
import type { Taal } from '../taal/profieltaal.ts';

// Vendored from the portal's public v1 contract at d2508a7. Refresh the files together and do
// not edit the copies here: a change to the shared form starts in the portal.
export const menuCss = readFileSync(new URL('./dreamkit-menu/menu.css', import.meta.url), 'utf8');
export const shellCss = readFileSync(new URL('./dreamkit-menu/shell.css', import.meta.url), 'utf8');

const order = ['portal', 'docs', 'support'] as const;
const fallback = {
  portal: {
    href: 'https://portal.dreamkit.eu/',
    label: { nl: 'Portaal', en: 'Portal', de: 'Portal', it: 'Portale' },
    description: {
      nl: 'Projecten en facturen',
      en: 'Projects and invoices',
      de: 'Projekte und Rechnungen',
      it: 'Progetti e fatture',
    },
  },
  docs: {
    href: 'https://docs.dreamkit.eu/',
    label: { nl: 'Docs', en: 'Docs', de: 'Docs', it: 'Docs' },
    description: {
      nl: 'Handleidingen en Academy',
      en: 'Guides and Academy',
      de: 'Anleitungen und Academy',
      it: 'Guide e Academy',
    },
  },
  support: {
    href: 'https://support.dreamkit.eu/',
    label: { nl: 'Support', en: 'Support', de: 'Support', it: 'Support' },
    description: {
      nl: 'Vragen stellen en volgen',
      en: 'Ask and follow up on questions',
      de: 'Fragen stellen und verfolgen',
      it: 'Fai domande e segui le risposte',
    },
  },
};

const publicText = (max: number) => z.string().trim().min(1).max(max).catch('');
const localized = (max: number) => z.object({ nl: publicText(max), en: publicText(max) });
const destination = (href: string) => {
  const origin = new URL(href).origin;
  return z
    .object({
      href: z
        .url()
        .transform((value) => new URL(value))
        .refine(
          (url) =>
            url.protocol === 'https:' && url.origin === origin && !url.username && !url.password,
        )
        .transform((url) => url.href),
      label: localized(32).optional(),
      description: localized(80).optional(),
    })
    .partial()
    .catch({});
};
const catalog = z.object({
  version: z.literal(1),
  links: z.object({
    portal: destination(fallback.portal.href).optional(),
    docs: destination(fallback.docs.href).optional(),
    support: destination(fallback.support.href).optional(),
  }),
});
type Catalog = z.infer<typeof catalog>;

export function readDreamkitCatalog(file: URL): Catalog | undefined {
  try {
    return catalog.safeParse(JSON.parse(readFileSync(file, 'utf8'))).data;
  } catch {
    // A missing or unreadable bundled catalog leaves the public fallback available.
    return undefined;
  }
}

export const bundledDreamkitCatalog = readDreamkitCatalog(
  new URL('./dreamkit-menu/destinations.json', import.meta.url),
);

const campDescription = {
  nl: 'Taken en briefings',
  en: 'Tasks and briefings',
  de: 'Aufgaben und Briefings',
  it: 'Attività e briefing',
};
const currentText = {
  nl: 'Je bent hier',
  en: 'You are here',
  de: 'Du bist hier',
  it: 'Sei qui',
};

export function dreamkitMenu(taal: Taal, destinations?: Catalog) {
  const item = (key: (typeof order)[number]) => {
    const link = destinations?.links[key];
    const local = fallback[key];
    const language = taal === 'nl' || taal === 'en' ? taal : undefined;
    return html`<li>
      <a class="dreamkit-menu__service" href="${link?.href ?? local.href}">
        <span class="dreamkit-menu__service-copy">
          <span>${(language && link?.label?.[language]) || local.label[taal]}</span>
          <span class="dreamkit-menu__description"
            >${(language && link?.description?.[language]) || local.description[taal]}</span
          >
        </span>
      </a>
    </li>`;
  };

  return html`<details class="dreamkit-menu">
    <summary class="dreamkit-menu__trigger">
      <span class="dreamkit-menu__grid" aria-hidden="true"></span>Dreamkit
    </summary>
    <nav class="dreamkit-menu__panel" aria-label="Dreamkit">
      <ul role="list">
        ${order.map(item)}
        <li>
          <a class="dreamkit-menu__service" href="/" aria-current="true">
            <span class="dreamkit-menu__service-copy">
              <span>Camp</span>
              <span class="dreamkit-menu__description">${campDescription[taal]}</span>
              <span class="dreamkit-menu__current">${currentText[taal]}</span>
            </span>
          </a>
        </li>
      </ul>
    </nav>
  </details>`;
}
