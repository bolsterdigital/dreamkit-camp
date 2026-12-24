// Use the original multipart inputs for both the picker and a drop.
function enhanceImageUploads(fields) {
  const overlay = document.createElement('div');
  overlay.className = 'afbeelding-drop-overlay';
  overlay.hidden = true;
  overlay.setAttribute('aria-hidden', 'true');
  const title = document.createElement('p');
  title.textContent = fields[0].dataset.dropTitle;
  const targets = document.createElement('div');
  targets.className = 'afbeelding-drop-doelen';
  overlay.append(title, targets);
  document.body.append(overlay);

  const uploads = fields.map((field) => {
    const input = field.querySelector('input[type="file"]');
    const status = field.querySelector('[role="status"]');
    const remove = field.querySelector('.afbeelding-verwijder');
    const target = document.createElement('div');
    target.className = 'afbeelding-drop-doel';
    target.textContent = field.dataset.target;
    targets.append(target);
    const hint = field.querySelector('.afbeelding-sleephint');
    hint.hidden = false;
    const disclosure = field.closest('details');
    if (disclosure) disclosure.after(hint);

    function error(files) {
      if (files.length !== 1) return field.dataset.countError;
      if (!/\.(png|jpe?g|webp)$/i.test(files[0].name)) return field.dataset.typeError;
      if (!files[0].size || files[0].size > Number(field.dataset.maxBytes))
        return field.dataset.sizeError;
      return '';
    }

    function feedback(message = '', invalid = false) {
      status.textContent = message;
      status.classList.toggle('fout', invalid);
      remove.hidden = !input.files.length;
    }

    input.addEventListener('change', () => {
      if (!input.files.length) return feedback();
      const message = error(input.files);
      if (message) {
        input.value = '';
        feedback(message, true);
      } else {
        feedback(`${field.dataset.selected} ${input.files[0].name}`);
      }
    });
    remove.addEventListener('click', () => {
      input.value = '';
      feedback(field.dataset.empty);
      input.focus();
    });

    function select(files) {
      if (disclosure) disclosure.open = true;
      const message = error(files);
      if (message) {
        input.value = '';
        feedback(message, true);
        field.scrollIntoView({ block: 'center' });
        input.focus({ preventScroll: true });
        return;
      }
      const transfer = new DataTransfer();
      transfer.items.add(files[0]);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      field.scrollIntoView({ block: 'center' });
      input.focus({ preventScroll: true });
    }
    return { target, select, input };
  });

  function fileDrag(event) {
    return event.dataTransfer?.types.includes('Files');
  }
  function nativePdfDrag(event) {
    const items = [...event.dataTransfer.items].filter((item) => item.kind === 'file');
    return (
      document.querySelector('#bijlage-pdf') &&
      items.length &&
      items.every((item) => item.type === 'application/pdf')
    );
  }
  function destination(event) {
    const active = uploads.filter(({ input }) => !input.disabled);
    return active.length === 1
      ? active[0]
      : active.find(({ target }) => target.contains(event.target));
  }
  let dragDepth = 0;
  let dragTimeout;
  function hide() {
    clearTimeout(dragTimeout);
    dragDepth = 0;
    overlay.hidden = true;
    for (const { target } of uploads) target.classList.remove('actief');
  }

  function showDestination(event) {
    if (!fileDrag(event)) return;
    if (nativePdfDrag(event)) {
      if (!event.target.matches('#bijlage-pdf')) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
      }
      return;
    }
    if (uploads.every(({ input }) => input.disabled)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
      hide();
      return;
    }
    for (const { target, input } of uploads) target.hidden = input.disabled;
    if (event.type === 'dragenter') dragDepth++;
    // External drags do not always deliver an end event when cancelled.
    clearTimeout(dragTimeout);
    dragTimeout = setTimeout(hide, 1500);
    event.preventDefault();
    overlay.hidden = false;
    const active = destination(event);
    event.dataTransfer.dropEffect = active ? 'copy' : 'none';
    for (const upload of uploads) upload.target.classList.toggle('actief', upload === active);
  }
  window.addEventListener('dragenter', showDestination);
  window.addEventListener('dragover', showDestination);
  window.addEventListener('dragleave', (event) => {
    if (overlay.hidden) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && !event.relatedTarget) hide();
  });
  window.addEventListener('drop', (event) => {
    if (!fileDrag(event)) return;
    if (nativePdfDrag(event)) {
      if (!event.target.matches('#bijlage-pdf')) event.preventDefault();
      hide();
      return;
    }
    event.preventDefault();
    const active = destination(event);
    hide();
    if (active) active.select(event.dataTransfer.files);
  });
  window.addEventListener('dragend', hide);
  window.addEventListener('blur', hide);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });
}

const imageUploads = [...document.querySelectorAll('[data-image-upload]')];
if (imageUploads.length) enhanceImageUploads(imageUploads);
