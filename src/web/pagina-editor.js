// Progressive enhancement of the page's existing Markdown textarea. The browser
// uses the same Markdown-it parser as the server to find top-level headings,
// lists, quotes and closed fences. Unrepresented syntax remains source.
(() => {
  const source = document.querySelector('#pagina-tekst');
  const editor = document.querySelector('[data-pagina-editor]');
  if (!source || !editor || typeof window.markdownit !== 'function') return;
  const md = window.markdownit({ html: false, linkify: true, breaks: true });
  const words = JSON.parse(editor.dataset.paginaEditor);
  const form = source.form;
  const originalTitle = form.querySelector('#pagina-titel');
  const title = document.createElement('textarea');
  for (const attr of originalTitle.attributes)
    if (!['type', 'value'].includes(attr.name)) title.setAttribute(attr.name, attr.value);
  title.rows = 1;
  title.value = originalTitle.value;
  originalTitle.replaceWith(title);
  function fitTitle() {
    title.style.height = 'auto';
    title.style.height = `${title.scrollHeight + title.offsetHeight - title.clientHeight}px`;
    title.closest('h1').setAttribute('aria-label', title.value || title.placeholder);
  }
  fitTitle();
  window.addEventListener('resize', fitTitle);
  document.fonts.ready.then(fitTitle);
  if (form.hasAttribute('data-bewaar-geblokkeerd')) return;
  const label = form.querySelector('label[for="pagina-tekst"]');
  const fields = editor.querySelector('[data-editor-fields]');
  const insert = editor.querySelector('[data-editor-insert]');
  const undo = editor.querySelector('[data-editor-undo]');
  const redo = editor.querySelector('[data-editor-redo]');
  const mode = editor.querySelector('[data-editor-mode]');
  const more = editor.querySelector('[data-editor-more]');
  const rawHint = form.querySelector('#pagina-tekst-hint');
  const visualHint = editor.querySelector('#pagina-editor-hint');
  const examples = form.querySelector('.markdown-voorbeelden');
  const menu = editor.querySelector('[data-editor-menu]');
  const choices = [...menu.querySelectorAll('button[data-kind]')];
  const noMatch = menu.querySelector('p');
  const history = [];
  const future = [];
  const { parse, markdown, emptyCard, isHeading } = pageEditorSource(md);
  let parts = parse(source.value);
  let active;
  let target;
  let rawMode = false;
  const images = new Map(words.images.map(({ id, naam }) => [String(id), naam]));
  const references = pageReferencePicker(editor, words, insertReference, (field, offset) =>
    inCode(field, offset, offset, true),
  );

  const formatting = pageTextFormatting(
    editor,
    words,
    md,
    (field, value, start, end) => {
      updateActive(field);
      remember();
      field.value = value;
      setFieldValue(parts[Number(field.dataset.part)], field.dataset.field, value);
      field.focus({ preventScroll: true });
      field.setSelectionRange(start, end);
      updateActive(field);
      sync();
    },
    (field) =>
      !rawMode &&
      !target &&
      field.canFormat(field.selectionStart, field.selectionEnd) &&
      !inCode(field, field.selectionStart, field.selectionEnd, true),
  );
  const closeFormatting = formatting.close;
  const formatKeys = formatting.keys;

  function isItem(key) {
    return key.startsWith('item-');
  }

  function itemIndex(key) {
    return Number(key.slice('item-'.length));
  }

  function fieldValue(part, key) {
    return isItem(key) ? part.items[itemIndex(key)] : part[key];
  }

  function setFieldValue(part, key, value) {
    // History snapshots share the unchanged item array.
    if (isItem(key))
      part.items = part.items.map((item, i) => (i === itemIndex(key) ? value : item));
    else part[key] = value;
  }

  function snapshot() {
    return { parts: parts.map((part) => ({ ...part })), active: active && { ...active } };
  }

  function remember() {
    history.push(snapshot());
    if (history.length > 60) history.shift();
    future.length = 0;
  }

  function sync() {
    const value = markdown(parts);
    if (source.value !== value) {
      source.value = value;
      form.dispatchEvent(new Event('pagina-invoer'));
    }
    undo.disabled = !history.length;
    redo.disabled = !future.length;
  }

  function restore(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    const previous = from.pop();
    parts = previous.parts;
    active = previous.active;
    render();
    focusActive();
  }

  function button(text, action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'knop dreamkit-button';
    el.textContent = text;
    el.addEventListener('click', action);
    return el;
  }

  function focusActive(preferredTop) {
    const field = fields.querySelector(
      `[data-part="${active?.index ?? 0}"][data-field="${active?.key ?? 'text'}"]`,
    );
    if (!field) return;
    const { start = 0, end = 0 } = active ?? {};
    field.focus({ preventScroll: true });
    field.setSelectionRange(start, end);
    updateActive(field);
    if (field.tagName === 'TEXTAREA' || field.sourceRange)
      revealEditorCaret(field, field.selectionEnd, preferredTop);
    else field.scrollIntoView({ block: 'nearest' });
  }

  function placeInsert() {
    const index = active?.key === 'text' ? active.index : (active?.index ?? -1) + 1;
    const row = fields.querySelector(`[data-part="${index}"][data-field="text"]`)?.parentElement;
    if (row && insert.parentElement !== row) {
      closeMenu();
      row.append(insert);
    }
  }

  function updateActive(field) {
    // Select and keyup may be delivered after focus has moved or a render has
    // replaced the field. Only the focused field can establish a writing position.
    if (field !== document.activeElement) return;
    active = {
      index: Number(field.dataset.part),
      key: field.dataset.field,
      start: field.selectionStart,
      end: field.selectionEnd,
    };
    placeInsert();
  }

  function fit(field) {
    if (field.tagName !== 'TEXTAREA') return;
    const empty = field.dataset.field === 'text' && !field.value.trim();
    field.classList.toggle('lege-regel', empty);
    field.rows = empty ? 1 : 2;
    if (!field.clientWidth) return;
    const { height } = measureEditorField(field, field.selectionEnd);
    const border = field.offsetHeight - field.clientHeight;
    field.style.height = `${height + border}px`;
    // Native line metrics can round differently from the mirror.
    if (field.scrollHeight > field.clientHeight)
      field.style.height = `${field.scrollHeight + border}px`;
  }

  function input(part, index, key, title) {
    const singleLine = key === 'title';
    const visual =
      key === 'text' ||
      isItem(key) ||
      (key === 'body' && (isHeading(part) || part.kind === 'quote'));
    const field = visual
      ? pageWritingSurface(md, fieldValue(part, key), {
          multiline: !isHeading(part),
          afterBlock: key === 'text' && index > 0,
          beforeBlock: key === 'text' && index < parts.length - 1,
        })
      : document.createElement(singleLine ? 'input' : 'textarea');
    if (singleLine) field.type = 'text';
    if (!visual) field.value = fieldValue(part, key);
    field.dataset.part = index;
    field.dataset.field = key;
    field.setAttribute('aria-label', title);
    if (key === 'title' || key === 'body') {
      if (visual) field.setAttribute('aria-placeholder', title);
      else field.placeholder = title;
    }
    if (key === 'text') {
      field.setAttribute('aria-placeholder', words.slashHint);
      field.setAttribute(
        'aria-describedby',
        source.getAttribute('aria-describedby').replace('pagina-tekst-hint', 'pagina-editor-hint'),
      );
      if (source.getAttribute('aria-invalid') === 'true')
        field.setAttribute('aria-invalid', 'true');
    }
    fit(field);
    for (const event of ['focus', 'select', 'compositionstart']) {
      field.addEventListener(event, () => updateActive(field));
    }
    field.addEventListener('click', () => {
      updateActive(field);
      if (target?.field === field) closeMenu();
    });
    field.addEventListener('keyup', (event) => {
      updateActive(field);
      if (
        target?.field === field &&
        document.activeElement === field &&
        field.selectionStart !== target.end
      )
        closeMenu();
      if (
        !target &&
        (field.tagName === 'TEXTAREA' || field.sourceRange) &&
        document.activeElement === field &&
        [
          'ArrowDown',
          'ArrowUp',
          'ArrowLeft',
          'ArrowRight',
          'Home',
          'End',
          'PageUp',
          'PageDown',
        ].includes(event.key)
      )
        revealEditorCaret(field, field.selectionEnd);
    });
    let softBreak = false;
    field.addEventListener('keydown', (event) => {
      softBreak = event.key === 'Enter' && event.shiftKey;
    });
    field.addEventListener('keyup', () => {
      softBreak = false;
    });
    field.addEventListener('beforeinput', (event) => {
      updateActive(field);
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault();
        if (event.inputType === 'historyUndo') restore(history, future);
        else restore(future, history);
      }
      if (
        ['insertParagraph', 'insertLineBreak'].includes(event.inputType) &&
        event.cancelable &&
        !event.isComposing &&
        !softBreak &&
        enterStructure(field)
      )
        event.preventDefault();
    });
    field.addEventListener('input', (event) => {
      closeFormatting();
      if (event.isComposing && visual) return;
      // Headings and image properties occupy one source line. Keep wrapped text
      // readable in the field and turn pasted or typed line breaks into spaces.
      if ((part.kind === 'afbeelding' || isHeading(part)) && /\n/.test(field.value)) {
        const { selectionStart, selectionEnd } = field;
        field.value = field.value.replace(/\n/g, ' ');
        field.setSelectionRange(selectionStart, selectionEnd);
      }
      if (fieldValue(part, key) === field.value) return;
      remember();
      setFieldValue(part, key, field.value);
      for (const control of field.closest('fieldset')?.querySelectorAll('[data-field]') ?? [field])
        control.setCustomValidity('');
      fit(field);
      updateActive(field);
      sync();
      if (field.tagName === 'TEXTAREA' || field.sourceRange)
        revealEditorCaret(field, field.selectionEnd);
      if (key === 'text' && (event.inputType === 'insertText' || target?.field === field))
        slashMenu(field);
      else closeMenu();
    });
    field.activateWriting?.();
    if (key === 'text' || key === 'body' || isItem(key)) references.watch(field);
    return field;
  }

  function insertReference({ field, start, end, task, image, replace }, candidate) {
    const index = Number(field.dataset.part);
    const key = field.dataset.field;
    remember();
    if (image) {
      const bijlage = String(candidate.id);
      images.set(bijlage, candidate.titel);
      const { caret } = measureEditorField(field, end);
      if (replace) {
        parts[index].bijlage = bijlage;
      } else {
        const part = { kind: 'afbeelding', bijlage, beschrijving: '', bijschrift: '' };
        parts.splice(index, 1, { text: field.value.slice(0, start) }, part, {
          text: field.value.slice(end),
        });
      }
      active = { index: replace ? index : index + 1, key: 'beschrijving', start: 0, end: 0 };
      render();
      focusActive(caret.top);
      return;
    }
    const title = candidate.titel.replace(/[\r\n]+/g, ' ').replace(/[!-/:-@\[-`{-~]/g, '\\$&');
    let value =
      candidate.type === 'persoon'
        ? `[@${title}](#persoon-${candidate.id})`
        : `[@${title}](/${candidate.type}/${candidate.id})`;
    if (task) {
      const left = field.value.slice(0, start);
      const right = field.value.slice(end);
      const before = left && !left.endsWith('\n') ? '\n\n' : '';
      const after = right && !right.startsWith('\n') ? '\n\n' : '';
      value = `${before}\`\`\`samen:taak\n${candidate.id}\n\`\`\`${after}`;
    }
    field.setRangeText(value, start, end, 'end');
    setFieldValue(parts[index], key, field.value);
    fit(field);
    field.focus({ preventScroll: true });
    field.setSelectionRange(start + value.length, start + value.length);
    revealEditorCaret(field, field.selectionEnd);
    updateActive(field);
    sync();
  }

  function removeCard(index, convert) {
    remember();
    const { title, body } = parts[index];
    const left = parts[index - 1].text;
    const right = parts[index + 1].text;
    const text = convert ? [title, body].filter(Boolean).join('\n\n') : '';
    const before = text && left && !left.endsWith('\n') ? '\n\n' : '';
    const after = text && right && !right.startsWith('\n') ? '\n\n' : '';
    parts.splice(index - 1, 3, { text: left + before + text + after + right });
    active = { index: index - 1, key: 'text', start: left.length, end: left.length };
    render();
    focusActive();
  }

  function keepCard(index) {
    if (!validateCard(parts[index], index)) return;
    active = { index: index + 1, key: 'text', start: 0, end: 0 };
    focusActive();
  }

  function enterStructure(field) {
    const key = field.dataset.field;
    const index = Number(field.dataset.part);
    const part = parts[index];
    if (!part || !key || (!isItem(key) && key !== 'body')) return false;
    const { selectionStart: start, selectionEnd: end, value } = field;
    const atEnd = start === end && end === value.length;
    let remainingItems;
    if (isItem(key)) {
      const i = itemIndex(key);
      remainingItems = part.items.slice();
      if (!value.trim() && i === remainingItems.length - 1) {
        remainingItems.pop();
      } else {
        updateActive(field);
        remember();
        remainingItems.splice(i, 1, value.slice(0, start), value.slice(end));
        part.items = remainingItems;
        active = { index, key: `item-${i + 1}`, start: 0, end: 0 };
        render();
        focusActive();
        return true;
      }
    } else if (
      !isHeading(part) &&
      !(part.kind === 'quote' && atEnd && (!value.trim() || /\n[^\S\n]*$/.test(value)))
    )
      return false;

    updateActive(field);
    if (remainingItems?.length === 0 || (!part.items && !value.trim())) {
      removeCard(index, false);
      return true;
    }
    remember();
    if (remainingItems) part.items = remainingItems;
    else if (part.kind === 'quote') part.body = value.replace(/\n[^\S\n]*$/, '');
    active = { index: index + 1, key: 'text', start: 0, end: 0 };
    render();
    focusActive();
    return true;
  }

  function documentBoundary(event) {
    if (!event.target.sourceRange || event.shiftKey) return false;
    const start =
      (event.ctrlKey && event.key === 'Home') || (event.metaKey && event.key === 'ArrowUp');
    const end =
      (event.ctrlKey && event.key === 'End') || (event.metaKey && event.key === 'ArrowDown');
    if (!start && !end) return false;
    const regions = fields.querySelectorAll('[data-field="text"]');
    const field = start ? regions[0] : regions[regions.length - 1];
    field.focus({ preventScroll: true });
    const position = start ? 0 : field.value.length;
    field.setSelectionRange(position, position);
    updateActive(field);
    revealEditorCaret(field, position);
    return true;
  }

  function moveBetweenBlocks(event) {
    const field = event.target;
    if (
      !field.sourceRange ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      field.selectionStart !== field.selectionEnd
    )
      return false;
    const offset = field.selectionStart;
    const { start, end } = field.sourceBounds();
    const backwards = ['ArrowLeft', 'ArrowUp', 'Backspace'].includes(event.key);
    const forwards = ['ArrowRight', 'ArrowDown'].includes(event.key);
    if (!backwards && !forwards) return false;
    const caret = field.sourceRange(offset).getBoundingClientRect();
    const boundary = field.sourceRange(backwards ? start : end).getBoundingClientRect();
    const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    const atBoundary = backwards ? offset <= start : offset >= end;
    if (!atBoundary && !(vertical && Math.abs(caret.top - boundary.top) < 2)) return false;
    const writing = [...fields.querySelectorAll('[data-field]')];
    const next = writing[writing.indexOf(field) + (backwards ? -1 : 1)];
    if (!next) return false;
    next.focus({ preventScroll: true });
    const bounds = next.sourceBounds?.() ?? { start: 0, end: next.value.length };
    let position = backwards ? bounds.end : bounds.start;
    next.setSelectionRange(position, position);
    revealEditorCaret(next, position);
    if (vertical && next.sourceRange) {
      const target = next.sourceRange(position).getBoundingClientRect();
      const y = target.top + target.height / 2;
      const box = next.getBoundingClientRect();
      const x = Math.max(box.left, Math.min(box.right - 1, caret.left));
      const point = document.caretPositionFromPoint?.(x, y);
      const range = point ? document.createRange() : document.caretRangeFromPoint?.(x, y);
      if (point) range.setStart(point.offsetNode, point.offset);
      if (range && next.contains(range.startContainer)) {
        range.collapse(true);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        position = next.selectionStart;
      }
    }
    updateActive(next);
    return true;
  }

  function joinListItems(field) {
    const key = field.dataset.field;
    if (!key || !isItem(key) || field.selectionStart || field.selectionEnd) return false;
    const i = itemIndex(key);
    if (i === 0) return false;
    const index = Number(field.dataset.part);
    const part = parts[index];
    updateActive(field);
    remember();
    const items = part.items.slice();
    const offset = items[i - 1].length;
    items.splice(i - 1, 2, items[i - 1] + items[i]);
    part.items = items;
    active = { index, key: `item-${i - 1}`, start: offset, end: offset };
    render();
    focusActive();
    return true;
  }

  function renderImage(card, part, index) {
    const preview = document.createElement('div');
    preview.className = 'pagina-beeldvoorbeeld';
    const name = images.get(part.bijlage);
    const missing = () => {
      preview.replaceChildren();
      preview.textContent = words.missingImage;
    };
    if (name && words.pageId) {
      const image = pageImagePreview(
        words.pageId,
        part.bijlage,
        words.privateDraft,
        words.workDraft,
      );
      image.addEventListener('error', missing, { once: true });
      const file = document.createElement('span');
      file.textContent = name;
      preview.append(image, file);
    } else missing();
    card.append(preview);
    for (const [key, title] of [
      ['beschrijving', words.description],
      ['bijschrift', words.caption],
    ]) {
      const label = document.createElement('label');
      label.textContent = title;
      label.append(input(part, index, key, title));
      card.append(label);
    }
    const description = card.querySelector('[data-field="beschrijving"]');
    const actions = document.createElement('div');
    actions.className = 'knoppen';
    actions.append(
      button(words.keep, () => keepCard(index)),
      button(words.changeImage, () =>
        references.image(
          description,
          description.selectionStart,
          description.selectionStart,
          description.selectionEnd,
          true,
        ),
      ),
      button(words.remove, () => removeCard(index, false)),
    );
    card.append(actions);
  }

  function render() {
    references.close();
    closeMenu();
    closeFormatting();
    fields.replaceChildren();
    for (const [index, part] of parts.entries()) {
      if ('text' in part) {
        const row = document.createElement('div');
        row.className = 'pagina-editor-regel';
        row.append(input(part, index, 'text', words.text));
        fields.append(row);
        continue;
      }
      if (isHeading(part) || part.items) {
        const block = document.createElement(part.kind);
        block.className = 'pagina-editor-structuur';
        block.dataset.kind = part.kind;
        const name = words.kinds[part.kind] ?? `${words.heading} ${part.kind[1]}`;
        if (part.items) {
          if (part.kind === 'ol') block.start = part.start;
          for (const [i] of part.items.entries()) {
            const row = document.createElement('li');
            row.append(input(part, index, `item-${i}`, `${name} ${part.start + i}`));
            block.append(row);
          }
        } else block.append(input(part, index, 'body', name));
        fields.append(block);
        continue;
      }
      const card = document.createElement('fieldset');
      card.className = 'pagina-editor-kaart';
      card.dataset.kind = part.kind;
      if (part.kind === 'kanttekening') card.classList.add('document-kanttekening');
      const legend = document.createElement('legend');
      legend.textContent = words.kinds[part.kind];
      if (part.kind === 'quote') legend.className = 'sr-only';
      card.append(legend);
      if (part.kind === 'afbeelding') {
        renderImage(card, part, index);
        fields.append(card);
        continue;
      }
      if (part.kind !== 'quote') {
        const titleLabel = document.createElement('label');
        titleLabel.append(input(part, index, 'title', words.title));
        card.append(titleLabel);
      }
      const bodyLabel = document.createElement('label');
      bodyLabel.append(input(part, index, 'body', words.text));
      const actions = document.createElement('div');
      actions.className = 'knoppen';
      actions.append(
        button(words.keep, () => keepCard(index)),
        button(words.convert, () => removeCard(index, true)),
        button(words.remove, () => removeCard(index, false)),
      );
      if (part.kind === 'quote') {
        const quote = document.createElement('blockquote');
        quote.append(bodyLabel);
        card.append(quote, actions);
      } else card.append(bodyLabel, actions);
      fields.append(card);
    }
    placeInsert();
    fitFields();
    sync();
  }

  function fitFields() {
    for (const field of fields.querySelectorAll('textarea')) fit(field);
  }

  function positionMenu() {
    if (!target) return;
    positionEditorMenu(menu, target.field, target.end);
    if (choices.includes(document.activeElement)) showEditorChoice(menu, document.activeElement);
  }

  function focusChoice(choice) {
    if (!choice) return;
    choice.focus({ preventScroll: true });
    showEditorChoice(menu, choice);
  }

  function closeMenu() {
    menu.hidden = true;
    if (menu.parentElement !== editor) editor.append(menu);
    insert.setAttribute('aria-expanded', 'false');
    target = undefined;
  }

  function visibleChoices() {
    return choices.filter((choice) => !choice.hidden);
  }

  function showMenu(
    field,
    start,
    end,
    { query = '', allowed = true, selectionEnd = end, slash = false } = {},
  ) {
    references.close();
    closeFormatting();
    target = { field, start, end, selectionEnd };
    for (const choice of choices) {
      const kind = choice.dataset.kind;
      choice.hidden =
        !allowed ||
        (!words.kinds[kind].toLocaleLowerCase().startsWith(query.toLocaleLowerCase()) &&
          !(['taak', 'afbeelding'].includes(kind) && kind.startsWith(query.toLocaleLowerCase()))) ||
        (['quote', 'h1', 'h2', 'h3', 'ol', 'ul'].includes(kind) &&
          !slash &&
          inCode(field, start, selectionEnd));
    }
    noMatch.textContent = allowed ? words.noMatch : words.outsideCode;
    noMatch.hidden = visibleChoices().length > 0;
    field.parentElement.append(menu);
    menu.hidden = false;
    menu.scrollTop = 0;
    revealEditorCaret(field, end);
    positionMenu();
    insert.setAttribute('aria-expanded', 'true');
  }

  function inCode(field, offset, end = offset, allowNested = false) {
    const line = field.value.slice(0, offset).split('\n').length - 1;
    const lastLine = field.value.slice(0, Math.max(offset, end - 1)).split('\n').length - 1;
    return md
      .parse(field.value, {})
      .some(
        (token) =>
          token.map &&
          token.map[0] <= lastLine &&
          line < token.map[1] &&
          (token.type === 'fence' ||
            token.type === 'code_block' ||
            (!allowNested && token.level > 0 && token.type !== 'inline')),
      );
  }

  function slashMenu(field) {
    const end = field.selectionStart;
    const lineStart = field.value.lastIndexOf('\n', end - 1) + 1;
    const nextBreak = field.value.indexOf('\n', end);
    const lineEnd = nextBreak === -1 ? field.value.length : nextBreak;
    const match = /^\/([\p{L}\d ]*)$/u.exec(field.value.slice(lineStart, lineEnd));
    if (
      field.selectionStart !== field.selectionEnd ||
      end !== lineEnd ||
      !match ||
      inCode(field, lineStart)
    ) {
      closeMenu();
      return;
    }
    showMenu(field, lineStart, lineEnd, { query: match[1], slash: true });
  }

  function pick(choice) {
    if (!target || choice.hidden) return;
    const { field, start, end, selectionEnd } = target;
    const kind = choice.dataset.kind;
    if (kind === 'taak') {
      closeMenu();
      references.task(field, start, end, selectionEnd);
      return;
    }
    if (kind === 'afbeelding') {
      closeMenu();
      references.image(field, start, end, selectionEnd);
      return;
    }
    const index = Number(field.dataset.part);
    const { caret } = measureEditorField(field, end);
    remember();
    let left = field.value.slice(0, start);
    let right = field.value.slice(end);
    let part = { kind, title: '', body: '' };
    if (kind === 'quote' || isHeading(part) || ['ol', 'ul'].includes(kind)) {
      const selected = field.value.slice(end, selectionEnd);
      const body = selected.replace(/^\n+|\n+$/g, '');
      if (body.trim()) {
        left += selected.match(/^\n*/)[0];
        right = selected.match(/\n*$/)[0] + field.value.slice(selectionEnd);
      }
      part = { kind, body: body.trim() ? body : '' };
      if (isHeading(part)) part.body = part.body.replace(/\n/g, ' ');
      if (['ol', 'ul'].includes(kind)) {
        const beforeMarker = left.trim() ? undefined : parts[index - 1]?.marker;
        const afterMarker = right.trim() ? undefined : parts[index + 1]?.marker;
        // Adjacent lists with the same Markdown marker form one list.
        const markers = kind === 'ol' ? ['.', ')'] : ['-', '*', '+'];
        const marker = markers.find((m) => m !== beforeMarker && m !== afterMarker) ?? markers[0];
        part = { kind, items: part.body.split('\n'), start: 1, marker };
      }
    }
    parts.splice(index, 1, { text: left }, part, { text: right });
    const key = part.items ? 'item-0' : part.title === undefined ? 'body' : 'title';
    active = { index: index + 1, key, start: 0, end: 0 };
    render();
    focusActive(caret.top);
  }

  function cancelMenu() {
    const place = target;
    closeMenu();
    if (place) {
      place.field.focus({ preventScroll: true });
      place.field.setSelectionRange(place.end, place.selectionEnd);
      updateActive(place.field);
      revealEditorCaret(place.field, place.end);
    }
  }

  insert.addEventListener('click', () => {
    if (target) return cancelMenu();
    const index = active?.key === 'text' ? active.index : (active?.index ?? -1) + 1;
    const field = fields.querySelector(`[data-part="${index}"][data-field="text"]`);
    if (!field) return;
    // Read the current native range: the select event may still be queued
    // when the writer activates Insert, even after the button receives focus.
    const offset = active?.key === 'text' ? field.selectionStart : 0;
    const selectionEnd = active?.key === 'text' ? field.selectionEnd : offset;
    if (active?.key === 'text') active = { ...active, start: offset, end: selectionEnd };
    // Do not split fenced code or nested Markdown into a top-level card.
    const allowed = !inCode(field, offset);
    showMenu(field, offset, offset, { allowed, selectionEnd });
    if (allowed) focusChoice(visibleChoices()[0]);
    else field.focus({ preventScroll: true });
  });
  // Keep the insertion point across pointer interactions (including WebKit).
  for (const choice of choices) {
    choice.addEventListener('mousedown', (event) => event.preventDefault());
    choice.addEventListener('click', () => pick(choice));
  }
  editor.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && more.open && more.contains(event.target) && !target) {
      event.preventDefault();
      more.open = false;
      more.querySelector('summary').focus();
      return;
    }
    if (rawMode) return;
    if (formatKeys(event)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) restore(future, history);
      else restore(history, future);
    } else if (target && event.key === 'Tab') {
      if (choices.includes(event.target)) {
        const visible = visibleChoices();
        const index = visible.indexOf(event.target) + (event.shiftKey ? -1 : 1);
        event.preventDefault();
        if (visible[index]) focusChoice(visible[index]);
        else cancelMenu();
      } else closeMenu();
    } else if (target && event.key === 'Escape') {
      event.preventDefault();
      cancelMenu();
    } else if (
      target &&
      visibleChoices().length &&
      event.key === 'Enter' &&
      event.target === target.field
    ) {
      event.preventDefault();
      pick(visibleChoices()[0]);
    } else if (
      target &&
      visibleChoices().length &&
      ['ArrowDown', 'ArrowUp'].includes(event.key) &&
      (event.target === target.field || choices.includes(event.target))
    ) {
      event.preventDefault();
      const visible = visibleChoices();
      const index = visible.indexOf(event.target);
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const next =
        index === -1
          ? direction === 1
            ? 0
            : visible.length - 1
          : (index + direction + visible.length) % visible.length;
      focusChoice(visible[next]);
    } else if (event.key === 'Enter' && !event.shiftKey && enterStructure(event.target)) {
      event.preventDefault();
    } else if (event.key === 'Backspace' && joinListItems(event.target)) {
      event.preventDefault();
    } else if (documentBoundary(event) || moveBetweenBlocks(event)) {
      event.preventDefault();
    } else if (event.key === 'Escape' && event.target.dataset.part !== undefined) {
      const index = Number(event.target.dataset.part);
      if (!('text' in parts[index]) && emptyCard(parts[index])) {
        event.preventDefault();
        removeCard(index, false);
      }
    }
  });
  function closeOutside(event) {
    if (
      target &&
      !menu.contains(event.target) &&
      !insert.contains(event.target) &&
      event.target !== target.field
    )
      closeMenu();
  }
  document.addEventListener('pointerdown', closeOutside);
  document.addEventListener('selectionchange', () => {
    const field = document.activeElement;
    if (field?.sourceRange && fields.contains(field)) updateActive(field);
  });
  undo.addEventListener('click', () => restore(history, future));
  redo.addEventListener('click', () => restore(future, history));
  mode.addEventListener('click', () => {
    references.close();
    closeMenu();
    closeFormatting();
    for (const field of fields.querySelectorAll('[data-field]')) field.setCustomValidity('');
    rawMode = !rawMode;
    if (!rawMode && source.value !== markdown(parts)) {
      parts = parse(source.value);
      active = undefined;
      history.length = 0;
      future.length = 0;
      render();
    }
    source.hidden = !rawMode;
    label.hidden = !rawMode;
    fields.hidden = rawMode;
    if (!rawMode) fitFields();
    insert.hidden = rawMode;
    undo.hidden = rawMode;
    redo.hidden = rawMode;
    mode.textContent = rawMode ? words.visual : words.source;
    rawHint.hidden = !rawMode;
    visualHint.hidden = rawMode;
    more.open = rawMode;
    if (rawMode) source.focus();
    else if (active) focusActive();
    else firstWritingField().focus();
  });
  function validateCard(part, index) {
    if (isHeading(part) || part.items) return true;
    let invalid;
    let message;
    if (part.kind === 'afbeelding') {
      const length = part.beschrijving.trim().length;
      if (!length || length > 1000) {
        invalid = 'beschrijving';
        message = words.invalidDescription;
      } else if (part.bijschrift.trim().length > 500) {
        invalid = 'bijschrift';
        message = words.invalidCaption;
      }
    } else if (part.kind !== 'quote' && (!part.title.trim() || part.title.trim().length > 160)) {
      invalid = 'title';
      message = words.invalidTitle;
    } else if (!part.body.trim()) {
      invalid = 'body';
      message = words.invalidBody;
    }
    if (!invalid) return true;
    const field = fields.querySelector(`[data-part="${index}"][data-field="${invalid}"]`);
    field.setCustomValidity(message);
    field.reportValidity();
    return false;
  }

  form.addEventListener('submit', (event) => {
    if (
      (form.dataset.bewaar &&
        !['delen', 'publiceren', 'concept'].includes(event.submitter?.value)) ||
      rawMode ||
      event.submitter?.formNoValidate ||
      event.submitter?.value === 'bewaren'
    )
      return;
    for (const [index, part] of parts.entries()) {
      if ('text' in part || emptyCard(part)) continue;
      if (!validateCard(part, index)) {
        event.preventDefault();
        return;
      }
    }
    sync();
  });

  function firstWritingField() {
    if (rawMode) return source;
    // The first row is also the writing position before a leading block.
    return fields.querySelector('[data-field="text"]');
  }

  title.addEventListener('input', () => {
    if (title.value.includes('\n')) {
      const { selectionStart, selectionEnd } = title;
      title.value = title.value.replace(/\n/g, ' ');
      title.setSelectionRange(selectionStart, selectionEnd);
    }
    fitTitle();
  });
  title.addEventListener('keydown', (event) => {
    if (title.readOnly || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault();
      firstWritingField().focus();
    }
  });
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && event.shiftKey && event.target === firstWritingField()) {
      event.preventDefault();
      title.focus();
    }
  });

  const kind = form.querySelector('#pagina-soort');
  const doneWhen = form.querySelector('[data-klaar-als]');
  if (kind && doneWhen) {
    const updateDoneWhen = () => {
      doneWhen.hidden =
        !doneWhen.hasAttribute('data-fout') &&
        !doneWhen.querySelector('textarea').value &&
        !['briefing', 'plan'].includes(kind.value);
    };
    kind.addEventListener('change', updateDoneWhen);
    updateDoneWhen();
  }
  more.append(examples);
  rawHint.hidden = true;

  // Keep the normal form available if scripts are disabled or initialization fails.
  render();
  source.hidden = true;
  label.hidden = true;
  editor.hidden = false;
  fitFields();

  function resizeEditor() {
    fitFields();
    const field = document.activeElement;
    if (fields.contains(field) && (field.tagName === 'TEXTAREA' || field.sourceRange))
      revealEditorCaret(field, field.selectionEnd);
    positionMenu();
  }

  function viewportChanged() {
    const viewport = window.visualViewport;
    const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight);
    editor.style.setProperty('--editor-obscured-bottom', `${Math.max(0, innerHeight - bottom)}px`);
    positionMenu();
  }

  window.addEventListener('resize', resizeEditor);
  window.addEventListener('scroll', positionMenu);
  window.visualViewport?.addEventListener('resize', () => {
    viewportChanged();
    resizeEditor();
  });
  window.visualViewport?.addEventListener('scroll', viewportChanged);
  document.fonts.ready.then(resizeEditor);
})();
