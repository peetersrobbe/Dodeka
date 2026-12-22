// ============================================================
// DODEKA SPORT – gedeelde interactie (menu + spelersfilter)
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  // ── Mobiel menu ───────────────────────────────────────────
  const toggle = document.querySelector('.nav-toggle');
  const nav = document.getElementById('site-nav');
  if (toggle && nav) {
    toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // ── Spelersfilter ─────────────────────────────────────────
  const buttons = document.querySelectorAll('[data-filter]');
  const blocks = document.querySelectorAll('[data-line]');
  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      const f = btn.dataset.filter;
      buttons.forEach(b => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
      blocks.forEach(bl => { bl.hidden = f !== 'alle' && bl.dataset.line !== f; });
    });
  });
});
