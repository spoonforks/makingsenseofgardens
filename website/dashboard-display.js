(() => {
  'use strict';

  const device = document.querySelector('[data-dashboard-device]');
  if (!device) return;

  const screen = device.querySelector('.dashboard-screen');
  const frame = screen.querySelector('.dashboard-embed');
  const start = screen.querySelector('[data-dashboard-start]');
  const sheets = new Map(Array.from(screen.querySelectorAll('[data-note-view]'), sheet => [sheet.dataset.noteView, sheet]));
  const expectedOrigin = location.protocol === 'file:' ? 'null' : location.origin;
  let visibleSheet;

  start.hidden = false;
  frame.inert = true;
  start.addEventListener('click', () => {
    frame.inert = false;
    start.hidden = true;
    frame.focus({ preventScroll: true });
  }, { once: true });

  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== expectedOrigin || event.data?.type !== 'chirp-dashboard-view') return;
    const next = sheets.get(event.data.view);
    if (next === visibleSheet) return;
    if (visibleSheet) visibleSheet.hidden = true;
    if (next) next.hidden = false;
    visibleSheet = next;
  });

  // Start loading the handwriting near the device so it is ready when a screen is opened.
  const sheetObserver = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    sheetObserver.disconnect();
    for (const sheet of sheets.values()) {
      const picture = sheet.querySelector('img');
      picture.fetchPriority = 'low';
      picture.loading = 'eager';
    }
  }, { rootMargin: '400px' });
  sheetObserver.observe(device);
})();
