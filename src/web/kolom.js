// The left column beside or under the bar (SAM-163). Below 1024px it is a drawer behind Menu;
// the bar stays usable and only the page behind the drawer is out of reach.
const kolom = document.querySelector('#kolom');
const kolomKnop = document.querySelector('#kolom-knop');
if (kolom && kolomKnop) enhanceColumn(kolom, kolomKnop);

function enhanceColumn(column, button) {
  const bar = document.querySelector('.kop');
  const shell = column.parentElement;
  const page = document.querySelector('main');
  const root = document.documentElement;
  let open = false;

  // Very large text makes the bar higher than its token; everything under it follows.
  const follow = () =>
    root.style.setProperty(
      '--dreamkit-column-top',
      Math.max(0, open ? bar.getBoundingClientRect().bottom : bar.offsetHeight) + 'px',
    );
  new ResizeObserver(follow).observe(bar);
  follow();

  // With tens of projects the row you are on starts below the fold. WebKit may run this script
  // before the stylesheet has arrived; the column has nothing to scroll until then.
  function revealCurrent() {
    const row = column.querySelector('[aria-current]');
    if (!row || !row.getClientRects().length) return;
    const { top, bottom } = row.getBoundingClientRect();
    const view = column.getBoundingClientRect();
    if (bottom > view.bottom || top < view.top)
      column.scrollTop += (top + bottom) / 2 - (view.top + view.bottom) / 2;
  }
  const sheet = document.querySelector('link[rel="stylesheet"]');
  if (sheet.sheet) revealCurrent();
  else sheet.addEventListener('load', revealCurrent, { once: true });

  function toggle(next, refocus = true) {
    open = next;
    column.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    page.inert = open;
    document.body.style.overflow = open ? 'hidden' : '';
    follow();
    if (open) column.querySelector('a').focus();
    else if (refocus) button.focus();
  }
  button.addEventListener('click', () => toggle(!open));
  document.addEventListener('keydown', (event) => {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    toggle(false);
  });
  // On the wrapping element and not on document: a tap falls through the inert page onto it,
  // and WebKit gives document no click for that.
  shell.addEventListener('click', (event) => {
    if (open && !column.contains(event.target)) toggle(false);
  });
  // Something else in the bar takes over and keeps the focus.
  bar.addEventListener('click', (event) => {
    if (open && !button.contains(event.target)) toggle(false, false);
  });
  matchMedia('(min-width: 1024px)').addEventListener('change', (event) => {
    if (open && event.matches) toggle(false, false);
  });
  // Back from the page behind a row: the browser may restore the drawer as it was left.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && open) toggle(false, false);
  });
}
