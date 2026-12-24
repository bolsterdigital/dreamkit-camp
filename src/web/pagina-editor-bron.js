// Read and write the visual editor’s parts without changing untouched Markdown.
function pageEditorSource(md) {
  function parse(value) {
    const lines = value.split('\n');
    const offsets = [0];
    for (const line of lines) offsets.push(offsets.at(-1) + line.length + 1);
    const result = [];
    let cursor = 0;
    const tokens = md.parse(value, {});
    for (const [position, token] of tokens.entries()) {
      if (token.level !== 0 || !token.map) continue;
      let [start, end] = token.map;
      let part;
      if (token.type === 'heading_open') {
        const body = tokens[position + 1].content;
        part = { kind: token.tag, body, oldBody: body };
      } else if (['bullet_list_open', 'ordered_list_open'].includes(token.type)) {
        part = parseList(tokens, position);
        if (!part) continue;
        // Markdown-it includes the separator after a list in its source map.
        // Keep it in the following writing field, even when the list is edited.
        while (end > start + 1 && !lines[end - 1].trim()) end--;
      } else if (token.type === 'blockquote_open') {
        const body = lines
          .slice(start, end)
          .map((line) => line.replace(/^ {0,3}> ?/, ''))
          .join('\n');
        if (!body.trim()) continue;
        part = { kind: 'quote', body, oldBody: body };
      } else if (token.type === 'fence') {
        const info = token.info.trim().split(/\s+/)[0];
        if (!['samen:kanttekening', 'samen:details', 'samen:afbeelding'].includes(info)) continue;
        const kind = info.slice('samen:'.length);
        const closing = /^ {0,3}(`{3,}|~{3,})[\t ]*$/.exec(lines[end - 1] ?? '')?.[1];
        if (end <= start + 1 || !closing?.startsWith(token.markup)) continue;
        if (kind === 'afbeelding') {
          part = parseImage(token.content);
          if (!part) continue;
        } else {
          const split = /\n[^\S\n]*\n/.exec(token.content);
          if (!split) continue;
          const header = token.content
            .slice(0, split.index)
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean);
          const match = header.length === 1 && /^titel:\s*(.*)$/.exec(header[0]);
          if (!match) continue;
          const title = match[1].trim();
          const body = token.content.slice(split.index + split[0].length).replace(/\n$/, '');
          if (!title || title.length > 160 || !body.trim()) continue;
          part = { kind, title, body, oldTitle: title, oldBody: body };
        }
      } else continue;
      const from = offsets[start];
      const to = offsets[end] - 1;
      result.push({ text: value.slice(cursor, from) });
      result.push({ ...part, original: value.slice(from, to) });
      cursor = to;
    }
    result.push({ text: value.slice(cursor) });
    return result;
  }

  function parseList(tokens, position) {
    const token = tokens[position];
    const items = [];
    let paragraphs = [];
    for (let i = position + 1; i < tokens.length; i++) {
      const child = tokens[i];
      if (child.level === 0) break;
      if (child.type === 'list_item_open' && child.level === 1) paragraphs = [];
      else if (child.type === 'inline' && child.level === 3) paragraphs.push(child.content);
      else if (child.type === 'list_item_close' && child.level === 1)
        items.push(paragraphs.join('\n\n'));
      else if (!['paragraph_open', 'paragraph_close'].includes(child.type) || child.level !== 2)
        return;
    }
    // Nested lists, fences and other block content stay available as Markdown.
    return {
      kind: token.tag,
      items,
      oldItems: items,
      start: Number(token.attrGet('start') ?? 1),
      marker: token.markup,
    };
  }

  function isHeading(part) {
    return /^h[1-6]$/.test(part.kind);
  }

  function parseImage(content) {
    const values = new Map();
    for (const line of content
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)) {
      const match = /^(bijlage|beschrijving|bijschrift):\s*(.*)$/.exec(line);
      if (!match || values.has(match[1])) return;
      values.set(match[1], match[2].trim());
    }
    const bijlage = values.get('bijlage');
    const beschrijving = values.get('beschrijving');
    const bijschrift = values.get('bijschrift') ?? '';
    if (!bijlage || !/^[1-9]\d{0,15}$/.test(bijlage) || !Number.isSafeInteger(Number(bijlage)))
      return;
    if (!beschrijving || beschrijving.length > 1000 || bijschrift.length > 500) return;
    if (values.has('bijschrift') && !bijschrift) return;
    return {
      kind: 'afbeelding',
      bijlage,
      beschrijving,
      bijschrift,
      oldImage: bijlage,
      oldDescription: beschrijving,
      oldCaption: bijschrift,
    };
  }

  function emptyCard(part) {
    if (part.items) return !part.original && part.items.every((item) => !item.trim());
    return part.kind !== 'afbeelding' && !part.original && !part.title?.trim() && !part.body.trim();
  }

  function cardSource(part) {
    if (part.items) {
      if (
        part.original !== undefined &&
        part.items.length === part.oldItems.length &&
        part.items.every((item, i) => item === part.oldItems[i])
      )
        return part.original;
      if (emptyCard(part)) return '';
      return part.items
        .map((item, i) => {
          const marker = part.kind === 'ol' ? `${part.start + i}${part.marker}` : part.marker;
          const continuation = ' '.repeat(marker.length + 1);
          return marker + ' ' + item.replace(/\n/g, '\n' + continuation);
        })
        .join('\n');
    }
    if (part.kind === 'afbeelding') {
      const { bijlage, beschrijving, bijschrift } = part;
      if (
        part.original !== undefined &&
        bijlage === part.oldImage &&
        beschrijving === part.oldDescription &&
        bijschrift === part.oldCaption
      )
        return part.original;
      const caption = bijschrift.trim() ? `\nbijschrift: ${bijschrift.trim()}` : '';
      return `\`\`\`samen:afbeelding\nbijlage: ${bijlage}\nbeschrijving: ${beschrijving.trim()}${caption}\n\`\`\``;
    }
    if (part.original !== undefined && part.title === part.oldTitle && part.body === part.oldBody)
      return part.original;
    if (emptyCard(part)) return '';
    if (isHeading(part))
      return '#'.repeat(Number(part.kind[1])) + ' ' + part.body.replace(/\n/g, ' ');
    if (part.kind === 'quote')
      return part.body
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    // A longer delimiter keeps pasted Markdown (including closing fences) inside the card.
    let length = 3;
    for (const run of part.body.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
    const fence = '`'.repeat(length);
    return `${fence}samen:${part.kind}\ntitel: ${part.title.trim()}\n\n${part.body}\n${fence}`;
  }

  function markdown(parts) {
    let value = '';
    let previous;
    for (const part of parts) {
      const card = !('text' in part);
      const chunk = card ? cardSource(part) : part.text;
      if (!chunk) continue;
      if (value) {
        value += cardBoundary(value, previous, part, chunk);
      }
      value += chunk;
      if (chunk.trim()) previous = part;
    }
    return value;
  }

  function cardBoundary(value, previous, part, chunk) {
    const gap =
      (part.kind || previous?.kind) && !value.endsWith('\n') && !chunk.startsWith('\n') ? '\n' : '';
    const flows = (block) => block.kind === 'quote' || block.items;
    const structure = (block) => flows(block) || isHeading(block);
    if (!previous || !chunk.trim() || !(structure(part) || structure(previous))) return gap;
    const trailing = value.match(/\n[\t \n]*$/)?.[0] ?? '';
    const leading = chunk.match(/^[\t \n]*\n/)?.[0] ?? '';
    const missing = Math.max(0, 2 - ((trailing + leading).match(/\n/g)?.length ?? 0));
    if (!missing) return gap;
    // New text blocks get their own paragraph; existing separators stay intact.
    if ((structure(part) && !part.original) || (structure(previous) && !previous.original))
      return '\n'.repeat(missing);
    if (flows(previous) && chunk.trim()) {
      const block = cardSource(previous);
      const token = md.parse(block + trailing + gap + chunk, {})[0];
      if (token?.map?.[1] > block.split('\n').length) return '\n'.repeat(missing);
    }
    return gap;
  }

  return { parse, markdown, emptyCard, isHeading };
}
