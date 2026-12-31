function pageTextFormatting(editor, words, md, apply, allowed) {
  const toolbar = document.createElement('div');
  toolbar.className = 'pagina-opmaak';
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', words.format);
  toolbar.hidden = true;
  const actions = document.createElement('div');
  actions.className = 'knoppen';
  const linkForm = document.createElement('div');
  linkForm.hidden = true;
  const label = document.createElement('label');
  label.textContent = words.linkAddress;
  const address = document.createElement('input');
  address.type = 'text';
  address.disabled = true;
  address.inputMode = 'url';
  label.append(address);
  linkForm.append(label);
  const linkActions = document.createElement('div');
  linkActions.className = 'knoppen';
  linkForm.append(linkActions);
  const status = document.createElement('p');
  status.className = 'hint';
  status.setAttribute('role', 'status');
  status.hidden = true;
  toolbar.append(actions, linkForm, status);
  editor.append(toolbar);
  let selected;
  let dismissed;

  function button(text, kind, action, container = actions) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'knop dreamkit-button';
    el.textContent = text;
    el.dataset.format = kind;
    el.addEventListener('mousedown', (event) => event.preventDefault());
    el.addEventListener('click', action);
    container.append(el);
    return el;
  }

  function selectedLink() {
    const { field, start, end } = selected;
    const bounds = formattingBounds(field, start, end);
    return (
      bounds &&
      field
        .sourceMarks()
        .find(
          (mark) =>
            mark.kind === 'link' && bounds.start >= mark.innerStart && bounds.end <= mark.innerEnd,
        )
    );
  }

  function pressed(kind) {
    return formattingRuns(selected.field, selected.start, selected.end)
      .filter((run) => run.selected && run.text.trim())
      .every((run) => run.marks.some((mark) => mark.kind === kind));
  }

  function position() {
    if (!selected || toolbar.hidden || !selected.field.isConnected) return;
    positionEditorMenu(toolbar, selected.field, selected.start, true);
  }

  function highlight() {
    if (window.Highlight && CSS.highlights && selected)
      CSS.highlights.set(
        'pagina-selectie',
        new Highlight(selected.field.sourceRange(selected.start, selected.end)),
      );
  }

  function close() {
    toolbar.hidden = true;
    actions.hidden = false;
    linkForm.hidden = true;
    address.setCustomValidity('');
    address.disabled = true;
    status.hidden = true;
    status.textContent = '';
    selected = undefined;
    CSS.highlights?.delete('pagina-selectie');
  }

  function update() {
    const field = document.activeElement;
    if (toolbar.contains(field)) return;
    if (!field?.sourceRange || !editor.contains(field) || !allowed(field)) return close();
    const start = field.selectionStart;
    const end = field.selectionEnd;
    if (dismissed?.field === field && dismissed.start === start && dismissed.end === end)
      return close();
    dismissed = undefined;
    if (start === end || !field.value.slice(start, end).trim()) return close();
    if (selected?.field !== field || selected.start !== start || selected.end !== end) {
      status.hidden = true;
      status.textContent = '';
    }
    selected = { field, start, end };
    toolbar.hidden = false;
    highlight();
    bold.setAttribute('aria-pressed', String(pressed('bold')));
    italic.setAttribute('aria-pressed', String(pressed('italic')));
    position();
  }

  function restore() {
    if (!selected) return;
    const { field, start, end } = selected;
    dismissed = selected;
    close();
    field.focus({ preventScroll: true });
    field.setSelectionRange(start, end);
  }

  function change(kind, url) {
    if (!selected) return;
    const { field, start, end } = selected;
    const existing = kind === 'link' && selectedLink();
    let result;
    if (existing && url) {
      // Changing the address keeps the entire existing label and its source.
      result = {
        ...formattingBounds(field, start, end),
        value:
          field.value.slice(0, existing.innerEnd) +
          '](' +
          url +
          ')' +
          field.value.slice(existing.end),
      };
    } else {
      const remove = kind === 'link' ? Boolean(existing) : pressed(kind);
      result = formatSource(field, start, end, kind, remove, url, existing);
    }
    if (!result) {
      actions.hidden = false;
      linkForm.hidden = true;
      address.disabled = true;
      field.focus({ preventScroll: true });
      field.setSelectionRange(start, end);
      status.hidden = false;
      status.textContent = words.formatUnavailable;
      position();
      return;
    }
    close();
    apply(field, result.value, result.start, result.end);
    update();
  }

  function openLink() {
    if (!selected) return;
    const mark = selectedLink();
    status.hidden = true;
    status.textContent = '';
    actions.hidden = true;
    linkForm.hidden = false;
    address.disabled = false;
    address.value = mark?.target ?? '';
    address.setCustomValidity('');
    remove.hidden = !mark;
    highlight();
    position();
    address.focus({ preventScroll: true });
    address.select();
  }

  function saveLink() {
    const url = address.value.trim();
    const scheme = url.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
    if (
      !url ||
      /[\s<>]/.test(url) ||
      (scheme && !['http', 'https', 'mailto'].includes(scheme)) ||
      !md.validateLink(md.normalizeLink(url))
    ) {
      address.setCustomValidity(words.linkInvalid);
      address.reportValidity();
      return;
    }
    // Angle delimiters also allow a literal parenthesis in a URL.
    const normalized = md.normalizeLink(url);
    change('link', /[()]/.test(normalized) ? `<${normalized}>` : normalized);
  }

  const bold = button(words.bold, 'bold', () => change('bold'));
  const italic = button(words.italic, 'italic', () => change('italic'));
  button(words.link, 'link', openLink);
  button(words.linkApply, 'apply-link', saveLink, linkActions);
  const remove = button(words.linkRemove, 'remove-link', () => change('link'), linkActions);
  address.addEventListener('input', () => address.setCustomValidity(''));
  address.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      saveLink();
    }
  });
  document.addEventListener('selectionchange', update);
  document.addEventListener('pointerdown', (event) => {
    if (dismissed?.field.contains(event.target)) dismissed = undefined;
    if (selected && !toolbar.contains(event.target) && !selected.field.contains(event.target))
      close();
  });
  for (const viewport of [window, window.visualViewport]) {
    viewport?.addEventListener('scroll', position);
    viewport?.addEventListener('resize', position);
  }
  return {
    close,
    keys(event) {
      if (event.target === address && event.key !== 'Escape') return true;
      if (event.target.sourceRange && event.key !== 'Escape') dismissed = undefined;
      if (event.key === 'Tab' && selected && event.target === selected.field) {
        event.preventDefault();
        (event.shiftKey ? actions.lastElementChild : actions.firstElementChild).focus({
          preventScroll: true,
        });
        return true;
      }
      if (event.key === 'Escape' && selected) {
        event.preventDefault();
        restore();
        return true;
      }
      if (!(event.metaKey || event.ctrlKey) || !['b', 'i', 'k'].includes(event.key.toLowerCase()))
        return false;
      if (!event.target.sourceRange) return false;
      event.preventDefault();
      dismissed = undefined;
      update();
      if (event.key.toLowerCase() === 'k') openLink();
      else change(event.key.toLowerCase() === 'b' ? 'bold' : 'italic');
      return true;
    },
  };
}

