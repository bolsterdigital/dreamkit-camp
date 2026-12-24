const normalize = (text) => text.replace(/\s+/gu, ' ').trim();
const markerHeight = 44;

function enhancePassages(section, draftEditor) {
  const title = document.querySelector('#pagina-titel-lezen');
  const content = document.querySelector('#pagina-tekst-lezen');
  const opener = document.querySelector('#passage-opener');
  const selectionButton = document.querySelector('#passage-selectie');
  const toolbar = selectionButton?.parentElement;
  const composer = section.querySelector('#passage-aanmaken');
  const quote = composer?.querySelector('#passage-citaat');
  const message = composer?.querySelector('[data-passage-message]');
  const archived = section.querySelector('#passage-archief');
  const panels = [...section.querySelectorAll('[data-passage-panel]')];
  const threads = panels.filter((panel) => panel !== composer);
  const sources = quoteSources(title, content);
  const contentsInSidebar = content.querySelector(':scope > .md > .document-met-inhoud');
  const desktopLayout = matchMedia('(min-width: 68rem)');
  const headings = [...content.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(
    (heading) => !heading.closest(excluded),
  );
  // Keep slots between reading blocks so inserted controls never split a citation's text nodes.
  const blocks = new Set([
    title,
    ...content.querySelectorAll('.document-tekst > *, :scope > .md > :not(.document-met-inhoud)'),
  ]);
  const slots = new Map();
  const threadSlots = new Map();
  const markerThreads = new WeakMap();
  const markerRanges = new WeakMap();
  const highlightRegistry = globalThis.Highlight && globalThis.CSS?.highlights;
  const savedHighlights = highlightRegistry && new Highlight();
  const activeHighlight = highlightRegistry && new Highlight();
  if (savedHighlights && activeHighlight) {
    highlightRegistry.set('passage-citaat', savedHighlights);
    highlightRegistry.set('passage-actief', activeHighlight);
    activeHighlight.priority = 1;
  }
  let active;
  let activeAnchor;
  let previousOpener;
  let copiedRange;
  let dismissedRange;
  let pointerOnAction = false;

  function setActivePassage(anchor) {
    if (!activeHighlight) return;
    activeHighlight.clear();
    if (anchor instanceof Range) {
      for (const range of textRanges(anchor)) activeHighlight.add(range);
    }
  }

  function anchorBlock(node) {
    for (let element = node; element; element = element.parentElement) {
      if (blocks.has(element)) return element;
    }
  }

  function slotFor(block) {
    if (!block) return;
    if (!slots.has(block)) {
      const slot = document.createElement('div');
      slot.className = 'passage-plek';
      slot.dataset.passageSkip = '';
      block.after(slot);
      slots.set(block, slot);
    }
    return slots.get(block);
  }

  function scopedLink(panel) {
    return section.querySelector(`[data-passage-links] a[href$="#${panel.id}"]`);
  }

  function headingFor(range) {
    const node = range.startContainer;
    const path = [];
    for (const heading of headings) {
      if (!(heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
      if (heading.closest('.md') !== node.parentElement.closest('.md')) continue;
      const depth = Number(heading.tagName[1]);
      path.length = depth;
      path[depth - 1] = normalize(heading.textContent);
    }
    return path.filter(Boolean).slice(-2).join(' · ') || normalize(title.textContent);
  }

  function threadSummary(panel) {
    return normalize(panel.querySelector('.reacties li .md')?.textContent || '').slice(0, 160);
  }

  function inlineLink(slot, panel, citation, range) {
    let link = [...slot.querySelectorAll(`:scope > a[href="#${panel.id}"]`)].find(
      (candidate) =>
        candidate.dataset.quote === citation &&
        (!range || sameStart(markerRanges.get(candidate), range)),
    );
    if (!link) {
      link = document.createElement('a');
      link.className = 'passage-verwijzing';
      if (slot.classList.contains('passage-plek')) link.classList.add('passage-tijdelijk');
      if (panel === composer) link.classList.add('passage-conceptverwijzing');
      link.href = '#' + panel.id;
      link.setAttribute('aria-controls', panel.id);
      if (citation) link.dataset.quote = citation;
      const label = document.createElement('span');
      label.className = 'passage-markerlabel';
      const status =
        panel === composer
          ? opener.textContent.trim()
          : panel.querySelector('h3').textContent.trim();
      const text = citation || panel.querySelector('blockquote')?.textContent;
      label.textContent = [status, text, threadSummary(panel)].filter(Boolean).join(' · ');
      link.append(label);
      slot.append(link);
    }
    if (range) markerRanges.set(link, range);
    return link;
  }

  function focus(element, reveal = false) {
    element?.focus({ preventScroll: true });
    if (reveal && element) {
      const rect = element.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > innerHeight) element.scrollIntoView({ block: 'nearest' });
    }
  }

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

  function viewportBounds() {
    const viewport = window.visualViewport;
    const x = viewport?.offsetLeft ?? 0;
    const y = viewport?.offsetTop ?? 0;
    const height = viewport?.height ?? innerHeight;
    return {
      left: x + 8,
      top: y + 8,
      right: x + Math.min(document.documentElement.clientWidth, viewport?.width ?? innerWidth) - 8,
      bottom: y + height - 8,
      height,
    };
  }

  function anchorRects(anchor) {
    return [...anchor.getClientRects()].filter((rect) => rect.width && rect.height);
  }

  function revealAnchor(anchor) {
    const viewport = viewportBounds();
    const rects = anchorRects(anchor);
    if (rects.some((rect) => rect.bottom > viewport.top && rect.top < viewport.bottom)) return;
    if (rects.length) window.scrollBy(0, rects[0].top - viewport.top - viewport.height * 0.2);
  }

  function revealPanelFocus(panel, element) {
    const header = panel.firstElementChild;
    if (header.contains(element)) return;
    const bounds = panel.getBoundingClientRect();
    const top =
      (panel.hasAttribute('data-passage-scrollkop')
        ? bounds.top
        : header.getBoundingClientRect().bottom) + 8;
    const bottom = bounds.bottom - 8;
    if (bottom <= top) return;
    const rect = element.getBoundingClientRect();
    if (rect.top < top) panel.scrollTop += rect.top - top;
    else if (rect.bottom > bottom) {
      panel.scrollTop += Math.min(rect.bottom - bottom, rect.top - top);
    }
  }

  function positionPanel(event) {
    if (
      !active?.classList.contains('passage-zwevend') ||
      (event?.target instanceof Node && active.contains(event.target))
    )
      return;
    const viewport = viewportBounds();
    // Unknown locations still have a discussion card, never a made-up highlight.
    const sidebar = section.getBoundingClientRect();
    const cardTop = clamp(sidebar.top, viewport.top, viewport.top + viewport.height * 0.2);
    const rects = activeAnchor ? anchorRects(activeAnchor) : [{ top: cardTop, bottom: cardTop }];
    if (!rects.length) return;
    const visible = rects.filter(
      (rect) => rect.bottom > viewport.top && rect.top < viewport.bottom,
    );
    const lines = visible.length ? visible : rects;
    const anchorTop = Math.min(...lines.map((rect) => rect.top));
    const anchorBottom = Math.max(...lines.map((rect) => rect.bottom));
    const node = activeAnchor?.endContainer;
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const column =
      element?.closest('.document-tekst, .md') ??
      content.querySelector('.document-tekst, .md') ??
      content;
    const columnRect = column.getBoundingClientRect();
    const titleEnd =
      node && title.contains(node) ? Math.max(...lines.map((rect) => rect.right)) : 0;
    const markerRail = hasBodyMarkers || (desktopLayout.matches && !contentsInSidebar) ? 64 : 16;
    const marginLeft = Math.max(sidebar.left, columnRect.right + markerRail, titleEnd + 16);
    const gap = 10;

    active.style.maxWidth = Math.max(0, viewport.right - viewport.left) + 'px';
    const width = active.offsetWidth;
    const inMargin = marginLeft >= viewport.left && marginLeft + width <= viewport.right;
    active.dataset.passagePlacement = inMargin ? 'margin' : 'overlay';
    const naturalHeight = active.scrollHeight + active.offsetHeight - active.clientHeight;
    // The keyboard can shrink the visual viewport without changing the layout viewport.
    const compactComposer =
      !inMargin && active === composer && quote.readOnly && viewport.height <= 480;
    let maxHeight = Math.max(
      0,
      Math.min(
        viewport.bottom - viewport.top,
        viewport.height * (compactComposer ? 1 : inMargin ? 0.8 : 0.64),
      ),
    );
    let y = anchorTop;
    if (!inMargin) {
      const below = viewport.bottom - (anchorBottom + gap);
      const above = anchorTop - gap - viewport.top;
      const height = Math.min(naturalHeight, maxHeight);
      const room = Math.max(above, below);
      if (below >= height) y = anchorBottom + gap;
      else if (above >= height) y = anchorTop - gap - height;
      else if (!compactComposer && room >= viewport.height * 0.4) {
        maxHeight = room;
        y = below >= above ? anchorBottom + gap : anchorTop - gap - maxHeight;
      }
    }

    const x = inMargin ? marginLeft : clamp(columnRect.left, viewport.left, viewport.right - width);
    active.style.maxHeight = maxHeight + 'px';
    active.style.left = x + 'px';
    active.style.top =
      clamp(y, viewport.top, viewport.bottom - Math.min(naturalHeight, maxHeight)) + 'px';
    const headerHeight = active.firstElementChild.offsetHeight;
    const scrollHeader = maxHeight < headerHeight + 112;
    active.toggleAttribute('data-passage-scrollkop', scrollHeader);
    active.style.scrollPaddingTop = (scrollHeader ? 8 : headerHeight + 8) + 'px';
    const focused = document.activeElement;
    if (event?.type === 'resize' && active.contains(focused)) revealPanelFocus(active, focused);
  }

  const panelSize = new ResizeObserver(() => positionPanel());
  panelSize.observe(content);
  document.addEventListener('scroll', positionPanel, { capture: true, passive: true });
  content.addEventListener('toggle', positionPanel, true);
  window.addEventListener('resize', positionPanel);
  window.visualViewport?.addEventListener('resize', positionPanel);
  window.visualViewport?.addEventListener('scroll', positionPanel);

  function close(restoreFocus) {
    if (!active) return;
    panelSize.unobserve(active);
    active.hidden = true;
    active.querySelector('[data-reactie-doel]')?.removeAttribute('data-reactie-doel');
    active.dispatchEvent(new Event('passageclose'));
    setActivePassage();
    previousOpener?.removeAttribute('aria-current');
    if (restoreFocus) {
      const thread = markerThreads.get(previousOpener);
      const returnTo =
        thread && !previousOpener.getClientRects().length
          ? threadOpener(threadSlots.has(active) ? active : thread)
          : previousOpener;
      focus(returnTo, true);
    }
    active = undefined;
    activeAnchor = undefined;
    previousOpener = undefined;
  }

  function addClose(panel) {
    const heading = panel.querySelector('h3');
    const header = document.createElement('header');
    header.className = 'passage-kop';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'knop knop-stil passage-sluiten';
    button.textContent = section.dataset.closeLabel;
    heading.before(header);
    header.append(heading, button);
    button.addEventListener('click', () => dismiss());
  }

  function hashTarget(hash) {
    if (/^#(?:passage|passagereactie|concept)-\d+$/.test(hash))
      return document.getElementById(hash.slice(1));
  }

  function show(panel, slot, from, target, reveal = true, anchor) {
    close(false);
    const linked = hashTarget(location.hash);
    if (
      (linked?.closest('[data-passage-panel]') && !panel.contains(linked)) ||
      (location.hash === '#passage-aanmaken' && panel !== composer)
    ) {
      const url = new URL(location.href);
      url.hash = '';
      history.replaceState(null, '', url);
    }
    active = panel;
    activeAnchor = anchor;
    previousOpener = from;
    from?.setAttribute('aria-current', 'location');
    if (panel.parentElement !== slot && slot) slot.append(panel);
    const floating = !!anchor || threads.includes(panel);
    panel.classList.toggle('passage-zwevend', floating);
    panel.hidden = false;
    // WebKit can lose :target when the panel moves from the list to the passage.
    if (target.id.startsWith('passagereactie-')) target.setAttribute('data-reactie-doel', '');
    if (!floating) {
      delete panel.dataset.passagePlacement;
      panel.removeAttribute('data-passage-scrollkop');
      for (const property of ['max-width', 'max-height', 'left', 'top', 'scroll-padding-top']) {
        panel.style.removeProperty(property);
      }
      focus(target, reveal);
      return;
    }
    setActivePassage(anchor);
    if (reveal && anchor) revealAnchor(anchor);
    positionPanel();
    panelSize.observe(panel);
    panel.scrollTop = 0;
    focus(target);
    revealPanelFocus(panel, target);
  }

  function dismiss(restoreFocus = true) {
    if (location.hash === '#' + active?.id || active?.contains(hashTarget(location.hash))) {
      const url = new URL(location.href);
      url.hash = '';
      history.replaceState(null, '', url);
    }
    close(restoreFocus);
  }

  for (const panel of panels) {
    panel.hidden = true;
    addClose(panel);
  }
  for (const panel of threads) {
    const range = findQuote(
      sources,
      normalize(panel.querySelector('blockquote').textContent),
      panel.dataset,
    );
    const slot = slotFor(range && anchorBlock(range.endContainer));
    for (const item of [panel, scopedLink(panel)]) {
      item.querySelector('[data-passage-warning]').hidden = !!slot;
      if (slot) item.querySelector('[data-passage-heading]').textContent = headingFor(range);
    }
    if (!slot) continue;
    if (panel.dataset.state === 'gearchiveerd') {
      threadSlots.set(panel, { slot, range, segments: [] });
      continue;
    }
    const segments = textRanges(range);
    for (const segment of segments) savedHighlights?.add(segment);
    threadSlots.set(panel, { slot, range, segments });
  }
  document.querySelector('main').classList.add('met-passagegesprekken');

  function threadOpener(panel) {
    const marker = threadSlots.get(panel)?.link;
    return marker?.getClientRects().length ? marker : scopedLink(panel);
  }

  function openThread(panel, from, reveal = true, target) {
    const place = threadSlots.get(panel);
    if (place) revealQuote(place.range);
    if (panel.dataset.state === 'gearchiveerd') archived.open = true;
    const reply = target?.id.startsWith('passagereactie-') ? target : undefined;
    const concept = target?.matches('.concept')
      ? target
      : panel.querySelector('.concept:has(.fout)');
    if (concept) concept.tabIndex = -1;
    show(
      panel,
      place?.slot || section,
      from || threadOpener(panel),
      reply ?? concept ?? panel.querySelector('h3'),
      reveal,
      place?.range,
    );
  }

  const choices = document.createElement('section');
  choices.id = 'passage-keuze';
  choices.className = 'passage';
  choices.setAttribute('aria-labelledby', 'passage-keuze-kop');
  const choiceHeading = document.createElement('h3');
  choiceHeading.id = 'passage-keuze-kop';
  choiceHeading.tabIndex = -1;
  choiceHeading.textContent = section.dataset.choicesLabel;
  const choicesList = document.createElement('ul');
  choicesList.className = 'lijst';
  choices.append(choiceHeading, choicesList);
  addClose(choices);

  function chooseThread(matches, slot, from, reveal, range) {
    choicesList.replaceChildren(
      ...matches.map((panel) => {
        const item = document.createElement('li');
        const link = scopedLink(panel).cloneNode(true);
        // The chooser only contains conversations at a verified location.
        link.querySelector('[data-passage-warning]').remove();
        item.append(link);
        return item;
      }),
    );
    show(choices, slot || section, from, choiceHeading, reveal, range);
  }

  const markers = [...threadSlots]
    .filter(([, place]) => place.segments.length)
    .sort(([, a], [, b]) => a.range.compareBoundaryPoints(Range.START_TO_START, b.range))
    .map(([panel, place]) => {
      const holder = document.createElement('div');
      holder.className = 'passage-markers';
      holder.hidden = true;
      place.slot.append(holder);
      const link = inlineLink(holder, panel);
      const counter = document.createElement('button');
      counter.type = 'button';
      counter.className = 'passage-verwijzing passage-teller';
      counter.setAttribute('aria-controls', choices.id);
      holder.append(counter);
      const marker = { panel, place, holder, link, counter, group: [] };
      counter.addEventListener('click', () => {
        chooseThread(marker.group, place.slot, counter, true, place.range);
        setActivePassage();
      });
      markerThreads.set(link, panel);
      markerThreads.set(counter, panel);
      return marker;
    });
  const hasBodyMarkers = markers.some(({ holder }) => content.contains(holder));

  function positionMarkers() {
    const focused = document.activeElement;
    const placements = [];
    for (const marker of markers) {
      const { range, segments, slot } = marker.place;
      const rect = anchorRects(segments[0])[0];
      marker.place.link = undefined;
      marker.group = [marker.panel];
      if (!rect) continue;
      const element = range.startContainer.parentElement;
      const column = title.contains(element)
        ? title
        : element.closest('.document-tekst, .md') || content;
      const titlePadding = column === title ? parseFloat(getComputedStyle(title).paddingRight) : 0;
      placements.push({
        marker,
        origin: slot.getBoundingClientRect(),
        left: column.getBoundingClientRect().right - titlePadding + 4,
        top: rect.top + (rect.height - markerHeight) / 2,
      });
    }
    // Share a touch target where two citation balloons would overlap.
    const placed = new Set();
    let previous;
    for (const position of placements.sort((a, b) => a.top - b.top)) {
      const { marker, origin, left, top } = position;
      if (previous && top < previous.top + markerHeight) {
        previous.marker.group.push(marker.panel);
        continue;
      }
      marker.holder.style.left = left - origin.left + 'px';
      marker.holder.style.top = top - origin.top + 'px';
      placed.add(marker);
      previous = position;
    }
    for (const marker of markers) {
      marker.holder.hidden = !placed.has(marker);
      if (marker.holder.hidden) continue;
      const shared = marker.group.length > 1;
      marker.link.hidden = shared;
      marker.counter.hidden = !shared;
      if (shared) {
        marker.counter.textContent = marker.group.length;
        marker.counter.setAttribute(
          'aria-label',
          `${marker.group.length} · ${section.dataset.linkLabel}`,
        );
      }
      for (const panel of marker.group)
        threadSlots.get(panel).link = shared ? marker.counter : marker.link;
    }
    const thread = markerThreads.get(focused);
    if (thread && !focused.getClientRects().length) focus(threadOpener(thread), true);
  }

  if (markers.length) {
    positionMarkers();
    const markerLayout = new ResizeObserver(positionMarkers);
    markerLayout.observe(content);
    markerLayout.observe(title);
    window.addEventListener('resize', positionMarkers);
    content.addEventListener('toggle', positionMarkers, true);
    document.fonts.ready.then(positionMarkers);
  }

  if (composer) {
    const form = quote.form;
    const quoteLabel = quote.labels[0];
    const quotePreview = form.querySelector('.passage-citaat-weergave');
    const response = message.querySelector('textarea');
    const drafts = new Map();
    const draftKey = () =>
      JSON.stringify([normalize(quote.value), form.elements.voor.value, form.elements.na.value]);
    let activeDraft = quote.value ? draftKey() : undefined;
    const lookup = document.createElement('button');
    lookup.type = 'button';
    lookup.className = 'knop';
    lookup.textContent = section.dataset.lookupLabel;
    quote.after(lookup);
    function showComposer(slot, from, composing, reveal = true, failed = false, anchor) {
      message.hidden = !composing && !failed;
      lookup.hidden = composing;
      quote.readOnly = composing;
      quote.hidden = quoteLabel.hidden = composing;
      quotePreview.textContent = composing ? quote.value : '';
      quotePreview.hidden = !composing;
      composer.querySelector('[data-passage-instruction]').hidden = composing;
      // Keep native required validation for the search step, even with no message field yet.
      response.required = composing || failed;
      show(composer, slot || section, from, composing ? response : quote, reveal, anchor);
    }

    function lookupQuote(value, from, selectedRange) {
      const text = normalize(value);
      quote.value = text;
      const selection = selectedRange || findQuote(sources, text);
      const location = selection && selectedQuote(sources, text, selection);
      const range = location?.range || selection;
      const matches = threads.filter(
        (panel) =>
          panel.dataset.state !== 'gearchiveerd' &&
          sameStart(threadSlots.get(panel)?.range, range) &&
          normalize(panel.querySelector('blockquote').textContent) === text,
      );
      if (range) revealQuote(range);
      const slot = slotFor(range && anchorBlock(range.endContainer));
      const reveal = from !== selectionButton;
      const existing = matches.length === 1 && threadSlots.get(matches[0]);
      const returnLink =
        from === selectionButton
          ? (existing?.slot === slot && existing.link) ||
            (slot && inlineLink(slot, composer, text, range)) ||
            opener
          : from;
      if (matches.length === 1) {
        openThread(matches[0], returnLink, reveal);
      } else if (matches.length > 1) {
        chooseThread(matches, slot, returnLink, reveal, range);
      } else {
        // A version conflict returns the draft with an empty citation. Adopt the
        // first new citation for which the reader can start a conversation.
        form.elements.voor.value = location?.before || '';
        form.elements.na.value = location?.after || '';
        const key = draftKey();
        if (activeDraft && activeDraft !== key) {
          drafts.set(activeDraft, draftEditor.getDraft());
          draftEditor.setDraft(drafts.get(key));
        }
        activeDraft = key;
        showComposer(slot, returnLink, true, reveal, false, range);
      }
    }

    function submitLookup() {
      if (!quote.reportValidity()) return;
      lookupQuote(quote.value, previousOpener || opener);
    }
    lookup.addEventListener('click', submitLookup);
    form.addEventListener('submit', (event) => {
      if (lookup.hidden) return;
      event.preventDefault();
      submitLookup();
    });
    quote.addEventListener('keydown', (event) => {
      if (!lookup.hidden && event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        submitLookup();
      }
    });

    document.addEventListener('click', (event) => {
      const link = event.target.closest('a[href="#passage-aanmaken"]');
      if (!link || modifiedClick(event)) return;
      event.preventDefault();
      const slot = link.closest('.passage-plek');
      if (link.dataset.quote) lookupQuote(link.dataset.quote, link, markerRanges.get(link));
      else showComposer(slot, link, false);
    });

    selectionButton.addEventListener('pointerdown', (event) => {
      pointerOnAction = true;
      if (event.pointerType === 'mouse') event.preventDefault();
    });
    window.addEventListener('pointerup', (event) => {
      if (pointerOnAction && !toolbar.contains(event.target)) {
        pointerOnAction = false;
        refreshSelection();
      }
    });
    window.addEventListener('pointercancel', () => {
      pointerOnAction = false;
      refreshSelection();
    });

    function clearSelectionAction() {
      copiedRange = undefined;
      toolbar.hidden = true;
      selectionButton.disabled = true;
    }

    function refreshSelection() {
      const selection = document.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) {
        if (!pointerOnAction && document.activeElement !== selectionButton) {
          dismissedRange = undefined;
          clearSelectionAction();
        }
        return;
      }
      const range = selection.getRangeAt(0);
      if (
        dismissedRange &&
        range.compareBoundaryPoints(Range.START_TO_START, dismissedRange) === 0 &&
        range.compareBoundaryPoints(Range.END_TO_END, dismissedRange) === 0
      )
        return;
      dismissedRange = undefined;
      if (!quoteable(range, title, content)) {
        clearSelectionAction();
        return;
      }
      copiedRange = range.cloneRange();
      positionSelection();
    }

    function positionSelection() {
      if (!copiedRange) return;
      const rects = [...copiedRange.getClientRects()].filter((rect) => rect.width && rect.height);
      const viewport = window.visualViewport;
      const left = (viewport?.offsetLeft || 0) + 6;
      const top = (viewport?.offsetTop || 0) + 6;
      const right = left + (viewport?.width || innerWidth) - 12;
      const bottom = top + (viewport?.height || innerHeight) - 12;
      const visible = rects.filter(
        (r) => r.right > left && r.left < right && r.bottom > top && r.top < bottom,
      );
      toolbar.style.maxWidth = Math.max(0, right - left) + 'px';
      toolbar.hidden = false;
      selectionButton.disabled = false;
      const { width, height } = toolbar.getBoundingClientRect();
      const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
      const candidates = visible.flatMap((r) => [
        [clamp(r.right - width, left, right - width), r.bottom + 8],
        [clamp(r.right - width, left, right - width), r.top - height - 8],
        [r.right + 8, clamp(r.top, top, bottom - height)],
        [r.left - width - 8, clamp(r.top, top, bottom - height)],
      ]);
      const position = candidates.find(
        ([x, y]) =>
          x >= left &&
          y >= top &&
          x + width <= right &&
          y + height <= bottom &&
          !rects.some(
            (r) => x < r.right && x + width > r.left && y < r.bottom && y + height > r.top,
          ),
      );
      if (position) {
        const [x, y] = position;
        toolbar.style.left = x + 'px';
        toolbar.style.top = y + 'px';
      } else {
        toolbar.hidden = true;
      }
    }

    document.addEventListener('selectionchange', refreshSelection);
    document.addEventListener('scroll', positionSelection, true);
    window.addEventListener('resize', positionSelection);
    window.visualViewport?.addEventListener('resize', positionSelection);
    window.visualViewport?.addEventListener('scroll', positionSelection);
    selectionButton.addEventListener('blur', refreshSelection);
    document.addEventListener('pointerdown', (event) => {
      if (toolbar.contains(event.target)) return;
      pointerOnAction = false;
      dismissedRange = undefined;
      if (document.getSelection()?.isCollapsed) clearSelectionAction();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !toolbar.hidden) {
        dismissedRange = copiedRange;
        const wasFocused = document.activeElement === selectionButton;
        clearSelectionAction();
        if (wasFocused) focus(opener);
      }
    });

    selectionButton.addEventListener('click', () => {
      pointerOnAction = false;
      if (!copiedRange) return;
      const current = document.getSelection();
      const liveRange = current?.isCollapsed === false && current.getRangeAt(0);
      const selected = liveRange && quoteable(liveRange, title, content) ? liveRange : copiedRange;
      const text = normalize(readQuote(selected.cloneContents()));
      const segments = textRanges(selected);
      const range = document.createRange();
      if (segments.length) {
        const first = segments[0];
        const last = segments.at(-1);
        range.setStart(first.startContainer, first.startOffset);
        range.setEnd(last.endContainer, last.endOffset);
      }
      document.getSelection()?.removeAllRanges();
      clearSelectionAction();
      lookupQuote(text, selectionButton, segments.length ? range : undefined);
    });

    if (composer.hasAttribute('data-passage-error')) {
      const citation = normalize(quote.value);
      const range = findQuote(sources, citation);
      if (range) revealQuote(range);
      const slot = slotFor(range && anchorBlock(range.endContainer));
      showComposer(
        slot,
        (slot && inlineLink(slot, composer, citation, range)) || opener,
        !!citation,
        true,
        true,
        range,
      );
    } else if (location.hash === '#' + composer.id) {
      showComposer(undefined, opener, false);
    }
  }

  function openHash() {
    const target = hashTarget(location.hash);
    const panel = target?.closest('[data-passage-panel]');
    if (panel) openThread(panel, undefined, true, target);
    else
      close(!location.hash || (location.hash === '#passages' && section.contains(previousOpener)));
  }

  let hadSelection = false;
  document.addEventListener('pointerdown', () => {
    hadSelection = document.getSelection()?.isCollapsed === false;
  });
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (
      !savedHighlights ||
      event.defaultPrevented ||
      modifiedClick(event) ||
      hadSelection ||
      document.getSelection()?.isCollapsed === false ||
      !(title.contains(target) || content.contains(target)) ||
      target.closest('a, button, input, textarea, select, summary, ' + excluded)
    )
      return;
    const matches = [...threadSlots].filter(([, place]) =>
      place.segments.some((range) => citationHit(range, event)),
    );
    if (!matches.length) return;
    event.preventDefault();
    const [panel, { slot, range, link }] = matches[0];
    if (matches.length > 1) {
      chooseThread(
        matches.map(([thread]) => thread),
        slot,
        link,
        true,
        range,
      );
    } else {
      const url = scopedLink(panel).href;
      if (url !== location.href) history.pushState(null, '', url);
      openThread(panel, link);
    }
  });
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (
      !link ||
      event.defaultPrevented ||
      modifiedClick(event) ||
      link.hasAttribute('download') ||
      (link.target && link.target.toLowerCase() !== '_self')
    )
      return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname) return;
    // Archive links also work without JavaScript. Here the archive is already
    // available, so opening it should not reload and discard pending edits.
    if (
      url.search !== location.search &&
      !(url.search === '?archief=1' && archived?.contains(link))
    )
      return;
    const target = hashTarget(url.hash);
    const panel = target?.closest('[data-passage-panel]');
    if (!panel) return;
    event.preventDefault();
    if (url.href !== location.href) history.pushState(null, '', url);
    openThread(panel, active?.contains(link) ? undefined : link, true, target);
  });
  document.addEventListener('click', (event) => {
    if (
      active?.dataset.passagePlacement !== 'overlay' ||
      event.defaultPrevented ||
      modifiedClick(event) ||
      document.getSelection()?.isCollapsed === false
    )
      return;
    const target = event.target;
    if (
      (title.contains(target) || content.contains(target)) &&
      !active.contains(target) &&
      !target.closest('a, button, input, textarea, select, summary, ' + excluded)
    ) {
      dismiss(false);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && active?.contains(event.target)) {
      event.preventDefault();
      dismiss();
    }
  });
  window.addEventListener('hashchange', openHash);
  const failedThread = threads.find((panel) => panel.hasAttribute('data-passage-error'));
  if (failedThread) openThread(failedThread);
  else if (location.hash && location.hash !== '#passage-aanmaken') {
    // Let the browser finish its initial fragment navigation before focusing the heading.
    window.addEventListener('load', () => requestAnimationFrame(openHash), { once: true });
  }
}

