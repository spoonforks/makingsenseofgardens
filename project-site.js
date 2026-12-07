'use strict';

const scroller = document.querySelector('.pages');
const pages = Array.from(scroller.querySelectorAll('.page'));
const railLinks = Array.from(document.querySelectorAll('.page-nav a'));
const headings = pages.map(page => document.getElementById(page.getAttribute('aria-labelledby')));
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const homeIntro = document.querySelector('.home-intro');
const introText = document.createRange();
introText.selectNodeContents(homeIntro);

function fitIntroBackdrop() {
  const paragraph = homeIntro.getBoundingClientRect();
  const textRight = Math.max(paragraph.left, ...Array.from(introText.getClientRects(), line => line.right));
  homeIntro.style.setProperty('--unused-line-width', `${Math.max(0, paragraph.right - textRight)}px`);
}

new ResizeObserver(fitIntroBackdrop).observe(homeIntro);
document.fonts.ready.then(fitIntroBackdrop);

let activeIndex = -1;
let destination = null;

function currentIndex() {
  return Math.min(pages.length - 1, Math.max(0, Math.round(scroller.scrollTop / scroller.clientHeight)));
}

function updateCurrentPage() {
  const index = currentIndex();

  if (index !== activeIndex) {
    const previousPage = pages[activeIndex];
    pages[index].inert = false;

    if (previousPage?.contains(document.activeElement)) {
      headings[index].focus({ preventScroll: true });
    }

    pages.forEach((page, pageIndex) => {
      page.inert = pageIndex !== index;
      if (pageIndex === index) railLinks[pageIndex].setAttribute('aria-current', 'location');
      else railLinks[pageIndex].removeAttribute('aria-current');
    });
    activeIndex = index;
  }

  if (destination && Math.abs(scroller.scrollTop - pages[destination.index].offsetTop) <= 1) {
    if (destination.focus) headings[destination.index].focus({ preventScroll: true });
    destination = null;
  }
}

function goToPage(index, { focus = false, instant = false } = {}) {
  const target = Math.min(pages.length - 1, Math.max(0, index));
  destination = { index: target, focus };
  scroller.scrollTo({
    top: pages[target].offsetTop,
    behavior: instant || reduceMotion.matches ? 'instant' : 'smooth',
  });
  updateCurrentPage();
}

function indexForHash(hash) {
  return pages.findIndex(page => '#' + page.id === hash);
}

const initialIndex = indexForHash(location.hash);
scroller.addEventListener('scroll', updateCurrentPage, { passive: true });
goToPage(initialIndex >= 0 ? initialIndex : 0, { instant: true });

window.addEventListener('hashchange', () => {
  const index = indexForHash(location.hash);
  if (index >= 0 || !location.hash) goToPage(Math.max(index, 0), { focus: true });
});

document.querySelectorAll('a[href^="#"]').forEach(link => {
  link.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const hash = link.hash;
    const index = indexForHash(hash);
    if (index < 0) return;

    event.preventDefault();
    if (location.hash !== hash) history.pushState(null, '', hash);
    goToPage(index, { focus: true });
  });
});

let lastWheelTime = -Infinity;
let wheelDistance = 0;
let usedWheelGesture = false;

window.addEventListener('wheel', event => {
  if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  event.preventDefault();

  // Ignore the remaining momentum after a wheel gesture has advanced one page.
  if (event.timeStamp - lastWheelTime > 150) {
    wheelDistance = 0;
    usedWheelGesture = false;
  }
  lastWheelTime = event.timeStamp;
  if (usedWheelGesture) return;

  const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
  wheelDistance += event.deltaY * units;
  if (Math.abs(wheelDistance) < 24) return;

  usedWheelGesture = true;
  goToPage((destination?.index ?? currentIndex()) + Math.sign(wheelDistance));
}, { passive: false });

scroller.addEventListener('touchstart', () => { destination = null; }, { passive: true });

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest('input, textarea, select, summary, [contenteditable], video, audio')) return;

  const index = destination?.index ?? currentIndex();
  let target;

  switch (event.key) {
    case 'ArrowDown':
    case 'PageDown':
      target = index + 1;
      break;
    case 'ArrowUp':
    case 'PageUp':
      target = index - 1;
      break;
    case 'Home':
      target = 0;
      break;
    case 'End':
      target = pages.length - 1;
      break;
    case ' ':
      if (event.target.closest('a, button')) return;
      target = index + (event.shiftKey ? -1 : 1);
      break;
    default:
      return;
  }

  event.preventDefault();
  if (!event.repeat) goToPage(target);
});

const film = document.querySelector('[data-youtube-id]');
const videoId = film.dataset.youtubeId.trim();

if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
  const embed = document.createElement('iframe');
  embed.src = 'https://www.youtube-nocookie.com/embed/' + videoId;
  embed.title = 'Making Sense of Private Gardens documentary';
  embed.loading = 'lazy';
  embed.referrerPolicy = 'strict-origin-when-cross-origin';
  embed.allow = 'encrypted-media; picture-in-picture; fullscreen';
  embed.allowFullscreen = true;
  film.replaceChildren(embed);
}
