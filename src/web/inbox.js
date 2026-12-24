// Only unconfirmed editor text lives in tab-scoped storage. A logout signal
// carries no text and clears it in every open Camp tab of this browser.
(() => {
  const prefix = 'camp-werk:';
  const persoon = document.body.dataset.campPersoon;
  function clear(alle = false) {
    const pathname = location.pathname;
    const bron = /^\/b\/([^/]+)(?:\/(?:bewerken|voorbeeld))?$/.exec(pathname)?.[1];
    const id =
      new URL(location.href).searchParams.get('werk') ||
      document.querySelector('[data-camp-werk]')?.dataset.campWerk ||
      /^\/c\/([^/]+)/.exec(pathname)?.[1] ||
      /^\/w\/([^/]+)\/bijlagen(?:\/[^/]+)?$/.exec(pathname)?.[1];
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        if (
          alle ||
          !persoon ||
          !key.startsWith(`${prefix}${persoon}:`) ||
          (['401', '403', '404'].includes(document.body.dataset.campStatus) &&
            ((id &&
              (key.endsWith(':' + id) ||
                JSON.parse(sessionStorage.getItem(key) || 'null')?.id === id)) ||
              (bron && key.endsWith(`:bron:/b/${bron}/bewerken`))))
        )
          sessionStorage.removeItem(key);
      }
    } catch {
      /* storage disabled */
    }
  }
  clear();
  for (const marker of document.querySelectorAll('[data-werk-bevestigd]')) {
    try {
      const { id, project, bron, revisie, data } = JSON.parse(marker.dataset.werkBevestigd);
      const bronPad = bron ? `/b/${bron}/bewerken` : undefined;
      if (bronPad && location.pathname !== bronPad) continue;
      const key = `${prefix}${persoon}:${project}:${bronPad ? `bron:${bronPad}` : id}`;
      const cached = JSON.parse(sessionStorage.getItem(key) || 'null');
      // The kind is fixed in a source editor, so its snapshot has no kind field.
      const fields = bronPad
        ? ['titel', 'tekst', 'klaar_als']
        : ['titel', 'tekst', 'soort', 'klaar_als'];
      if (
        cached?.data &&
        cached.id === id &&
        cached.revisie <= revisie &&
        (!bronPad || cached.pad === bronPad) &&
        fields.every((field) => (cached.data[field] ?? '') === (data[field] ?? ''))
      )
        sessionStorage.removeItem(key);
    } catch {
      /* storage disabled */
    }
  }
  const channel =
    typeof BroadcastChannel === 'function' ? new BroadcastChannel('camp-sessie') : null;
  const logout = () => {
    clear(true);
    window.dispatchEvent(new Event('camp-afgemeld'));
  };
  channel?.addEventListener('message', (e) => {
    if (e.data === 'uitloggen') logout();
  });
  for (const form of document.querySelectorAll('form[action="/auth/uitloggen"]'))
    form.addEventListener('submit', () => {
      logout();
      channel?.postMessage('uitloggen');
    });
})();

const opener = document.querySelector('#meldingen-link');
const panel = document.querySelector('#meldingen-paneel');
if (opener && panel) enhanceInbox(opener, panel);

if (navigator.clipboard?.writeText) {
  for (const link of document.querySelectorAll('a.reactie-link')) {
    let timer;
    link.addEventListener('click', async (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      try {
        await navigator.clipboard.writeText(link.href);
      } catch {
        location.assign(link.href);
        return;
      }
      const tekst = link.firstElementChild;
      tekst.textContent = link.dataset.copiedLabel;
      link.dataset.copied = '';
      clearTimeout(timer);
      timer = setTimeout(() => {
        tekst.textContent = link.getAttribute('aria-label');
        delete link.dataset.copied;
      }, 2000);
    });
  }
}