function modifiedClick(event) {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
}

const excluded =
  '.blok, [data-passage-grens], .document-inhoud, .document-zijkolom, .grafiek-waarde strong, .document-grafiek meter, [data-passage-skip]';
const blockSpace =
  'address, blockquote, br, caption, dd, div, dl, dt, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, table, tbody, td, th, thead, tr, ul, summary, aside, details';

function revealQuote(range) {
  for (const node of [range.startContainer, range.endContainer]) {
    for (let element = node.parentElement; element; element = element.parentElement) {
      if (element.matches('details.document-details')) element.open = true;
    }
  }
}

function quoteSources(title, content) {
  const groups = [];
  let group;
  function split() {
    group = { text: '', parts: [] };
    groups.push(group);
  }
  function append(text, node) {
    const collapsed = text.replace(/\s+/gu, ' ');
    const offset = group.text.endsWith(' ') && collapsed.startsWith(' ') ? 1 : 0;
    const part = collapsed.slice(offset);
    const start = group.text.length;
    if (part && node) group.parts.push({ start, end: start + part.length, node, offset });
    group.text += part;
  }
  split();
  walkQuote(title, append, split);
  for (const field of content.children) {
    if (!field.matches('.md')) continue;
    split();
    walkQuote(field, append, split);
  }
  return groups;
}

