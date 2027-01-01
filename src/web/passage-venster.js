// What the reader can see of the page, for placing the conversation cards (passages.js).
// The bar stays in view above the text and covers what scrolls under it.
const barBottom = () => Math.max(0, document.querySelector('.kop').getBoundingClientRect().bottom);

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function viewportBounds() {
  const viewport = window.visualViewport;
  const x = viewport?.offsetLeft ?? 0;
  const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight);
  const y = Math.max(viewport?.offsetTop ?? 0, barBottom());
  const height = Math.max(0, bottom - y);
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
