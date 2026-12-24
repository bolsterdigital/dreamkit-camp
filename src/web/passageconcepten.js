// Update just this discussion. A full reload would discard edits in the other
// discussions. Keep private text in the current document, never in web storage.
function enhancePassageDrafts(section) {
  const editors = [...document.querySelectorAll('[data-passage-panel] .concept textarea')];
  const pending = new Set();
  for (const field of editors) {
    const item = field.closest('.concept');
    const panel = item.closest('[data-passage-panel]');
    const form = field.form;
    const preview = section.querySelector(`[data-concept-preview="${item.id.slice(8)}"]`);
    const value = preview.querySelector('[data-preview-text]');
    field.addEventListener('input', () => {
      value.textContent = field.value.length > 120 ? field.value.slice(0, 120) + '…' : field.value;
      preview.classList.toggle('gewijzigd', field.value !== field.defaultValue);
      panel.querySelector('.passage-feedback')?.remove();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (pending.has(panel)) return;
      pending.add(panel);
      const buttons = panel.querySelectorAll('.concept button');
      for (const button of buttons) button.disabled = true;
      field.readOnly = true;
      const feedback = document.createElement('p');
      feedback.className = 'passage-feedback';
      feedback.setAttribute('role', 'status');
      panel.querySelector('.passage-feedback')?.remove();
      form.before(feedback);
      try {
        const response = await fetch(event.submitter?.getAttribute('formaction') || form.action, {
          method: 'POST',
          body: new URLSearchParams(new FormData(form)),
        });
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const updated = doc.getElementById(panel.id);
        const status = updated?.querySelector('.passage-feedback');
        if (!response.ok || !response.redirected || !status) {
          feedback.textContent =
            doc.getElementById(field.id + '-fout')?.textContent || section.dataset.draftError;
        } else {
          feedback.textContent = status.textContent;
          item.querySelector('.fout')?.remove();
          field.removeAttribute('aria-invalid');
          field.removeAttribute('aria-describedby');
          if (doc.getElementById(field.id)) {
            field.defaultValue = field.value = doc.getElementById(field.id).value;
            preview.classList.remove('gewijzigd');
          } else {
            panel
              .querySelector(':scope > .reacties')
              .replaceWith(updated.querySelector(':scope > .reacties'));
            const drafts = item.closest('.concepten');
            drafts.before(feedback);
            item.remove();
            preview.remove();
            if (!drafts.querySelector('.concept')) drafts.remove();
            if (location.hash === '#' + item.id) history.replaceState(null, '', '#' + panel.id);
          }
        }
      } catch {
        feedback.textContent = section.dataset.draftError;
      } finally {
        pending.delete(panel);
        field.readOnly = false;
        for (const button of buttons) button.disabled = false;
        if (!panel.hidden) {
          feedback.tabIndex = -1;
          feedback.focus({ preventScroll: true });
          feedback.scrollIntoView({ block: 'nearest' });
        }
      }
    });
  }

  window.addEventListener('beforeunload', (event) => {
    if (
      pending.size ||
      editors.some((field) => field.isConnected && field.value !== field.defaultValue)
    ) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
}

if (section && document.querySelector('[data-passage-panel] .concept'))
  enhancePassageDrafts(section);