function readQuote(node) {
  let quote = '';
  walkQuote(
    node,
    (text) => {
      quote += text;
    },
    () => {},
  );
  return quote;
}

function walkQuote(node, append, split) {
  if (node.nodeType === Node.TEXT_NODE) {
    append(node.nodeValue, node);
    return;
  }
  if (node.matches?.(excluded)) {
    if (node.matches('.blok, [data-passage-grens]')) split();
    return;
  }
  if (node.matches?.('.document-grafiek')) {
    for (const part of node.querySelectorAll('figcaption, .grafiek-waarde > span')) {
      split();
      walkQuote(part, append, split);
    }
    split();
    return;
  }
  const boundary = node.matches?.(blockSpace);
  if (boundary) append(' ');
  for (const child of node.childNodes) walkQuote(child, append, split);
  if (boundary) append(' ');
}

function quoteable(range, title, content) {
  const node = range.commonAncestorContainer;
  return (
    (title.contains(node) || content.contains(node)) &&
    ![...content.querySelectorAll(excluded)].some((element) => {
      if (!element.closest('.passage-plek')) return range.intersectsNode(element);
      return element.contains(range.startContainer) || element.contains(range.endContainer);
    }) &&
    !!normalize(readQuote(range.cloneContents()))
  );
}

function sameStart(first, second) {
  return first && second && first.compareBoundaryPoints(Range.START_TO_START, second) === 0;
}