// Work in visible text runs, retaining the original source for each run (an
// escaped bracket, for example, is one visible character with two source units).
function formattingRuns(field, start, end, from = start, to = end) {
  const marks = field.sourceMarks();
  const runs = [];
  for (const leaf of field.sourceLeaves()) {
    if (leaf.from >= to || leaf.to <= from) continue;
    const boundaries = [Math.max(leaf.from, from), Math.min(leaf.to, to)];
    for (const point of [start, end]) {
      if (point > boundaries[0] && point < boundaries[1]) boundaries.push(point);
    }
    if (leaf.text.length === leaf.to - leaf.from) {
      for (const match of leaf.text.matchAll(/\s+|\S+/g)) {
        const point = leaf.from + match.index;
        if (point > boundaries[0] && point < boundaries[1]) boundaries.push(point);
      }
    }
    const sorted = [...new Set(boundaries)].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      const first = sorted[i - 1];
      const last = sorted[i];
      runs.push({
        source: field.value.slice(first, last),
        text: leaf.text.slice(first - leaf.from, last - leaf.from),
        selected: first >= start && last <= end,
        marks: marks.filter((mark) => mark.innerStart <= first && mark.innerEnd >= last),
      });
    }
  }
  return runs;
}

function formattingBounds(field, start, end) {
  // At a DOM boundary the source coordinate can include hidden delimiters
  // of a neighbouring run. Start and end at the actual selected characters.
  const selectedLeaves = field.sourceLeaves().filter((leaf) => leaf.from < end && leaf.to > start);
  if (!selectedLeaves.length) return;
  return {
    start: Math.max(start, selectedLeaves[0].from),
    end: Math.min(end, selectedLeaves.at(-1).to),
  };
}

