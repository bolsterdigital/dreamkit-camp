// Search the project's existing lists using the writer's session. Query afresh
// after each edit, and again at selection time so a stale row cannot be inserted.
function pageImagePreview(page, id, privateDraft, workDraft) {
  const image = document.createElement('img');
  image.src = `/${workDraft ? 'w' : privateDraft ? 'c' : 'b'}/${page}/bijlagen/${id}?preview=1`;
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  return image;
}

// A hidden copy of the native textarea measures wrapped lines and the caret.
// Keep the full text in one node so wrapping also accounts for the suffix.
function measureEditorField(field, offset) {
  if (field.sourceRange) {
    const range = field.sourceRange(offset);
    const caret = range.getBoundingClientRect();
    const originProbe = document.createElement('span');
    Object.assign(originProbe.style, { position: 'fixed', top: '0px', left: '0px' });
    document.body.append(originProbe);
    const origin = originProbe.getBoundingClientRect();
    originProbe.remove();
    return { caret, origin, height: field.clientHeight };
  }
  const box = field.getBoundingClientRect();
  const style = getComputedStyle(field);
  const mirror = document.createElement('div');
  const content = document.createTextNode(field.value + '\u200b');
  mirror.append(content);
  Object.assign(mirror.style, {
    position: 'fixed',
    visibility: 'hidden',
    pointerEvents: 'none',
    top: '0px',
    left: '0px',
    width: `${field.clientWidth}px`,
    padding: style.padding,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: style.wordBreak,
    textAlign: style.textAlign,
    direction: style.direction,
  });
  document.body.append(mirror);
  const range = document.createRange();
  range.setStart(content, Math.min(offset, field.value.length));
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const origin = mirror.getBoundingClientRect();
  const caret = new DOMRect(
    box.left + field.clientLeft - field.scrollLeft + rect.left - origin.left,
    box.top + field.clientTop - field.scrollTop + rect.top - origin.top,
    rect.width,
    rect.height,
  );
  mirror.remove();
  return { caret, height: Math.ceil(origin.height), origin };
}

// On iOS with the keyboard open, a fixed element at top:0 can have a
// negative bounding rect. Keep measurements in the same coordinates.
function editorViewport(origin) {
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + origin.left;
  const top = (viewport?.offsetTop ?? 0) + origin.top;
  const width = Math.min(document.documentElement.clientWidth, viewport?.width ?? innerWidth);
  const height = viewport?.height ?? innerHeight;
  return { left, top, width, height, bottom: top + height };
}

function revealEditorCaret(field, offset, preferredTop) {
  const { caret, origin } = measureEditorField(field, offset);
  const { top, bottom } = editorViewport(origin);
  const min = top + 8;
  const max = Math.max(min, bottom - caret.height - 60);
  const desired = Math.min(max, Math.max(min, preferredTop ?? caret.top));
  if (Math.abs(caret.top - desired) > 1) window.scrollBy(0, caret.top - desired);
}

function positionEditorMenu(menu, field, offset, preferAbove = false) {
  const { caret, origin } = measureEditorField(field, offset);
  const { left, top, width, bottom } = editorViewport(origin);
  const gap = 6;
  const anchorTop = Math.max(top, Math.min(caret.top, bottom));
  const anchorBottom = Math.max(top, Math.min(caret.bottom, bottom));
  const below = bottom - anchorBottom - 2 * gap;
  const above = anchorTop - top - 2 * gap;
  const menuWidth = Math.min(width - 2 * gap, 384);
  Object.assign(menu.style, {
    width: `${menuWidth}px`,
    maxHeight: `${Math.max(below, above, 0)}px`,
    left: `${Math.max(left + gap, Math.min(caret.left, left + width - menuWidth - gap)) - origin.left}px`,
  });
  const height = menu.offsetHeight;
  const useAbove = (preferAbove && height <= above) || (height > below && above > below);
  const menuTop = useAbove ? anchorTop - height - gap : anchorBottom + gap;
  menu.style.top = `${menuTop - origin.top}px`;
}

function showEditorChoice(menu, choice) {
  const bounds = menu.getBoundingClientRect();
  const row = choice.getBoundingClientRect();
  if (row.top < bounds.top + menu.clientTop)
    menu.scrollTop += row.top - bounds.top - menu.clientTop;
  if (row.bottom > bounds.top + menu.clientTop + menu.clientHeight)
    menu.scrollTop += row.bottom - bounds.top - menu.clientTop - menu.clientHeight;
}