function quoteAt(source, start, quote) {
  const end = start + quote.length;
  const first = source.parts.find((part) => part.end > start);
  const last = source.parts.findLast((part) => part.start < end);
  const range = document.createRange();
  range.setStart(first.node, originalOffset(first, start));
  range.setEnd(last.node, originalOffset(last, end));
  // Match the server's normalized context, without splitting a surrogate pair.
  const before = source.text
    .slice(Math.max(0, start - 81), start)
    .trimEnd()
    .slice(-80)
    .replace(/^[\uDC00-\uDFFF]/u, '')
    .trimStart();
  const after = source.text
    .slice(end, end + 81)
    .trimStart()
    .slice(0, 80)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd();
  return { range, before, after };
}

function selectedQuote(sources, quote, selection) {
  // A native selection may include leading spaces or begin on the edge of a block.
  for (const segment of textRanges(selection)) {
    const leading = segment.toString().search(/\S/u);
    if (leading < 0) continue;
    for (const source of sources) {
      const part = source.parts.find((part) => part.node === segment.startContainer);
      if (!part) continue;
      const prefix = part.node.data.slice(0, segment.startOffset + leading).replace(/\s+/gu, ' ');
      const start = part.start + prefix.length - part.offset;
      if (source.text.startsWith(quote, start)) return quoteAt(source, start, quote);
    }
    return;
  }
}