function formatSource(field, start, end, kind, remove, url, wholeLink) {
  if (kind === 'link' && !remove && !url) return;
  const marks = field.sourceMarks();
  const bounds = formattingBounds(field, start, end);
  if (!bounds) return;
  ({ start, end } = bounds);
  // Include enclosing marks and adjacent runs of the requested style. Their
  // delimiters may need to move when a word gains or loses emphasis.
  let from = wholeLink?.start ?? start;
  let to = wholeLink?.end ?? end;
  let changed;
  do {
    changed = false;
    for (const mark of marks) {
      const intersects = mark.start < to && mark.end > from;
      const joins =
        (mark.kind === kind || (wholeLink && mark.kind !== 'link')) &&
        (mark.start === to || mark.end === from);
      if ((intersects || joins) && (mark.start < from || mark.end > to)) {
        from = Math.min(from, mark.start);
        to = Math.max(to, mark.end);
        changed = true;
      }
    }
  } while (changed);
  const runs = formattingRuns(field, start, end, from, to);
  const link = { kind: 'link', open: '[', close: '](' + url + ')' };
  for (const run of runs) {
    // Removing a link affects its entire label, even when only part of the
    // label is selected. The selection itself is restored to the same text.
    if (wholeLink ? !run.marks.includes(wholeLink) : !run.selected) continue;
    run.marks = run.marks.filter((mark) => mark.kind !== kind);
    if (!remove) {
      run.marks.push(kind === 'link' ? link : { kind });
      if (kind === 'link') run.source = run.source.replace(/(?<!\\)[\[\]]/g, '\\$&');
    }
  }

  return replaceFormattingRuns(field, from, to, runs);
}