function enhanceInbox(opener, panel) {
  const content = document.querySelector('#meldingen-inhoud');
  const actions = document.querySelector('#meldingen-acties');
  const wide = matchMedia('(min-width: 52rem)');
  let revision = 0;

  function closePanel(focus) {
    ++revision;
    panel.hidden = true;
    opener.setAttribute('aria-expanded', 'false');
    if (focus) opener.focus();
  }

  async function refresh() {
    const request = ++revision;
    try {
      if (panel.hidden) {
        const response = await fetch('/v1/mijn-meldingen/stand', { redirect: 'error' });
        if (!response.ok) throw new Error();
        const { ongelezen } = await response.json();
        if (request === revision) badge(ongelezen);
        return;
      }
      const response = await fetch('/meldingen/paneel', { redirect: 'error' });
      if (!response.ok) throw new Error();
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const fragment = doc.querySelector('[data-ongelezen]');
      const buttons = doc.querySelector('[data-inbox-acties]');
      if (!fragment || !buttons) throw new Error();
      if (request !== revision) return;
      badge(Number(fragment.dataset.ongelezen));
      if (!panel.hidden) {
        content.replaceChildren(...fragment.childNodes);
        actions.replaceChildren(...buttons.childNodes);
      }
    } catch {
      if (request === revision && !panel.hidden) {
        content.textContent = panel.dataset.fout;
        actions.replaceChildren();
      }
    }
  }
  function badge(count) {
    for (const dot of document.querySelectorAll('.kop .inbox-badge')) {
      dot.hidden = !count;
      dot.querySelector('.sr-inbox').textContent = String(count);
    }
  }
  panel.addEventListener('submit', async (event) => {
    const form = event.target;
    if (form.getAttribute('action') !== '/meldingen/gelezen') return;
    event.preventDefault();
    try {
      const response = await fetch('/v1/mijn-meldingen/gelezen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tot: Number(new FormData(form).get('tot')) }),
      });
      if (!response.ok) throw new Error();
      panel.querySelector('button').focus();
      await refresh();
    } catch {
      content.textContent = panel.dataset.fout;
    }
  });
  function resize() {
    if (wide.matches) opener.setAttribute('aria-expanded', 'false');
    else {
      closePanel(false);
      opener.removeAttribute('aria-expanded');
    }
  }
  resize();
  wide.addEventListener('change', resize);
  opener.addEventListener('click', (event) => {
    if (!wide.matches || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!panel.hidden) return closePanel(true);
    content.replaceChildren();
    actions.replaceChildren();
    panel.hidden = false;
    opener.setAttribute('aria-expanded', 'true');
    panel.querySelector('button').focus();
    refresh();
  });
  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link = event.target.closest('a[data-open-melding]');
    const action = link?.dataset.openMelding;
    if (!action) return;
    event.preventDefault();
    const form = document.createElement('form');
    form.method = 'post';
    form.action = action;
    document.body.append(form);
    form.requestSubmit();
  });
  panel.querySelector('button').addEventListener('click', () => closePanel(true));
  document.addEventListener('keydown', (event) => {
    if (!panel.hidden && event.key === 'Escape') {
      event.preventDefault();
      closePanel(true);
    }
  });
  window.addEventListener('focus', refresh);

  document.addEventListener('click', (event) => {
    if (!panel.hidden && !panel.contains(event.target) && !opener.contains(event.target))
      closePanel(false);
  });
}

const menus = [...document.querySelectorAll('.kop :is(.dreamkit-menu, .camp-menu)')];
document.addEventListener('click', (event) => {
  for (const menu of menus) {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const open = menus.filter((menu) => menu.open && menu.checkVisibility());
  const menu = open.find((menu) => menu.contains(event.target)) ?? open[0];
  if (!menu) return;
  event.preventDefault();
  menu.open = false;
  menu.querySelector('summary').focus();
});

// Keep unsubmitted task replies in the original tab. For same-tab navigation,
// let the browser offer to stay on the task whenever a reply would be lost.
// The answer under the question of the task counts as well as the comments below (SAM-141).
const guarded = [...document.querySelectorAll('[data-leave-warning]')];
if (guarded.length) {
  const replies = guarded.flatMap((el) => [...el.querySelectorAll('textarea:not([readonly])')]);
  function warnBeforeLeaving(event) {
    event.preventDefault();
    event.returnValue = true;
  }
  function hasDraft(submittedForm) {
    return replies.some(
      (reply) =>
        reply.form !== submittedForm &&
        (reply.value !== reply.defaultValue ||
          (reply.value && reply.getAttribute('aria-invalid') === 'true')),
    );
  }
  function updateWarning(submittedForm) {
    if (hasDraft(submittedForm)) window.addEventListener('beforeunload', warnBeforeLeaving);
    else window.removeEventListener('beforeunload', warnBeforeLeaving);
  }

  window.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link = event.target.closest('a[href]');
    if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    const destination = new URL(link.href);
    if (!['http:', 'https:'].includes(destination.protocol)) return;
    if (
      destination.hash &&
      destination.origin === location.origin &&
      destination.pathname === location.pathname &&
      destination.search === location.search
    )
      return;
    if (!hasDraft()) return;
    if (!confirm(guarded[0].dataset.leaveWarning)) event.preventDefault();
    else window.removeEventListener('beforeunload', warnBeforeLeaving);
  });

  for (const reply of replies) {
    reply.addEventListener('input', () => updateWarning());
    reply.form.addEventListener('submit', (event) => {
      if (!event.defaultPrevented) updateWarning(reply.form);
    });
  }
  window.addEventListener('pageshow', () => updateWarning());
  updateWarning();
}