function findQuote(sources, quote, saved) {
  if (!quote) return;
  const position = saved ? Number(saved.position) : 1;
  if (!position) return;
  let count = 0;
  let match;
  for (const source of sources) {
    let start = source.text.indexOf(quote);
    while (start !== -1) {
      if (++count === position) match = quoteAt(source, start, quote);
      start = source.text.indexOf(quote, start + 1);
    }
  }
  if (!match || count !== (saved ? Number(saved.count) : 1)) return;
  // Never apply an occurrence number to differently rendered text.
  if (saved && (match.before !== saved.before || match.after !== saved.after)) return;
  return match.range;
}

function originalOffset(part, position) {
  const offset = position - part.start + part.offset;
  let extra = 0;
  for (const match of part.node.data.matchAll(/\s+/gu)) {
    if (match.index - extra >= offset) break;
    extra += match[0].length - 1;
  }
  return offset + extra;
}

// Text-only ranges leave controls untouched and never treat whole element boxes as citations.
function textRanges(range) {
  const ranges = [];
  walkQuote(
    range.commonAncestorContainer,
    (text, node) => {
      if (!node || !range.intersectsNode(node)) return;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : text.length;
      if (start === end) return;
      const part = document.createRange();
      part.setStart(node, start);
      part.setEnd(node, end);
      ranges.push(part);
    },
    () => {},
  );
  return ranges;
}