// Ordinary text editing uses the same source runs and delimiter validation as
// the toolbar. Only marks touched by the edit need to be written again.
function editFormattingSource(field, start, end, replacement) {
  const marks = field.sourceMarks();
  let from = start;
  let to = end;
  for (const mark of marks) {
    if (mark.start < end && mark.end > start) {
      from = Math.min(from, mark.start);
      to = Math.max(to, mark.end);
    }
  }
  // Editing beside a mark can change whether CommonMark recognizes its
  // delimiters, and deleting a separator can bring two marks together.
  const leftMark = marks.find((mark) => mark.end === from);
  const rightMark = marks.find((mark) => mark.start === to);
  if (leftMark) from = leftMark.start;
  if (rightMark) to = rightMark.end;
  if (from === start && to === end) return;
  if (replacement || !leftMark || !rightMark) {
    const direct = spliceFormattingSource(field, start, end, replacement);
    if (direct) return direct;
  }
  const before = formattingRuns(field, start, end, from, start);
  const after = formattingRuns(field, start, end, end, to);
  if (![...before, ...after].some((run) => run.marks.length)) return;
  if (!replacement && before.length && after.length) {
    // Rejoin a split run with the same spelling and link destination.
    const left = before.at(-1).marks;
    const right = after[0].marks;
    const joined = new Map();
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (
        left[i].kind !== right[i].kind ||
        left[i].open !== right[i].open ||
        left[i].close !== right[i].close
      )
        break;
      joined.set(right[i], left[i]);
    }
    for (const run of after) run.marks = run.marks.map((mark) => joined.get(mark) ?? mark);
  }
  const inherited = marks.filter((mark) => mark.innerStart <= start && end <= mark.innerEnd);
  const inserted = (replacement.match(/\s+|\S+/g) ?? []).map((text) => ({
    text,
    source: text,
    marks: inherited,
  }));
  const runs = [...before, ...inserted, ...after];
  if (inserted.length && !replacement.endsWith('\n')) inserted.at(-1).caretAfter = true;
  else if (after.length) after[0].caretBefore = true;
  else if (runs.length) runs.at(-1).caretAfter = true;

  const formatted = replaceFormattingRuns(field, from, to, runs, true);
  if (formatted) return formatted;
  if (inserted.length) {
    // A typed punctuation character may itself be Markdown syntax. Escape it
    // when its literal spelling would disrupt the surrounding delimiters.
    for (const run of inserted) run.source = run.source.replace(/[!-/:-@\[-`{-~]/g, '\\$&');
    const escaped = replaceFormattingRuns(field, from, to, runs, true);
    if (escaped) return escaped;
    // Some punctuation at a word boundary cannot inherit emphasis. Keep the
    // original marks and place the inserted characters outside the emphasis.
    for (const run of inserted) run.marks = run.marks.filter((mark) => mark.kind === 'link');
    const outside = replaceFormattingRuns(field, from, to, runs, true);
    if (outside) return outside;
  }
  // CommonMark cannot delimit emphasis against punctuation between word
  // characters. Keep the word styled and the punctuation visible when an
  // ordinary edit creates that boundary.
  const punctuation = /^[\p{P}\p{S}]+$/u;
  const parts = runs.flatMap((run) => {
    if (run.source !== run.text) return [run];
    const chunks = run.text.match(/[\p{P}\p{S}]+|[^\p{P}\p{S}]+/gu) ?? [];
    return chunks.map((text, i) => ({
      ...run,
      source: text,
      text,
      caretBefore: i === 0 && run.caretBefore,
      caretAfter: i === chunks.length - 1 && run.caretAfter,
    }));
  });
  const word = (char) => char && !/[\s\p{P}\p{S}]/u.test(char);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!punctuation.test(part.text)) continue;
    const left = parts[i - 1];
    const right = parts[i + 1];
    part.marks = part.marks.filter(
      (mark) =>
        mark.kind === 'link' ||
        !(
          (!left?.marks.includes(mark) && word(left?.text.at(-1) ?? field.value[from - 1])) ||
          (!right?.marks.includes(mark) && word(right?.text[0] ?? field.value[to]))
        ),
    );
  }
  return replaceFormattingRuns(field, from, to, parts, true);
}

function markSignature(list) {
  return list
    .map(({ kind, start, end, innerStart, innerEnd }) =>
      [kind, start, end, innerStart, innerEnd].join(':'),
    )
    .sort()
    .join('|');
}

function shiftMark(mark, shift) {
  return {
    ...mark,
    start: mark.start + shift,
    end: mark.end + shift,
    innerStart: mark.innerStart + shift,
    innerEnd: mark.innerEnd + shift,
  };
}

function spliceFormattingSource(field, start, end, replacement) {
  const value = field.value.slice(0, start) + replacement + field.value.slice(end);
  const shift = replacement.length - (end - start);
  const caret = start + replacement.length;
  const expected = [];
  for (const mark of field.sourceMarks()) {
    if (mark.end <= start) expected.push(mark);
    else if (mark.start >= end) expected.push(shiftMark(mark, shift));
    else if (mark.innerStart <= start && end <= mark.innerEnd)
      expected.push({ ...mark, innerEnd: mark.innerEnd + shift, end: mark.end + shift });
    else if (mark.start < start || mark.end > end) return;
  }
  const parsed = field.parseMarks(value).filter((mark) => mark.start < start || mark.end > caret);
  if (markSignature(parsed) === markSignature(expected)) return { value, caret };
}

function replaceFormattingRuns(field, from, to, runs, editing = false) {
  const marks = field.sourceMarks();
  // Try the existing marker spelling first. Other valid CommonMark spellings
  // can resolve a delimiter collision at a crossing or intraword boundary.
  const affected = marks.filter((mark) => mark.start >= from && mark.end <= to);
  const bold = affected.find((mark) => mark.kind === 'bold')?.open ?? '**';
  const italic = affected.find((mark) => mark.kind === 'italic')?.open ?? '*';
  const stylesFor = (bold, italic) => ({
    bold: { kind: 'bold', open: bold, close: bold },
    italic: { kind: 'italic', open: italic, close: italic },
  });
  const orders = [
    ['bold', 'italic'],
    ['italic', 'bold'],
  ];
  const candidates = editing ? [{ order: [] }] : [];
  for (const boldMarker of new Set([bold, '**', '__'])) {
    for (const italicMarker of new Set([italic, '*', '_'])) {
      for (const order of orders) {
        candidates.push({ styles: stylesFor(boldMarker, italicMarker), order });
      }
    }
  }
  // With crossing intraword emphasis, adjacent independent runs may need
  // different delimiter families, even if they share one emphasis style.
  for (const split of ['alternate', 'same', 'combined']) {
    for (const family of ['*', '_']) {
      for (const order of orders)
        candidates.push({ styles: stylesFor('**', '*'), order, family, split });
    }
  }
  for (const { styles, order, family, split } of candidates) {
    const formatted = writeFormattingRuns(runs, styles, order, from, family, split);
    const value = field.value.slice(0, from) + formatted.source + field.value.slice(to);
    const shift = formatted.source.length - (to - from);
    const expected = [
      ...marks.filter((mark) => mark.end <= from),
      ...formatted.marks,
      ...marks.filter((mark) => mark.start >= to).map((mark) => shiftMark(mark, shift)),
    ];
    // Verify the exact delimiter pairs against the reader's parser before
    // applying. A collision must never turn visible text into syntax or
    // accidentally expose delimiters in the canvas.
    if (markSignature(field.parseMarks(value)) === markSignature(expected)) {
      return { value, start: formatted.start, end: formatted.end, caret: formatted.caret ?? from };
    }
  }
}

function commonPrefix(left, right) {
  let count = 0;
  while (count < left.length && left[count] === right[count]) count++;
  return count;
}

function writeFormattingRuns(runs, styles, order, offset, family, split) {
  const stacks = runs.map(({ marks }) => {
    if (!styles) return marks;
    const link = marks.find((mark) => mark.kind === 'link');
    return [
      ...(link ? [link] : []),
      ...order
        .filter((kind) => marks.some((mark) => mark.kind === kind))
        .map((kind) => styles[kind]),
    ];
  });
  // Emphasis delimiters cannot open or close against whitespace. Keep spaces
  // inside a run only when the same formatting continues on both sides.
  for (let i = 0; i < runs.length; i++) {
    if (runs[i].text.trim()) continue;
    let right = i + 1;
    while (right < runs.length && !runs[right].text.trim()) right++;
    const shared = runs.slice(i, right).some((run) => run.text.includes('\n'))
      ? []
      : (stacks[i - 1]?.slice(0, commonPrefix(stacks[i - 1], stacks[right] ?? [])) ?? []);
    for (; i < right; i++) stacks[i] = shared;
    i--;
  }
  if (family) {
    let previous = [];
    let group = {};
    for (let i = 0; i < stacks.length; i++) {
      const stack = stacks[i];
      if (commonPrefix(previous, stack) !== Math.max(previous.length, stack.length)) {
        if (split === 'alternate' && previous.some((mark) => mark.kind !== 'link'))
          family = family === '*' ? '_' : '*';
        const combined =
          split === 'combined' && stack.filter((mark) => mark.kind !== 'link').length > 1;
        const marker = combined ? (family === '*' ? '_' : '*') : family;
        group = {
          bold: { kind: 'bold', open: marker.repeat(2), close: marker.repeat(2) },
          italic: { kind: 'italic', open: marker, close: marker },
        };
      }
      previous = stack;
      stacks[i] = stack.map((mark) => (mark.kind === 'link' ? mark : group[mark.kind]));
    }
  }
  let source = '';
  let start, end, caret;
  const active = [];
  const marks = [];
  const position = () => offset + source.length;
  function closeTo(count) {
    while (active.length > count) {
      const { style, mark } = active.pop();
      mark.innerEnd = position();
      source += style.close;
      mark.end = position();
      marks.push(mark);
    }
  }
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const stack = stacks[i];
    let shared = 0;
    while (shared < active.length && active[shared].style === stack[shared]) shared++;
    closeTo(shared);
    for (const style of stack.slice(shared)) {
      const mark = { kind: style.kind, start: position() };
      source += style.open;
      mark.innerStart = position();
      active.push({ style, mark });
    }
    if (run.caretBefore) caret = position();
    if (run.selected && start === undefined) start = position();
    source += run.source;
    if (run.selected) end = position();
    if (run.caretAfter) caret = position();
  }
  closeTo(0);
  return { source, start, end, caret, marks };
}
