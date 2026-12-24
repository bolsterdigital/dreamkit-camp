// A writing surface with native DOM selection and Markdown source coordinates.
// Only syntax represented by the surface is projected; all other source stays
// literal. Edits splice the original source, never serialize arbitrary HTML.
function pageWritingSurface(
  md,
  initial,
  { multiline = true, afterBlock = false, beforeBlock = false } = {},
) {
  const field = document.createElement('div');
  field.className = 'pagina-schrijftekst';
  field.contentEditable = 'true';
  field.setAttribute('role', 'textbox');
  field.setAttribute('aria-multiline', String(multiline));
  let value = initial;
  let leaves = [];
  let marks = [];
  const startGap = afterBlock ? (initial.match(/^\n{1,2}/)?.[0].length ?? 0) : 0;
  const endGap = beforeBlock ? (initial.match(/\n{1,2}$/)?.[0].length ?? 0) : 0;
  let visibleStart = 0;
  let visibleEnd = value.length;
  let saved = { start: 0, end: 0 };
  let writtenRange;
  let composing;
  let editableParagraphs = [];
  let invalidMessage;
  let lastVisible = '';

  function leaf(parent, from, to, display) {
    const node = document.createTextNode(display);
    parent.append(node);
    leaves.push({ node, from, to, length: display.length, text: display });
  }

  function text(parent, from, to) {
    from = Math.max(from, visibleStart);
    to = Math.min(to, visibleEnd);
    if (from >= to) return;
    leaf(parent, from, to, value.slice(from, to));
  }

  function inline(parent, from, to) {
    const inlineMarks = pageInlineMarks(md, value.slice(from, to));
    function project(container, start, end, nested) {
      let cursor = start;
      for (const mark of nested) {
        plain(container, cursor, from + mark.start);
        const node = document.createElement(
          mark.kind === 'link' ? 'span' : mark.kind === 'bold' ? 'strong' : 'em',
        );
        node.dataset.opmaak = mark.kind;
        container.append(node);
        marks.push({
          ...mark,
          start: from + mark.start,
          end: from + mark.end,
          innerStart: from + mark.innerStart,
          innerEnd: from + mark.innerEnd,
        });
        project(node, from + mark.innerStart, from + mark.innerEnd, mark.children);
        cursor = from + mark.end;
      }
      plain(container, cursor, end);
    }
    function plain(container, start, end) {
      // Escaped punctuation has one visible character and two source units.
      const source = value.slice(start, end);
      let cursor = 0;
      for (let i = 0; i < source.length; i++) {
        if (source[i] === '`') {
          const run = /^`+/.exec(source.slice(i))[0];
          const close = source.indexOf(run, i + run.length);
          if (close !== -1) i = close + run.length - 1;
        } else if (source[i] === '\\' && /[!-/:-@\[-`{-~]/.test(source[i + 1] ?? '')) {
          text(container, start + cursor, start + i);
          leaf(container, start + i, start + i + 2, source[i + 1]);
          cursor = i + 2;
          i++;
        }
      }
      text(container, start + cursor, end);
    }
    project(parent, from, to, inlineMarks);
  }

  function draw() {
    field.replaceChildren();
    leaves = [];
    marks = [];
    editableParagraphs = [];
    // Separators between structural blocks belong to the source. The visual
    // document uses block margins for their space, keeping the exact separators.
    visibleStart = Math.min(startGap, value.match(/^\n{1,2}/)?.[0].length ?? 0);
    const tailGap = Math.min(endGap, value.match(/\n{1,2}$/)?.[0].length ?? 0);
    visibleEnd = Math.max(visibleStart, value.length - tailGap);
    let cursor = 0;
    for (const { from, to } of pageTextParagraphs(md, value)) {
      editableParagraphs.push({ from, to });
      text(field, cursor, from);
      inline(field, Math.max(visibleStart, from), Math.min(visibleEnd, to));
      cursor = to;
    }
    text(field, cursor, value.length);
    // A final newline needs a real following line for the caret. The sentinel
    // is never part of Markdown and cannot become part of a source edit.
    const tail = document.createTextNode('\u200b');
    field.append(tail);
    lastVisible = leaves.map(({ text }) => text).join('');
    leaves.push({ node: tail, from: visibleEnd, to: visibleEnd, length: 0 });
    field.classList.toggle('lege-regel', !value.trim());
  }

  function point(offset, side = 'start') {
    const candidates = leaves.filter(({ from, to }) => from <= offset && offset <= to);
    const leaf =
      (side === 'start' ? candidates.at(-1) : candidates[0]) ??
      leaves.find(({ from }) => from > offset) ??
      leaves.at(-1);
    return [leaf.node, Math.max(0, Math.min(leaf.length, offset - leaf.from))];
  }

  function rangeFor(start, end = start) {
    const range = document.createRange();
    const first = point(start);
    const last = start === end ? first : point(end, 'end');
    range.setStart(...first);
    range.setEnd(...last);
    if (start === end && !range.getBoundingClientRect().height) {
      range.setStart(...point(start, 'end'));
      range.collapse(true);
    }
    return range;
  }

  function offsetOf(node, offset) {
    if (node === field && offset === 0) return 0;
    if (node === field && offset === field.childNodes.length) return value.length;
    const leaf = leaves.find((leaf) => leaf.node === node);
    if (leaf) return offset >= leaf.length ? leaf.to : leaf.from + offset;
    const range = document.createRange();
    range.setStart(field, 0);
    range.setEnd(node, offset);
    let remaining = range.toString().length;
    for (const leaf of leaves) {
      const length = leaf.length;
      if (remaining <= length) return remaining === length ? leaf.to : leaf.from + remaining;
      remaining -= length;
    }
    return value.length;
  }

  function selection() {
    // The IME temporarily selects its own text in the DOM. History and
    // source coordinates still refer to the selection before composition.
    if (composing) return composing;
    const current = getSelection();
    if (
      current.rangeCount &&
      field.contains(current.anchorNode) &&
      field.contains(current.focusNode)
    ) {
      const range = current.getRangeAt(0);
      if (
        writtenRange &&
        range.compareBoundaryPoints(Range.START_TO_START, writtenRange) === 0 &&
        range.compareBoundaryPoints(Range.END_TO_END, writtenRange) === 0
      )
        return saved;
      saved = {
        start: offsetOf(range.startContainer, range.startOffset),
        end: offsetOf(range.endContainer, range.endOffset),
      };
      writtenRange = undefined;
    }
    return saved;
  }

  function setSelection(start, end = start) {
    const last = Math.max(0, Math.min(end, value.length));
    saved = { start: Math.max(0, Math.min(start, last)), end: last };
    if (document.activeElement !== field) {
      writtenRange = undefined;
      return;
    }
    const range = rangeFor(saved.start, saved.end);
    writtenRange = range.cloneRange();
    const current = getSelection();
    current.removeAllRanges();
    current.addRange(range);
  }

  function expand(start, end) {
    if (start !== end && start <= visibleStart && end >= visibleEnd) {
      start = 0;
      end = value.length;
    }
    // Replacing an entire formatted run must also replace its delimiters.
    for (const mark of marks.slice().reverse()) {
      if (start <= mark.innerStart && end >= mark.innerEnd && end > start) {
        start = Math.min(start, mark.start);
        end = Math.max(end, mark.end);
      }
    }
    return { start, end };
  }

  function visibleOffset(offset) {
    let position = 0;
    for (const leaf of leaves) {
      if (offset <= leaf.from) break;
      position += Math.min(leaf.length, offset - leaf.from);
    }
    return position;
  }

  function sourceOffset(offset, end = false) {
    let position = 0;
    for (const leaf of leaves) {
      const length = leaf.length;
      if (offset < position + length || (end && offset === position + length))
        return offset === position + length ? leaf.to : leaf.from + offset - position;
      position += length;
    }
    return visibleEnd;
  }

  function edit(inserted, start, end, type) {
    const replacement = multiline ? inserted : inserted.replace(/\n/g, ' ');
    const formatted = editFormattingSource(field, start, end, replacement);
    let caret;
    if (formatted) {
      value = formatted.value;
      caret = formatted.caret;
    } else {
      const before = value.slice(0, start);
      value = before + replacement + value.slice(end);
      caret = before.length + replacement.length;
    }
    draw();
    setSelection(caret);
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: type, data: replacement }),
    );
  }

  // Existing insertion/reference/history code works in source coordinates on
  // both native form fields and a writing surface. DOM selection stays native.
  Object.defineProperties(field, {
    value: {
      get: () => value,
      set(next) {
        value = next;
        draw();
      },
    },
    selectionStart: { get: () => selection().start },
    selectionEnd: { get: () => selection().end },
  });
  field.setSelectionRange = setSelection;
  field.setRangeText = (inserted, start, end) => {
    value = value.slice(0, start) + inserted + value.slice(end);
    draw();
    setSelection(start + inserted.length);
  };
  field.sourceRange = rangeFor;
  field.sourceMarks = () => marks;
  field.sourceLeaves = () =>
    leaves
      .filter(({ length }) => length)
      .map(({ from, to, text }) => ({
        from,
        to,
        text,
      }));
  field.parseMarks = (source) =>
    pageTextParagraphs(md, source).flatMap(({ from, to }) => {
      function flatten(nested) {
        return nested.flatMap((mark) => [
          {
            ...mark,
            start: from + mark.start,
            end: from + mark.end,
            innerStart: from + mark.innerStart,
            innerEnd: from + mark.innerEnd,
          },
          ...flatten(mark.children),
        ]);
      }
      return flatten(pageInlineMarks(md, source.slice(from, to)));
    });
  field.sourceBounds = () => ({ start: visibleStart, end: visibleEnd });
  field.canFormat = (start, end) => {
    let cursor = start;
    for (const paragraph of editableParagraphs) {
      if (paragraph.to <= cursor || paragraph.from >= end) continue;
      if (value.slice(cursor, paragraph.from).trim() && cursor < paragraph.from) return false;
      cursor = Math.min(end, paragraph.to);
    }
    return !value.slice(cursor, end).trim();
  };
  field.setCustomValidity = (message) => {
    if (message) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
    invalidMessage?.remove();
    invalidMessage = undefined;
    if (message) {
      invalidMessage = document.createElement('p');
      invalidMessage.className = 'fout';
      invalidMessage.setAttribute('role', 'alert');
      invalidMessage.textContent = message;
      field.after(invalidMessage);
    }
  };
  field.reportValidity = () => {
    field.focus();
    return !invalidMessage;
  };

  function handleInput(event) {
    if (event.defaultPrevented || event.isComposing || !event.cancelable) return;
    const { inputType: type } = event;
    let { start, end } = selection();
    let inserted = event.data;
    if (type === 'insertReplacementText' || type === 'insertFromDrop') {
      const target = event.getTargetRanges?.()[0];
      if (target && field.contains(target.startContainer) && field.contains(target.endContainer)) {
        start = offsetOf(target.startContainer, target.startOffset);
        end = offsetOf(target.endContainer, target.endOffset);
      }
    }
    if (type === 'insertParagraph')
      inserted = multiline && field.dataset.field === 'text' ? '\n\n' : '\n';
    else if (type === 'insertLineBreak') inserted = '\n';
    else if (type === 'insertFromPaste' || type === 'insertFromDrop')
      inserted = event.dataTransfer?.getData('text/plain') ?? event.data;
    else if (type.startsWith('delete')) {
      inserted = '';
      if (start === end) {
        const offset = visibleOffset(start);
        if (
          type === 'deleteContentBackward' &&
          field.dataset.field === 'text' &&
          lastVisible.slice(offset - 2, offset) === '\n\n'
        )
          start = sourceOffset(offset - 2);
        else if (
          type === 'deleteContentForward' &&
          field.dataset.field === 'text' &&
          lastVisible.slice(offset, offset + 2) === '\n\n'
        )
          end = sourceOffset(offset + 2, true);
        const target = event.getTargetRanges?.()[0];
        if (
          start === end &&
          target &&
          field.contains(target.startContainer) &&
          field.contains(target.endContainer)
        ) {
          start = offsetOf(target.startContainer, target.startOffset);
          end = offsetOf(target.endContainer, target.endOffset);
        }
        if (visibleOffset(start) === visibleOffset(end)) {
          if (type.endsWith('Backward')) {
            if (!offset) return event.preventDefault();
            start = sourceOffset(offset - 1);
            end = sourceOffset(offset, true);
          } else {
            if (offset === lastVisible.length) return event.preventDefault();
            start = sourceOffset(offset);
            end = sourceOffset(offset + 1, true);
          }
        }
      }
    } else if (!['insertText', 'insertReplacementText', 'insertCompositionText'].includes(type)) {
      event.preventDefault();
      return;
    }
    if (inserted == null) return;
    event.preventDefault();
    ({ start, end } = expand(start, end));
    edit(inserted, start, end, type);
  }

  function commitNativeText(type) {
    const current = field.textContent.replace(/\u200b$/, '');
    if (current === lastVisible) return;
    let start = 0;
    while (
      start < current.length &&
      start < lastVisible.length &&
      current[start] === lastVisible[start]
    )
      start++;
    let beforeEnd = lastVisible.length;
    let afterEnd = current.length;
    while (
      beforeEnd > start &&
      afterEnd > start &&
      lastVisible[beforeEnd - 1] === current[afterEnd - 1]
    ) {
      beforeEnd--;
      afterEnd--;
    }
    const from = sourceOffset(start, false);
    const to = start === beforeEnd ? from : sourceOffset(beforeEnd, true);
    const range = expand(from, to);
    edit(current.slice(start, afterEnd), range.start, range.end, type);
  }
  field.addEventListener(
    'input',
    (event) => {
      if (event.isTrusted && !event.isComposing && !composing) commitNativeText(event.inputType);
    },
    true,
  );

  // IME changes are native while composing; preserve the untouched source and
  // commit the composed text once, after the browser confirms it.
  field.addEventListener('compositionstart', () => {
    composing = { ...selection() };
  });
  field.addEventListener('compositionend', (event) => {
    if (!composing) return;
    const { start, end } = composing;
    composing = undefined;
    if (event.data) {
      const range = expand(start, end);
      edit(event.data, range.start, range.end, 'insertText');
    } else {
      draw();
      setSelection(start, end);
    }
  });
  field.addEventListener('paste', (event) => {
    event.preventDefault();
    field.dispatchEvent(new Event('select'));
    const range = selection();
    const { start, end } = expand(range.start, range.end);
    edit(event.clipboardData.getData('text/plain'), start, end, 'insertFromPaste');
  });
  field.addEventListener('drop', (event) => {
    if (event.dataTransfer.files.length || !event.dataTransfer.types.includes('text/plain'))
      event.preventDefault();
  });
  // Register after the editor's structural beforeinput handler.
  field.activateWriting = () => field.addEventListener('beforeinput', handleInput);
  draw();
  return field;
}