function citationHit(range, event) {
  if (!event.target.contains(range.startContainer)) return false;
  return [...range.getClientRects()].some(
    ({ left, top, right, bottom }) =>
      event.clientX >= left &&
      event.clientX < right &&
      event.clientY >= top &&
      event.clientY < bottom,
  );
}

// A textarea keeps native editing and selection. Its transparent copy draws marked spans
// and measures the insertion point using the same wrapping, padding and scroll position.
function mentionMirror(text) {
  const surface = document.createElement('div');
  surface.className = 'mention-surface';
  text.before(surface);
  const mirror = document.createElement('div');
  mirror.className = 'mention-mirror';
  mirror.setAttribute('aria-hidden', 'true');
  const content = document.createElement('div');
  mirror.append(content);
  surface.append(text, mirror);

  function size() {
    const style = getComputedStyle(text);
    Object.assign(mirror.style, {
      top: text.clientTop + 'px',
      left: text.clientLeft + 'px',
      width: text.clientWidth + 'px',
      height: text.clientHeight + 'px',
    });
    Object.assign(content.style, {
      padding: style.padding,
      font: style.font,
      letterSpacing: style.letterSpacing,
      tabSize: style.tabSize,
      whiteSpace: 'pre-wrap',
      overflowWrap: 'break-word',
    });
  }

  return {
    size,
    scroll() {
      mirror.scrollTop = text.scrollTop;
      mirror.scrollLeft = text.scrollLeft;
    },
    render(positions) {
      let end = 0;
      const parts = [];
      for (const position of positions) {
        parts.push(text.value.slice(end, position.start));
        const mark = document.createElement('mark');
        mark.textContent = text.value.slice(position.start, position.end);
        parts.push(mark);
        end = position.end;
      }
      content.replaceChildren(...parts, text.value.slice(end) + '\u200b');
      this.scroll();
    },
    caret(offset) {
      const nodes = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (offset >= node.length) {
          offset -= node.length;
          continue;
        }
        const range = document.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        return range.getBoundingClientRect();
      }
    },
  };
}

