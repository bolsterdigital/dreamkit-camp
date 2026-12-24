// A suggestion list keeps the caret in the field while the arrow keys select a row.
function handleMentionKeys(event, { current, count, activeIndex, setActive, choose, close }) {
  if (event.isComposing) return;
  if (event.key === 'Escape' && current) {
    event.preventDefault();
    close();
  } else if (
    count &&
    ['ArrowDown', 'ArrowUp'].includes(event.key) &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    event.preventDefault();
    const next =
      event.key === 'ArrowDown' ? activeIndex + 1 : activeIndex < 0 ? count - 1 : activeIndex - 1;
    setActive((next + count) % count);
  } else if (event.key === 'Enter' && activeIndex >= 0 && current) {
    event.preventDefault();
    choose(activeIndex);
  } else if (event.key === 'Tab') {
    close();
  }
}