function pageReferencePicker(editor, words, apply, inCode) {
  const menu = document.createElement('div');
  menu.className = 'pagina-referenties';
  menu.hidden = true;
  const searchLabel = document.createElement('label');
  searchLabel.textContent = words.searchTask;
  const searchField = document.createElement('input');
  searchField.type = 'search';
  searchLabel.append(searchField);
  const list = document.createElement('div');
  list.id = 'pagina-referentie-keuzes';
  list.setAttribute('role', 'listbox');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  menu.append(searchLabel, list, status);
  editor.append(menu);
  let target;
  let timer;
  let request;
  let candidates = [];
  let activeIndex = -1;

  function control() {
    return target?.task || target?.image ? searchField : target?.field;
  }

  function clearResults() {
    clearTimeout(timer);
    request?.abort();
    candidates = [];
    activeIndex = -1;
    list.replaceChildren();
    control()?.removeAttribute('aria-activedescendant');
    status.textContent = '';
  }

  function close(restore = false) {
    const previous = target;
    clearResults();
    control()?.removeAttribute('aria-controls');
    target = undefined;
    menu.hidden = true;
    if (restore && previous) {
      previous.field.focus({ preventScroll: true });
      previous.field.setSelectionRange(previous.end, previous.selectionEnd ?? previous.end);
      revealEditorCaret(previous.field, previous.end);
    }
  }

  async function matches(query, { task, image }, signal) {
    const read = async (path) => {
      const response = await fetch(path, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Search failed');
      return response.json();
    };
    const locale = document.documentElement.lang;
    const contains = ({ titel }) =>
      titel.toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale));
    if (image) {
      if (!words.pageId) return [];
      const page = await read(
        (words.workDraft
          ? '/v1/werkversies/'
          : words.privateDraft
            ? '/v1/persoonlijke-concepten/'
            : '/v1/paginas/') + words.pageId,
      );
      return (page.bijlagen ?? [])
        .filter((file) => file.type.startsWith('image/'))
        .map(({ id, naam }) => ({ id, titel: naam, type: 'image' }))
        .filter(contains);
    }
    const params = new URLSearchParams({ project: words.project });
    const taskParams = new URLSearchParams(params);
    taskParams.set('alle', '1');
    const [pages, tasks, members] = await Promise.all([
      read('/v1/paginas?' + params),
      read('/v1/taken?' + taskParams),
      task ? [] : read('/v1/projecten/' + encodeURIComponent(words.project) + '/leden'),
    ]);
    const published = pages.filter((page) => ['gepubliceerd', 'afgerond'].includes(page.status));
    const shared = new Set(published.map((page) => page.id));
    const rows = (items, type) =>
      items.filter(contains).map(({ id, titel }) => ({ id, titel, type }));
    const taskRows = rows(
      tasks.filter((task) => !task.pagina_id || shared.has(task.pagina_id)),
      't',
    );
    const pageRows = task ? [] : rows(published, 'b');
    const personRows = members
      .map(({ id, naam }) => ({
        id,
        titel: naam,
        type: 'persoon',
        duplicate: members.some((member) => member.id !== id && member.naam === naam),
      }))
      .filter(contains);
    return [...personRows, ...taskRows, ...pageRows];
  }

  function stillCurrent(needle) {
    if (target !== needle || needle.field.value !== needle.value) return false;
    if (needle.task || needle.image) return document.activeElement === searchField;
    return (
      document.activeElement === needle.field &&
      needle.field.selectionStart === needle.end &&
      needle.field.selectionEnd === needle.end
    );
  }

  function query() {
    return target.task || target.image ? searchField.value : target.query;
  }

  async function choose(index) {
    const needle = target;
    const candidate = candidates[index];
    if (!candidate || !stillCurrent(needle)) return;
    const term = query();
    clearResults();
    const pending = new AbortController();
    request = pending;
    try {
      const found = await matches(term, needle, pending.signal);
      if (pending.signal.aborted || !stillCurrent(needle) || query() !== term) return;
      const fresh = found.find(({ id, type }) => id === candidate.id && type === candidate.type);
      if (!fresh) {
        status.textContent = needle.image ? words.missingImage : words.noReferences;
        return;
      }
      close();
      apply(needle, fresh);
    } catch {
      if (!pending.signal.aborted && stillCurrent(needle))
        status.textContent = words.failedReferences;
    }
  }

  function setActive(index) {
    activeIndex = index;
    const options = [...list.children];
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    const option = options[index];
    control().setAttribute('aria-activedescendant', option.id);
    status.textContent = [candidates[index].titel, option.querySelector('small')?.textContent]
      .filter(Boolean)
      .join(' · ');
    position();
  }

  function showResults(found) {
    // Bound the visible list separately for each kind, as in the reaction search.
    candidates = target.image
      ? found
      : ['persoon', 't', 'b'].flatMap((type) =>
          found.filter((row) => row.type === type).slice(0, 5),
        );
    for (const [index, candidate] of candidates.entries()) {
      const option = document.createElement('button');
      option.type = 'button';
      option.tabIndex = -1;
      option.id = `${list.id}-${index}`;
      option.className = 'knop dreamkit-button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      if (candidate.type === 'image') {
        option.classList.add('pagina-beeldkeuze');
        const name = document.createElement('span');
        name.textContent = candidate.titel;
        option.append(
          pageImagePreview(words.pageId, candidate.id, words.privateDraft, words.workDraft),
          name,
        );
      } else {
        option.textContent = candidate.titel;
        const type = document.createElement('small');
        type.textContent =
          candidate.type === 'persoon'
            ? words.person + (candidate.duplicate ? ' · #' + candidate.id : '')
            : candidate.type === 't'
              ? words.task
              : words.page;
        option.append(type);
      }
      option.addEventListener('mousedown', (event) => event.preventDefault());
      option.addEventListener('click', () => choose(index));
      list.append(option);
    }
    status.textContent = candidates.length
      ? ''
      : target.image && (!query().trim() || !words.pageId)
        ? words.noImages
        : words.noReferences;
    position();
  }

  function search() {
    clearResults();
    const needle = target;
    if (!needle) return;
    const term = query();
    position();
    timer = setTimeout(async () => {
      const pending = new AbortController();
      request = pending;
      try {
        const found = await matches(term, needle, pending.signal);
        if (!pending.signal.aborted && stillCurrent(needle) && query() === term) showResults(found);
      } catch {
        if (!pending.signal.aborted && stillCurrent(needle))
          status.textContent = words.failedReferences;
      }
    }, 150);
  }

  function open(needle) {
    close();
    target = needle;
    searchLabel.hidden = !needle.task && !needle.image;
    searchLabel.firstChild.textContent = needle.image ? words.searchImage : words.searchTask;
    searchField.value = '';
    list.setAttribute(
      'aria-label',
      needle.image ? words.kinds.afbeelding : needle.task ? words.task : words.links,
    );
    (needle.field.closest('label') ?? needle.field).after(menu);
    menu.hidden = false;
    menu.scrollTop = 0;
    revealEditorCaret(needle.field, needle.end);
    position();
    control().setAttribute('aria-controls', list.id);
    if (needle.task || needle.image) searchField.focus({ preventScroll: true });
    search();
  }

  function mention(field) {
    if (field.selectionStart !== field.selectionEnd) return close();
    const end = field.selectionStart;
    const prefix = field.value.slice(0, end);
    const match = /(?:^|[^\p{L}\p{N}_@\[\\])@([^@\[\]\r\n]{0,80})$/u.exec(prefix);
    if (!match) return close();
    const start = end - match[1].length - 1;
    const line = prefix.slice(prefix.lastIndexOf('\n') + 1, start);
    if (inCode(field, start) || (line.match(/`/g)?.length ?? 0) % 2) return close();
    open({ field, start, end, value: field.value, query: match[1] });
  }

  function keys(event) {
    if (!target || event.target !== control()) return;
    handleMentionKeys(event, {
      current: target,
      count: candidates.length,
      activeIndex,
      setActive,
      choose,
      close: () => close(event.key === 'Escape'),
    });
    if ((target?.task || target?.image) && event.key === 'Enter' && !event.isComposing)
      event.preventDefault();
    if (event.defaultPrevented) event.stopPropagation();
  }

  function position() {
    if (!target) return;
    positionEditorMenu(menu, target.field, target.end);
    if (activeIndex >= 0) showEditorChoice(menu, list.children[activeIndex]);
  }

  for (const viewport of [window, window.visualViewport]) {
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
  }

  searchField.addEventListener('input', search);
  searchField.addEventListener('keydown', (event) => {
    keys(event);
    event.stopPropagation();
  });
  document.addEventListener('pointerdown', (event) => {
    if (target && !menu.contains(event.target) && event.target !== control()) close();
  });
  editor.addEventListener('focusout', (event) => {
    if (target && event.target === control() && !menu.contains(event.relatedTarget)) close();
  });
  return {
    close,
    watch(field) {
      field.addEventListener('input', (event) => {
        if (!event.isComposing && event.inputType === 'insertText') mention(field);
        else if (target?.field === field && !event.isComposing) mention(field);
      });
      field.addEventListener('compositionstart', () => close());
      field.addEventListener('compositionend', () => mention(field));
      field.addEventListener('click', () => close());
      field.addEventListener('keyup', () => {
        if (target?.field === field && !target.task && !stillCurrent(target)) close();
      });
      field.addEventListener('keydown', keys);
    },
    task(field, start, end, selectionEnd) {
      open({ field, start, end, selectionEnd, value: field.value, task: true });
    },
    image(field, start, end, selectionEnd, replace = false) {
      open({ field, start, end, selectionEnd, value: field.value, image: true, replace });
    },
  };
}