function enhanceMentions(form, url, members) {
  const text = form.querySelector('[data-mention-text]');
  const suggestions = form.querySelector('[data-mention-suggestions]');
  const selected = form.querySelector('[data-mention-selected]');
  const status = form.querySelector('[data-mention-status]');
  // A comment form under a task (SAM-58) stands on its own: no panel that opens and closes.
  const panel = form.closest('[data-passage-panel]') ?? form;
  const metadata = form.elements.vermeldingposities || document.createElement('input');
  if (!metadata.parentElement) {
    metadata.type = 'hidden';
    metadata.name = 'vermeldingposities';
    form.append(metadata);
  }
  let positions = metadata.value ? JSON.parse(metadata.value) : [];
  const personIds = () =>
    new Set(positions.filter(({ id }) => id !== undefined).map(({ id }) => String(id)));
  const tracked = personIds();
  const mirror = mentionMirror(text);
  for (const label of selected.querySelectorAll('label')) {
    if (tracked.has(label.querySelector('input').value)) label.remove();
  }
  let value = text.value;
  let before;
  let timer;
  let request;
  let current;
  let candidates = [];
  let activeIndex = -1;
  let composing = false;

  form.querySelector('[data-mention-hint]').hidden = false;
  text.setAttribute('aria-controls', suggestions.id);

  function syncFields() {
    for (const field of selected.querySelectorAll('[data-mention-id]')) field.remove();
    const ids = personIds();
    for (const choice of selected.querySelectorAll('input:checked')) ids.delete(choice.value);
    for (const id of ids) {
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = 'vermeldingen';
      field.value = id;
      field.dataset.mentionId = '';
      selected.append(field);
    }
    metadata.value = JSON.stringify(positions);
    mirror.render(positions);
  }

  function updatePositions(start, end, size) {
    const delta = size - (end - start);
    positions = positions.flatMap((position) => {
      if (position.end <= start) return [position];
      if (position.start >= end)
        return [{ ...position, start: position.start + delta, end: position.end + delta }];
      return [];
    });
    syncFields();
  }

  function trackEdit(event) {
    const next = text.value;
    if (value !== next) {
      // Textarea edits are contiguous. Bound the common prefix and suffix by the edit
      // selection so that repeated names retain the identity at the untouched location.
      let start = 0;
      const limit = Math.min(before?.start ?? value.length, text.selectionStart);
      while (start < limit && start < value.length && value[start] === next[start]) start++;
      let suffix = 0;
      const oldSuffix = value.length - (before?.end ?? 0);
      const newSuffix = next.length - text.selectionEnd;
      while (
        suffix < oldSuffix &&
        suffix < newSuffix &&
        suffix < value.length - start &&
        suffix < next.length - start &&
        value[value.length - suffix - 1] === next[next.length - suffix - 1]
      )
        suffix++;
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        positions = [];
        syncFields();
      } else {
        updatePositions(start, value.length - suffix, next.length - suffix - start);
      }
      value = next;
    } else if (before && before.start !== before.end) {
      updatePositions(before.start, before.end, before.end - before.start);
    }
    before = undefined;
  }

  function closeSuggestions() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
    current = undefined;
    candidates = [];
    activeIndex = -1;
    if (!suggestions.hidden) {
      suggestions.hidePopover?.();
      document.removeEventListener('scroll', placeSuggestions, true);
      window.visualViewport?.removeEventListener('resize', placeSuggestions);
      window.visualViewport?.removeEventListener('scroll', placeSuggestions);
    }
    suggestions.replaceChildren();
    suggestions.hidden = true;
    text.removeAttribute('aria-activedescendant');
    status.textContent = '';
  }

  function queryAtCursor() {
    if (composing || panel.hidden || text.selectionStart !== text.selectionEnd) return;
    const end = text.selectionStart;
    const match = /(?:^|[^\p{L}\p{N}_@])@([^@\r\n]{0,80})$/u.exec(text.value.slice(0, end));
    if (!match) return;
    const start = end - match[1].length - 1;
    if (positions.some((position) => position.start < end && position.end > start)) return;
    return { query: match[1], start, end, value: text.value };
  }

  function stillCurrent(needle) {
    return (
      current === needle &&
      document.activeElement === text &&
      !panel.hidden &&
      text.value === needle.value &&
      text.selectionStart === needle.end &&
      text.selectionEnd === needle.end &&
      !composing
    );
  }

  function choose(candidate, needle) {
    if (!stillCurrent(needle)) return;
    const tag = '@' + candidate.naam;
    text.setRangeText(tag, needle.start, needle.end, 'end');
    updatePositions(needle.start, needle.end, tag.length);
    const target = candidate.href ? { href: candidate.href } : { id: candidate.id };
    positions.push({ ...target, start: needle.start, end: needle.start + tag.length });
    positions.sort((first, second) => first.start - second.start);
    value = text.value;
    before = undefined;
    syncFields();
    closeSuggestions();
  }

  function setActive(index) {
    activeIndex = index;
    const options = suggestions.querySelectorAll('[role="option"]');
    options.forEach((option, i) => {
      option.setAttribute('aria-selected', String(i === index));
    });
    const option = options[index];
    text.setAttribute('aria-activedescendant', option.id);
    status.textContent = option.textContent;
    const bounds = suggestions.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.top < bounds.top) suggestions.scrollTop += row.top - bounds.top;
    if (row.bottom > bounds.bottom) suggestions.scrollTop += row.bottom - bounds.bottom;
  }

  function placeSuggestions() {
    if (suggestions.hidden) return;
    mirror.scroll();
    const caret = mirror.caret(text.selectionEnd);
    if (!caret) return;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = Math.min(document.documentElement.clientWidth, viewport?.width ?? innerWidth);
    const height = viewport?.height ?? innerHeight;
    const gap = 6;
    const menuWidth = Math.min(width - 2 * gap, parseFloat(getComputedStyle(text).fontSize) * 24);
    const bottom = top + height;
    const field = text.getBoundingClientRect();
    const anchorTop = Math.max(top, field.top, Math.min(caret.top, field.bottom));
    const anchorBottom = Math.min(bottom, field.bottom, Math.max(caret.bottom, field.top));
    const below = bottom - anchorBottom - 2 * gap;
    const above = anchorTop - top - 2 * gap;
    const maxHeight = Math.min(256, Math.max(below, above, 0));
    Object.assign(suggestions.style, {
      width: menuWidth + 'px',
      maxHeight: maxHeight + 'px',
      left: Math.max(left + gap, Math.min(caret.left, left + width - menuWidth - gap)) + 'px',
    });
    const menuHeight = suggestions.offsetHeight;
    suggestions.style.top =
      (menuHeight > below && above > below ? anchorTop - menuHeight - gap : anchorBottom + gap) +
      'px';
  }

  function renderGroup(matches, label, name, needle) {
    if (!matches.length) return;
    const group = document.createElement('div');
    const heading = document.createElement('div');
    heading.id = `${suggestions.id}-${name}`;
    heading.className = 'hint mention-group-label';
    heading.textContent = label;
    group.className = 'mention-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', heading.id);
    group.append(heading);
    for (const candidate of matches) {
      const option = document.createElement('button');
      option.id = `${suggestions.id}-${candidates.length}`;
      candidates.push(candidate);
      option.type = 'button';
      option.tabIndex = -1;
      option.className = 'knop knop-stil';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = '@' + candidate.naam;
      if (candidate.href) {
        const type = document.createElement('small');
        type.textContent = candidate.href.startsWith('/t/')
          ? suggestions.dataset.taskLabel
          : suggestions.dataset.pageLabel;
        option.append(type);
      }
      option.addEventListener('pointerdown', (event) => event.preventDefault());
      option.addEventListener('mousedown', (event) => event.preventDefault());
      option.addEventListener('click', () => choose(candidate, needle));
      group.append(option);
    }
    suggestions.append(group);
  }

  function search() {
    if (current && stillCurrent(current)) return;
    closeSuggestions();
    const needle = queryAtCursor();
    if (!needle || document.activeElement !== text) return;
    current = needle;
    timer = setTimeout(async () => {
      request = new AbortController();
      const { signal } = request;
      try {
        const response = await fetch(
          url + '?' + new URLSearchParams({ q: needle.query, links: '1' }),
          {
            signal,
          },
        );
        if (!response.ok) return;
        const names = await response.json();
        if (signal.aborted || !stillCurrent(needle)) return;
        renderGroup(
          names.filter(({ id, href }) => !href && (!members || members.has(String(id)))),
          suggestions.dataset.peopleLabel,
          'people',
          needle,
        );
        renderGroup(
          names.filter(({ href }) => href),
          suggestions.dataset.linksLabel,
          'links',
          needle,
        );
        if (candidates.length) {
          suggestions.hidden = false;
          suggestions.showPopover?.();
          document.addEventListener('scroll', placeSuggestions, { capture: true, passive: true });
          window.visualViewport?.addEventListener('resize', placeSuggestions);
          window.visualViewport?.addEventListener('scroll', placeSuggestions);
          placeSuggestions();
        }
      } catch {
        // A failed suggestion request leaves ordinary typing and submission available.
      }
    }, 150);
  }

  syncFields();
  new ResizeObserver(() => {
    mirror.size();
    mirror.scroll();
    placeSuggestions();
  }).observe(text);
  text.addEventListener('scroll', () => mirror.scroll());
  panel.addEventListener('passageclose', closeSuggestions);
  text.addEventListener('beforeinput', () => {
    before = { start: text.selectionStart, end: text.selectionEnd };
  });
  text.addEventListener('input', (event) => {
    trackEdit(event);
    search();
  });
  text.addEventListener('compositionstart', () => {
    composing = true;
    closeSuggestions();
  });
  text.addEventListener('compositionend', () => {
    composing = false;
    search();
  });
  text.addEventListener('click', search);
  text.addEventListener('select', search);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === text && current && !stillCurrent(current)) search();
  });
  text.addEventListener('blur', closeSuggestions);
  selected.addEventListener('change', syncFields);
  form.addEventListener('submit', syncFields);
  text.addEventListener('keydown', (event) => {
    if (event.isComposing || composing) return;
    handleMentionKeys(event, {
      current,
      count: suggestions.hidden ? 0 : candidates.length,
      activeIndex: current && stillCurrent(current) ? activeIndex : -1,
      setActive,
      choose: (index) => {
        if (stillCurrent(current)) choose(candidates[index], current);
      },
      close: closeSuggestions,
    });
  });

  return {
    getDraft() {
      return { value: text.value, positions, choices: [...selected.querySelectorAll('label')] };
    },
    setDraft({ value: restored = '', positions: saved = [], choices = [] } = {}) {
      closeSuggestions();
      text.value = value = restored;
      positions = saved;
      before = undefined;
      selected.replaceChildren(...choices);
      syncFields();
    },
  };
}

