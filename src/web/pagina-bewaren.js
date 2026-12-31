// A working copy is saved as one snapshot. One in-flight write at a time; retries
// keep the request ID and snapshot until the server confirms that very write.
(() => {
  const form = document.querySelector('form[data-bewaar]');
  if (!form) return;
  const cfg = JSON.parse(form.dataset.bewaar);
  // Some browsers replay a native POST even after replaceState changed the
  // URL. Once that editor has saved successfully, reopening its history entry
  // should read the confirmed version through the authorized GET route.
  if (cfg.antwoordVerzoek && history.state?.campBewaarVerzoek === cfg.antwoordVerzoek) {
    location.replace(location.href);
    return;
  }
  const status = form.querySelector('[data-bewaarstatus]');
  const retry = form.querySelector('[data-bewaar-opnieuw]');
  const warning = form.querySelector('[data-herstelwaarschuwing]');
  const prefix = 'camp-werk:';
  const documentPad = new URL(form.action).pathname;
  const persoonlijkeRoute =
    !!form.querySelector('button[name=prive][value=bewaren]') || documentPad.startsWith('/c/');
  // An existing source keeps the same tab-local key across work IDs.
  const bronPad = /^\/b\/[^/]+\/bewerken$/.test(documentPad) ? documentPad : undefined;
  const keyFor = (id) =>
    `${prefix}${cfg.persoon}:${cfg.project}:${bronPad ? `bron:${bronPad}` : id}`;
  const initialKey = keyFor(cfg.id);
  let key = initialKey;
  const fields = ['titel', 'tekst', 'soort', 'klaar_als'];
  const field = (name) => form.elements.namedItem(name);
  const snapshot = () =>
    Object.fromEntries(
      fields.filter((name) => field(name)).map((name) => [name, field(name).value]),
    );
  const signature = (data) => JSON.stringify(data);
  let confirmed = cfg.onbevestigd ? undefined : signature(snapshot());
  let confirmedPubliek = cfg.publiek;
  let timer;
  let pending;
  let inFlight;
  let conflict = cfg.conflict;
  let navigating = false;
  let afgemeld = false;
  let outstanding = !!cfg.onbevestigd;
  let antwoordVerzoek = cfg.antwoordVerzoek;
  let herstelKopie;
  let geblokkeerd = false;

  function clear(k = key) {
    try {
      sessionStorage.removeItem(k);
    } catch {
      /* browser storage may be disabled */
    }
  }
  function cache() {
    try {
      if (afgemeld || (!outstanding && !pending && !herstelKopie)) clear();
      else
        sessionStorage.setItem(
          key,
          JSON.stringify({
            data: snapshot(),
            id: field('werk').value,
            pad: new URL(form.action).pathname,
            revisie: Number(field('revisie').value),
            basis: field('gewijzigd')?.value,
            antwoordVerzoek,
            pending,
            herstelKopie,
          }),
        );
    } catch {
      warning.hidden = false;
      return false;
    }
    return true;
  }
  function message(value) {
    if (status.textContent !== value) status.textContent = value;
  }
  function confirmedMessage() {
    return Number(field('revisie').value) === 0
      ? cfg.nogNietBewaard
      : cfg.beheerdersConcept && !confirmedPubliek
        ? cfg.voorlopigPrive
        : cfg.opgeslagen;
  }
  function schedule() {
    if (geblokkeerd || afgemeld) return;
    outstanding = signature(snapshot()) !== confirmed || !!pending;
    cache();
    clearTimeout(timer);
    if (conflict || navigating) return;
    if (!outstanding) {
      message(confirmedMessage());
      retry.hidden = true;
      return;
    }
    message(cfg.wacht);
    timer = setTimeout(save, 1100);
  }
  function updateAudience(bron) {
    if (bronPad && bron?.status) {
      cfg.beheerdersConcept = bron.status === 'concept';
      document.querySelector('[data-bronlezers]').textContent = bron.lezerstekst;
    }
    form.querySelector('.pagina-publiek').textContent = cfg.beheerdersConcept
      ? cfg.beheerders
      : cfg.prive;
    form.querySelector('[data-bewaarpubliek]').hidden = !cfg.beheerdersConcept;
    const saveButton = form.querySelector('button[value=bewaren]');
    if (saveButton)
      saveButton.textContent = cfg.beheerdersConcept ? cfg.beheerdersBewaren : cfg.priveBewaren;
  }
  function updateRevision(res) {
    field('revisie').value = String(res.revisie);
    if (res.prive) {
      if (!field('gewijzigd')) {
        const revision = document.createElement('input');
        revision.type = 'hidden';
        revision.name = 'gewijzigd';
        form.append(revision);
      }
      field('gewijzigd').value = String(res.revisie);
      form.action = res.pad;
      const preview = form.querySelector('button[value=voorbeeld]');
      if (preview) {
        preview.removeAttribute('formaction');
        preview.name = 'prive';
        preview.value = 'voorbeeld';
      }
    } else {
      if (res.basis && field('gewijzigd')) field('gewijzigd').value = res.basis;
      if (res.pad) {
        form.action = res.pad;
        const preview = form.querySelector('button[value=voorbeeld][formaction]');
        if (preview) {
          const target = new URL(preview.formAction);
          target.searchParams.set('werk', res.id);
          const bewijs = new URL(res.pad, location.origin).searchParams.get('werkbewijs');
          if (bewijs) target.searchParams.set('werkbewijs', bewijs);
          else target.searchParams.delete('werkbewijs');
          preview.formAction = target.href;
        }
      }
    }
    if (res.id !== field('werk').value) {
      clear();
      field('werk').value = res.id;
      key = keyFor(res.id);
    }
    if (res.pad && (cfg.antwoordVerzoek || location.pathname + location.search !== res.pad))
      history.replaceState(
        cfg.antwoordVerzoek ? { campBewaarVerzoek: cfg.antwoordVerzoek } : null,
        '',
        res.pad,
      );
    updateAudience(res.huidig);
    const files = form.querySelector('[data-bewaar-bijlagen]');
    if (files && res.pad) {
      const target = new URL(res.pad, location.origin);
      target.searchParams.set('bijlagen', '1');
      target.hash = 'bijlagen';
      files.href = target.href;
      files.hidden = false;
    }
  }
  function showConflict(current, basisConflict) {
    conflict = true;
    message(cfg.conflictTekst);
    retry.hidden = true;
    if (!current) return;
    // A work conflict nests the source. A rebase compares the source itself,
    // including the fresh GET snapshot when recovering a tab-local edit.
    const bron = current.huidig ?? (current.status ? current : cfg.bronInvoer);
    if (bronPad) updateAudience(bron);
    form.querySelector('[data-bewaarconflict]')?.remove();
    form.querySelector('button[name=herstel]')?.remove();
    const box = document.createElement('details');
    box.open = true;
    box.className = 'huidige';
    box.dataset.bewaarconflict = '';
    const title = document.createElement('summary');
    title.textContent = cfg.conflictTekst;
    const comparison = (data) => {
      const pre = document.createElement('pre');
      const soort = data.soort
        ? `${cfg.soortLabel}: ${cfg.soorten[data.soort] || data.soort}\n\n`
        : '';
      const klaar =
        data.klaar_als !== undefined ? `\n\n${cfg.klaarAlsLabel}\n${data.klaar_als ?? ''}` : '';
      pre.textContent = `${data.titel || ''}\n\n${soort}${data.tekst || ''}${klaar}`;
      return pre;
    };
    const pre = comparison(current);
    const button = document.createElement('button');
    button.className = 'knop dreamkit-button';
    button.type = 'submit';
    button.formNoValidate = true;
    button.name = 'herstel';
    button.textContent =
      current.gedeeld_id && !bronPad
        ? cfg.herstelKopie
        : basisConflict
          ? cfg.nieuweBasis
          : cfg.herstel;
    button.value = JSON.stringify({
      id: current.id || field('werk').value,
      revisie: current.revisie ?? Number(field('revisie').value),
      basis: basisConflict ? current.gewijzigd : current.basis,
      ...(current.gedeeld_id && !bronPad && { kopie: crypto.randomUUID() }),
    });
    box.append(title, pre);
    if (current.huidig && !(current.gedeeld_id && !bronPad)) {
      const privateLabel = document.createElement('p');
      privateLabel.textContent = cfg.prive;
      pre.before(privateLabel);
      const sharedLabel = document.createElement('p');
      sharedLabel.textContent = bron.lezerstekst;
      box.append(sharedLabel, comparison(current.huidig));
      button.textContent = cfg.herstel;
      button.value = JSON.stringify({
        id: current.id,
        revisie: current.revisie,
        basis: current.huidig.gewijzigd,
      });
    }
    if (!current.huidig && cfg.bronInvoer && (basisConflict || current.revisie === 0)) {
      const sharedLabel = document.createElement('p');
      sharedLabel.textContent = bron.lezerstekst;
      pre.before(sharedLabel);
    }
    box.append(button);
    form.prepend(box);
  }
  function block(herstelbaar, bestaandeKopie = false) {
    geblokkeerd = true;
    conflict = true;
    clearTimeout(timer);
    form.dataset.bewaarGeblokkeerd = '';
    for (const control of form.querySelectorAll('input:not([type=hidden]), textarea'))
      control.readOnly = true;
    for (const control of form.querySelectorAll('select, [data-pagina-editor]')) {
      control.inert = true;
      control.setAttribute('aria-disabled', 'true');
    }
    const editor = form.querySelector('[data-pagina-editor]');
    if (editor) editor.hidden = true;
    form.querySelector('#pagina-tekst').hidden = false;
    form.querySelector('label[for="pagina-tekst"]').hidden = false;
    for (const control of form.elements) {
      if (control.type === 'submit' || control.type === 'file') control.disabled = true;
      if (control.type === 'file') {
        const details = control.closest('details');
        if (details) {
          details.hidden = true;
          if (details.nextElementSibling?.matches('.afbeelding-sleephint'))
            details.nextElementSibling.hidden = true;
        }
      }
    }
    const attachments = form.querySelector('[data-bewaar-bijlagen]');
    if (attachments) attachments.hidden = true;
    if (cfg.soortGeweigerd) {
      const saveButton = form.querySelector('button[value=bewaren]');
      if (saveButton) saveButton.textContent = cfg.priveBewaren;
    }
    form.prepend(status, warning);
    retry.hidden = !herstelbaar;
    if (herstelbaar) {
      const actions = document.createElement('div');
      actions.className = 'knoppen';
      actions.append(retry);
      warning.after(actions);
    }
    message(herstelbaar ? cfg.herstelNietToegestaan : cfg.fout);
    form.addEventListener('submit', (e) => {
      if (!navigating) e.preventDefault();
    });
    if (herstelbaar)
      retry.addEventListener(
        'click',
        () => {
          // A fresh GET rechecks the route, role and revision before restoring.
          // With disabled storage a native retry carries the read-only form itself.
          navigating = true;
          if (bestaandeKopie || cache()) location.replace(form.action);
          else form.requestSubmit();
        },
        { once: true },
      );
  }
  async function save() {
    clearTimeout(timer);
    if (inFlight) return inFlight;
    if (conflict || navigating || geblokkeerd) return false;
    if (!outstanding) {
      message(confirmedMessage());
      retry.hidden = true;
      return true;
    }
    if (!pending)
      pending = {
        data: snapshot(),
        verzoek: crypto.randomUUID(),
        revisie: field('revisie').value,
        gewijzigd: field('gewijzigd')?.value,
      };
    cache();
    message(cfg.bezig);
    retry.hidden = true;
    const sent = pending;
    inFlight = (async () => {
      let fout = cfg.fout;
      let teGroot = false;
      try {
        const body = new URLSearchParams({
          ...sent.data,
          werk: field('werk').value,
          revisie: sent.revisie,
          verzoek: sent.verzoek,
        });
        if (sent.gewijzigd !== undefined) body.set('gewijzigd', sent.gewijzigd);
        teGroot = body.toString().length > cfg.maxFormBytes;
        const res = await fetch(form.action, {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body,
          redirect: 'error',
        });
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          conflict = true;
          afgemeld = true;
          pending = undefined;
          clear();
          block(false);
          return false;
        }
        // The body-size middleware sends HTML, while field validation sends
        // JSON. Either 422 is definitive; release the rejected request ID.
        if (res.status === 422) {
          pending = undefined;
          if (res.headers.get('Content-Type')?.startsWith('text/html')) fout = cfg.teGroot;
          else if ((await res.json()).soortGeweigerd) {
            if (afgemeld) return false;
            outstanding = true;
            cache();
            block(true);
            return false;
          }
          throw new Error();
        }
        const result = await res.json();
        if (res.status === 409) {
          pending = undefined;
          showConflict(result.huidig, false);
          cache();
          return false;
        }
        if (!res.ok) throw new Error();
        if (afgemeld) {
          clear();
          return false;
        }
        // A successful HTTP status is insufficient if a different storage
        // route or a different snapshot was accepted by the server.
        if (
          !result.data ||
          Object.entries(sent.data).some(([name, value]) => result.data[name] !== value) ||
          !!result.prive !== persoonlijkeRoute ||
          ((!result.prive || new URL(form.action).pathname.startsWith('/c/')) &&
            result.id !== field('werk').value)
        )
          throw new Error();
        updateRevision(result);
        confirmed = signature(sent.data);
        confirmedPubliek = result.publiek;
        pending = undefined;
        outstanding = signature(snapshot()) !== confirmed;
        cache();
        message(outstanding ? cfg.wacht : confirmedMessage());
        if (result.conflict) {
          showConflict(result.huidig, true);
          return false;
        }
        if (outstanding && !navigating) timer = setTimeout(save, 1100);
        return true;
      } catch {
        // This exact encoded request cannot pass the server's published
        // limit, even if the browser reports an interrupted HTTP response.
        if (teGroot) {
          pending = undefined;
          fout = cfg.teGroot;
        }
        message(fout);
        retry.hidden = false;
        cache();
        if (!pending && signature(snapshot()) !== signature(sent.data)) schedule();
        return false;
      } finally {
        inFlight = undefined;
      }
    })();
    return inFlight;
  }
  window.addEventListener('camp-afgemeld', () => {
    afgemeld = true;
    conflict = true;
    pending = undefined;
    clear();
    if (!geblokkeerd) block(false);
    else retry.hidden = true;
  });
  window.addEventListener('beforeunload', (e) => {
    if (outstanding && !navigating && !afgemeld) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  // Before the canvas initializes, restore this tab's unconfirmed values only
  // after a freshly authorized editor page supplies identity and document ID.
  try {
    // The recovery UUID names the newly committed private document. A native
    // redirect can acknowledge that exact choice even if attachment IDs changed.
    if (cfg.revisie > 0 && !cfg.teruggestuurd && !cfg.afgesloten) {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const oldKey = sessionStorage.key(i);
        if (!oldKey?.startsWith(`${prefix}${cfg.persoon}:${cfg.project}:`)) continue;
        const old = JSON.parse(sessionStorage.getItem(oldKey) || 'null');
        if (
          old?.herstelKopie &&
          (old.herstelKopie.bron
            ? old.herstelKopie.id === cfg.id && old.herstelKopie.verzoek === cfg.bevestigdVerzoek
            : [cfg.id, cfg.herstelId].includes(old.herstelKopie.id)) &&
          signature(old.data) === signature(old.herstelKopie.data)
        )
          clear(oldKey);
      }
    }
    // The requested key may already have been replaced by the first save in
    // another tab. The fresh editor still identifies the authorized source.
    const alias = cfg.herstelId && keyFor(cfg.herstelId);
    const cachedKey = sessionStorage.getItem(key) ? key : alias || key;
    let cached = JSON.parse(sessionStorage.getItem(cachedKey) || 'null');
    if (cfg.onbekend && cached?.revisie > 0) {
      clear(cachedKey);
      cached = null;
    }
    // Reloading a POST can replay a rejected publication confirmation as
    // well as a preview or save. Only the same request may restore corrections
    // made since that response; a fresh POST carries the new submitted input.
    const sameResponse = cfg.antwoordVerzoek && cached?.antwoordVerzoek === cfg.antwoordVerzoek;
    const samePath =
      cached?.pad === documentPad || (cachedKey === alias && cached?.pad === cfg.herstelPad);
    const newerThanResponse =
      sameResponse &&
      (cached.pending ||
        cached.id !== cfg.id ||
        cached.revisie !== cfg.revisie ||
        cached.basis !== field('gewijzigd')?.value ||
        signature(cached.data) !== signature(snapshot()));
    if (cached && samePath && (!cfg.teruggestuurd || newerThanResponse)) {
      herstelKopie = cached.herstelKopie;
      // An empty optional field is absent from ordinary submissions. Restore
      // its control before comparing the server snapshot with the tab copy.
      const optional = form.querySelector('[data-klaar-als][hidden] textarea:not([name])');
      if (optional && (cached.data.klaar_als || cached.pending?.data.klaar_als !== undefined)) {
        optional.name = 'klaar_als';
        optional.closest('[data-klaar-als]').hidden = !cached.data.klaar_als;
        if (!cfg.onbevestigd) confirmed = signature(snapshot());
      }
      // Do not turn a cached field into a different kind or silently drop a
      // field when the current authorized editor cannot represent it.
      if (
        Object.entries(cached.data).some(([name, value]) => {
          const control = field(name);
          return (
            (!control && value !== '') ||
            (control instanceof HTMLSelectElement &&
              !Array.from(control.options).some((option) => option.value === value))
          );
        })
      ) {
        // The authorized GET has no option for the old kind. Preserve the
        // current comparison before putting the tab's original fields back.
        if (!cfg.conflict && cfg.id === cached.id && cfg.revisie !== cached.revisie) {
          showConflict({ ...snapshot(), id: cfg.id, revisie: cfg.revisie });
        }
        const kind = field('soort');
        if (
          kind &&
          cached.data.soort &&
          cfg.soorten[cached.data.soort] &&
          !Array.from(kind.options).some((option) => option.value === cached.data.soort)
        )
          kind.add(new Option(cfg.soorten[cached.data.soort], cached.data.soort));
        for (const [name, value] of Object.entries(cached.data))
          if (field(name)) field(name).value = value;
        field('werk').value = cached.id;
        field('revisie').value = String(cached.revisie);
        if (field('gewijzigd')) field('gewijzigd').value = cached.basis ?? '';
        pending = cached.pending;
        antwoordVerzoek = cached.antwoordVerzoek;
        outstanding = true;
        block(true, true);
        return;
      }
      const serverData = snapshot();
      const serverBasis = field('gewijzigd')?.value;
      for (const [name, value] of Object.entries(cached.data))
        if (field(name)) field(name).value = value;
      outstanding = signature(snapshot()) !== confirmed;
      // An unconfirmed revision zero from an older URL can move to the
      // fresh server-issued ID. It has no confirmed revision to overwrite.
      // A newer basis or an already saved work still requires comparison.
      const nieuweIdentiteit = cached.revisie === 0 && cfg.revisie === 0 && cached.id !== cfg.id;
      const sameDocument = cached.id === cfg.id || nieuweIdentiteit;
      const sameVersion =
        sameDocument && cached.revisie === cfg.revisie && cached.basis === serverBasis;
      // Replay the original request to prove a possible lost acknowledgement.
      // Matching text alone cannot distinguish another writer’s save.
      const possibleCommit =
        sameDocument &&
        cached.revisie + 1 === cfg.revisie &&
        signature(cached.pending?.data) === confirmed;
      if ((sameVersion || possibleCommit) && !nieuweIdentiteit) pending = cached.pending;
      else if (sameVersion) pending = undefined;
      else if (outstanding) {
        if (!nieuweIdentiteit) field('werk').value = cached.id;
        field('revisie').value = String(cached.revisie);
        if (field('gewijzigd')) field('gewijzigd').value = cached.basis ?? '';
        if (!cfg.conflict)
          showConflict(
            {
              ...serverData,
              id: cfg.id,
              revisie: cfg.revisie,
              basis: cfg.bronBasis ?? cfg.basis,
              gewijzigd: cfg.bronBasis,
              ...(cfg.bronInvoer &&
                cfg.revisie > 0 && {
                  huidig: { ...cfg.bronInvoer, gewijzigd: cfg.bronBasis },
                }),
            },
            !!cfg.bronBasis &&
              cached.basis !== cfg.bronBasis &&
              !(cfg.revisie === 0 && cached.revisie > 0),
          );
      }
      if ((outstanding || pending) && !conflict) schedule();
      if (cache() && cachedKey !== key) {
        clear(cachedKey);
      }
    } else if (cfg.teruggestuurd) {
      // Preview and error responses carry the submitted form, not a save
      // acknowledgement. Keep that input recoverable and manually savable.
      cache();
    }
  } catch {
    warning.hidden = false;
  }
  if (cfg.soortGeweigerd) {
    outstanding = true;
    const bewaard = cache();
    if (bewaard && cfg.antwoordVerzoek) {
      // A refused native POST is recoverable through the GET. Replacing the
      // entry with an actual GET keeps WebKit from replaying that POST on reload.
      navigating = true;
      location.replace(form.action);
    } else block(true, bewaard);
    return;
  }
  if (!cfg.teruggestuurd && /\/(nieuw|bewerken)$/.test(location.pathname)) {
    const url = new URL(location.href);
    url.searchParams.set('werk', cfg.id);
    if (cfg.werkbewijs) url.searchParams.set('werkbewijs', cfg.werkbewijs);
    else url.searchParams.delete('werkbewijs');
    if (url.href !== location.href) {
      history.replaceState(null, '', url.href);
    }
  }
  form.addEventListener('input', () => queueMicrotask(schedule));
  form.addEventListener('change', () => queueMicrotask(schedule));
  form.addEventListener('pagina-invoer', schedule);
  retry.addEventListener('click', save);
  window.addEventListener('online', () => {
    if (outstanding) save();
  });
  queueMicrotask(() =>
    form.addEventListener('submit', async (e) => {
      if (navigating || e.defaultPrevented) return;
      // Upload or explicit share uses the native form after an in-flight write
      // finishes. The server still checks the exact submitted revision.
      e.preventDefault();
      clearTimeout(timer);
      const button = e.submitter;
      if (button?.value === 'bewaren' && !conflict) {
        outstanding =
          signature(snapshot()) !== confirmed ||
          !!pending ||
          Number(field('revisie').value) === 0 ||
          (cfg.beheerdersConcept && !confirmedPubliek);
        await save();
        return;
      }
      if (inFlight) await inFlight;
      if (conflict && button?.name !== 'herstel' && button?.value !== 'voorbeeld') return;
      if (pending && !conflict) {
        await save();
        if (pending) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      field('verzoek').value = crypto.randomUUID();
      if (button?.name === 'herstel') {
        const keuze = JSON.parse(button.value);
        if (bronPad) {
          herstelKopie = {
            bron: true,
            id: keuze.id,
            data: snapshot(),
            verzoek: field('verzoek').value,
          };
        } else if (keuze.kopie) {
          const data = snapshot();
          if (herstelKopie && signature(herstelKopie.data) === signature(data)) {
            keuze.kopie = herstelKopie.id;
            button.value = JSON.stringify(keuze);
            field('verzoek').value = herstelKopie.verzoek;
          } else herstelKopie = { id: keuze.kopie, data, verzoek: field('verzoek').value };
        }
      }
      outstanding = signature(snapshot()) !== confirmed || !!pending || !!herstelKopie;
      // Native URL-encoded POSTs normalize line breaks to CRLF and include
      // the submitter. Count those bytes before leaving the recoverable editor.
      if (
        (button?.getAttribute('formenctype') ?? form.enctype) ===
        'application/x-www-form-urlencoded'
      ) {
        const normalized = (value) => value.replace(/\r\n|\r|\n/g, '\r\n');
        const body = new URLSearchParams();
        for (const [name, value] of new FormData(form, button))
          body.append(normalized(name), normalized(typeof value === 'string' ? value : value.name));
        if (body.toString().length > cfg.maxFormBytes) {
          cache();
          message(cfg.teGroot);
          retry.hidden = false;
          return;
        }
      }
      antwoordVerzoek = field('verzoek').value;
      cache();
      navigating = true;
      if (button) form.requestSubmit(button);
      else form.requestSubmit();
    }),
  );
})();