// Let Markdown-it resolve delimiter pairing (including adjacent and nested
// emphasis). Its inline tokens have no source map, so capture the position of
// the original delimiter tokens before the parser combines them. The editor
// still projects only its supported emphasis and explicit inline links.
function pageInlineMarks(md, source) {
  const tokens = [];
  const state = new md.inline.State(source, md, {}, tokens);
  const push = state.push.bind(state);
  let previousPosition = -1;
  let previousType;
  let runOffset = 0;
  state.push = (type, tag, nesting) => {
    const token = push(type, tag, nesting);
    runOffset =
      type === 'text' && previousType === 'text' && state.pos === previousPosition
        ? runOffset + 1
        : 0;
    previousType = type;
    previousPosition = state.pos;
    token.sourcePosition = state.pos + runOffset;
    return token;
  };
  md.inline.tokenize(state);
  for (const rule of md.inline.ruler2.getRules('')) rule(state);

  const roots = [];
  const stack = [];
  for (const token of tokens) {
    if (['strong_open', 'em_open', 'link_open'].includes(token.type)) {
      stack.push({ token, children: [] });
      continue;
    }
    if (!['strong_close', 'em_close', 'link_close'].includes(token.type)) continue;
    const { token: opening, children } = stack.pop();
    let start, end, innerStart, innerEnd, kind, target;
    if (token.type === 'link_close') {
      innerStart = opening.sourcePosition;
      innerEnd = token.sourcePosition;
      start = innerStart - 1;
      const suffix = /^\]\((<[^<>\n]+>|[^()\s]+)\)/.exec(source.slice(innerEnd));
      target = opening.attrGet('href');
      const scheme = target?.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
      if (
        source[start] !== '[' ||
        innerStart >= innerEnd ||
        source.slice(innerStart, innerEnd).includes('\n') ||
        !suffix ||
        !target ||
        (scheme && !['http', 'https', 'mailto'].includes(scheme)) ||
        !md.validateLink(target)
      )
        continue;
      end = innerEnd + suffix[0].length;
      kind = 'link';
    } else {
      kind = token.type === 'strong_close' ? 'bold' : 'italic';
      innerStart = opening.sourcePosition + 1;
      start = innerStart - opening.markup.length;
      innerEnd = token.sourcePosition;
      end = innerEnd + token.markup.length;
      if (
        source.slice(start, innerStart) !== opening.markup ||
        source.slice(innerEnd, end) !== token.markup ||
        innerStart >= innerEnd
      )
        continue;
    }
    const mark = {
      kind,
      start,
      end,
      innerStart,
      innerEnd,
      target,
      children,
      open: source.slice(start, innerStart),
      close: source.slice(innerEnd, end),
    };
    (stack.at(-1)?.children ?? roots).push(mark);
  }
  return roots;
}

function pageTextParagraphs(md, value) {
  const offsets = [0];
  for (const line of value.split('\n')) offsets.push(offsets.at(-1) + line.length + 1);
  return md
    .parse(value, {})
    .filter((token) => token.type === 'paragraph_open' && token.level === 0)
    .map(({ map }) => ({ from: offsets[map[0]], to: Math.min(value.length, offsets[map[1]] - 1) }));
}