for (const label of document.querySelectorAll('[data-legacy-mention]')) {
  const group = label.parentElement;
  const body = group.previousElementSibling;
  const nodes = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const name = label.textContent;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (node.parentElement.closest('a, code, strong')) continue;
    const start = node.data.indexOf(name);
    if (
      start < 0 ||
      /[\p{L}\p{N}_]/u.test(node.data.slice(start + name.length, start + name.length + 1))
    )
      continue;
    const match = node.splitText(start);
    match.splitText(name.length);
    match.replaceWith(label);
    delete label.dataset.legacyMention;
    if (!group.childElementCount) group.remove();
    break;
  }
}

const section = document.querySelector('#passages');

if (section) {
  const members = new Set(section.dataset.projectLeden.split(','));
  let draftEditor;
  for (const form of section.ownerDocument.querySelectorAll('[data-mention-editor]')) {
    if (form.dataset.mentionUrl) continue;
    const editor = enhanceMentions(form, section.dataset.mentionUrl, members);
    if (form.elements.citaat) draftEditor = editor;
  }
  enhancePassages(section, draftEditor);
}

// A comment under a task (SAM-58): the form names its own search route, and the server only
// offers people who see the task.
for (const form of document.querySelectorAll('form[data-mention-editor][data-mention-url]'))
  enhanceMentions(form, form.dataset.mentionUrl, null);
