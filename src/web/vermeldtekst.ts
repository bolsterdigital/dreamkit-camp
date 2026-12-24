// Mentions and references in a comment: the positions the browser sends along, and the Markdown
// that is stored for them.

export type MentionPosition = { start: number; end: number } & (
  { id: number; href?: never } | { id?: never; href: string }
);

export function mentionPositions(raw: string | undefined, text: string, ids: number[]) {
  const positions: MentionPosition[] = [];
  if (!raw || raw.length > 200_000) return positions;
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return positions;
  }
  if (!Array.isArray(input)) return positions;
  let previousEnd = 0;
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const { id, href, start, end } = item;
    const link =
      typeof href === 'string' && href.length === 10 && /^\/[tb]\/[0-9a-f]{7}$/.test(href);
    if (
      (!link && !ids.includes(id)) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < previousEnd ||
      end <= start + 1 ||
      end > text.length ||
      text[start] !== '@' ||
      /[\r\n]/.test(text.slice(start, end))
    )
      continue;
    positions.push(link ? { href, start, end } : { id, start, end });
    previousEnd = end;
  }
  return positions;
}

const escapeMention = (text: string) => text.replace(/[!-/:-@\[-`{-~]/g, '\\$&');
export const personMention = (name: string) => `**@${escapeMention(name)}**`;

export function mentionMarkdown(text: string, positions: MentionPosition[]) {
  let end = 0;
  const parts = positions.map((position) => {
    const prefix = text.slice(end, position.start);
    end = position.end;
    const label = text.slice(position.start + 1, end);
    return (
      prefix +
      (position.href ? `[@${escapeMention(label)}](${position.href})` : personMention(label))
    );
  });
  return parts.join('') + text.slice(end);
}
