'use strict';

const pages = Array.from(document.querySelectorAll('.pages > .page'));
const pageNav = document.querySelector('.page-nav');
const railLinks = Array.from(pageNav.querySelectorAll(':scope > a'));
const processNav = pageNav.querySelector('.process-nav');
const mobileLayout = window.matchMedia('(max-width: 720px)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const scrollbar = document.scrollingElement;
const background = document.querySelector('[data-background-src]');
const backgroundToggle = document.querySelector('[data-background-toggle]');
const importance = document.querySelector('[data-importance-landscape]');
const importanceStops = Array.from(importance.querySelectorAll('.importance-scroll-stops span'));

let activeIndex = railLinks.findIndex(link => link.hasAttribute('aria-current'));
let scrollFrame;
let layoutDirty = true;
let pageTops = [];
let opaqueRanges = [];
let pageHeight = 0;
let readingOffset = 0;
let stickyNavHeight = 0;
let sceneTops = [];
let backgroundVisible = true;

function measurePageLayout(scrollTop) {
  const navHeight = pageNav.offsetHeight;
  const height = `${navHeight}px`;
  const rootStyle = document.documentElement.style;
  if (rootStyle.getPropertyValue('--mobile-nav-height') !== height) {
    rootStyle.setProperty('--mobile-nav-height', height);
  }

  const tops = new Map(pages.map(page => [page.id, scrollTop + page.getBoundingClientRect().top]));
  pageTops = pages.map(page => tops.get(page.id));
  pageHeight = scrollbar.scrollHeight;
  opaqueRanges = [[tops.get('importance'), tops.get('product')], [tops.get('references'), pageHeight]];
  stickyNavHeight = mobileLayout.matches ? navHeight : 0;
  sceneTops = importance.classList.contains('has-scroll-visuals')
    ? importanceStops.map(stop => scrollTop + stop.getBoundingClientRect().top - stickyNavHeight)
    : [];
  readingOffset = stickyNavHeight + Math.min((window.innerHeight - stickyNavHeight) * 0.22, 160);
  layoutDirty = false;
}

function sendBackgroundVisibility() {
  if (background.hidden) return;
  background.contentWindow?.postMessage({ type: 'chirp-background-visibility', visible: backgroundVisible }, '*');
}

function updateCurrentPage() {
  scrollFrame = undefined;
  const scrollTop = window.scrollY;
  if (layoutDirty) measurePageLayout(scrollTop);
  const bottom = scrollTop + window.innerHeight;
  const readingLine = scrollTop + readingOffset;
  let index = 0;

  for (let nextIndex = 1; nextIndex < pageTops.length; nextIndex += 1) {
    if (pageTops[nextIndex] > readingLine) break;
    index = nextIndex;
  }

  if (pageHeight - bottom < 2) index = pages.length - 1;

  if (index !== activeIndex) {
    railLinks[activeIndex]?.removeAttribute('aria-current');
    railLinks[index].setAttribute('aria-current', 'location');
    activeIndex = index;
  }
  const hideProcessNav = pages[index].id !== 'our-process';
  if (processNav.hidden !== hideProcessNav) processNav.hidden = hideProcessNav;

  if (!background.hidden) {
    const showBackground = !opaqueRanges.some(([top, end]) => top <= scrollTop && end >= bottom);
    if (showBackground !== backgroundVisible) {
      backgroundVisible = showBackground;
      sendBackgroundVisibility();
    }
  }
}

function requestPageUpdate() {
  if (scrollFrame === undefined) scrollFrame = requestAnimationFrame(updateCurrentPage);
}

function requestLayoutUpdate() {
  layoutDirty = true;
  requestPageUpdate();
}

const layoutObserver = new ResizeObserver(requestLayoutUpdate);
layoutObserver.observe(pageNav);
pages.forEach(page => layoutObserver.observe(page));
window.addEventListener('scroll', requestPageUpdate, { passive: true });
window.addEventListener('resize', requestLayoutUpdate);
requestPageUpdate();

// Touch swipes and Page Up/Down can turn through short pages and pinned scenes.
const edgeTolerance = 8;
let swipe;

function nextScrollStop(direction, distance) {
  const scrollTop = window.scrollY;
  if (layoutDirty) measurePageLayout(scrollTop);
  const viewportHeight = window.innerHeight;
  const end = Math.max(0, pageHeight - viewportHeight);
  const topOf = index => Math.min(end, Math.max(0, pageTops[index] - stickyNavHeight));
  const index = Math.max(0, pageTops.findLastIndex((_, i) => topOf(i) <= scrollTop + edgeTolerance));
  const currentTop = topOf(index);

  if (pages[index].id === 'importance' && sceneTops.length) {
    if (direction > 0) {
      return sceneTops.find(top => top > scrollTop + edgeTolerance) ?? topOf(index + 1);
    }
    return sceneTops.findLast(top => top < scrollTop - edgeTolerance) ?? topOf(index - 1);
  }

  if (direction > 0 && index < pages.length - 1) {
    const lastView = Math.max(currentTop, pageTops[index + 1] - viewportHeight);
    if (scrollTop >= lastView - edgeTolerance) return topOf(index + 1);
    if (scrollTop + distance > lastView) return lastView;
  } else if (direction < 0 && index > 0) {
    if (scrollTop <= currentTop + edgeTolerance) {
      const previous = Math.max(topOf(index - 1), pageTops[index] - viewportHeight);
      return pages[index - 1].id === 'importance' && sceneTops.length ? sceneTops.at(-1) : previous;
    }
    if (scrollTop - distance < currentTop) return currentTop;
  }
  return null;
}

function moveToStop(top) {
  if (Math.abs(window.scrollY - top) < 1) return;
  window.scrollTo({ top, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}

// Settle between sections after wheel input, while leaving long sections free to scroll.
const wheelPause = 180;
const wheelScrollTimeout = 1000;
let wheelStart;
let wheelDirection;
let wheelTimer;

function resetWheelScroll() {
  clearTimeout(wheelTimer);
  wheelStart = undefined;
}

function settleWheelScroll() {
  const start = wheelStart;
  if (start === undefined) return;
  const top = window.scrollY;
  if (layoutDirty) measurePageLayout(top);

  const viewportHeight = window.innerHeight;
  const maxTop = Math.max(0, pageHeight - viewportHeight);
  const readableRanges = pageTops.flatMap((pageTop, index) => {
    if (pages[index].id === 'importance' && sceneTops.length) {
      return sceneTops.map(sceneTop => [sceneTop, sceneTop]);
    }

    const first = Math.min(maxTop, Math.max(0, pageTop - stickyNavHeight));
    const last = Math.min(maxTop, (pageTops[index + 1] ?? pageHeight) - viewportHeight);
    return [[first, Math.max(first, last)]];
  });

  const nextIndex = readableRanges.findIndex(([first]) => first > top + 1);
  if (nextIndex <= 0 || top <= readableRanges[nextIndex - 1][1] + 1) {
    // Keep listening briefly when the browser has yet to apply a wheel event.
    if (top === start) wheelTimer = setTimeout(resetWheelScroll, wheelScrollTimeout);
    else resetWheelScroll();
    return;
  }

  const [previousStart, previousEnd] = readableRanges[nextIndex - 1];
  const [nextStart, nextEnd] = readableRanges[nextIndex];
  resetWheelScroll();

  if (start >= previousStart - 1 && start <= nextEnd + 1) {
    // The browser can scroll before delivering a passive wheel event.
    const direction = Math.sign(top - start) || wheelDirection;
    moveToStop(direction > 0 ? nextStart : previousEnd);
  } else {
    moveToStop(top - previousEnd < nextStart - top ? previousEnd : nextStart);
  }
}

function scheduleWheelSettlement() {
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(settleWheelScroll, wheelPause);
}

window.addEventListener('wheel', event => {
  if (event.ctrlKey || event.shiftKey || !event.deltaY) return;
  wheelStart ??= window.scrollY;
  wheelDirection = Math.sign(event.deltaY);
  scheduleWheelSettlement();
}, { capture: true, passive: true });

document.addEventListener('scroll', () => {
  if (wheelStart !== undefined) scheduleWheelSettlement();
}, { passive: true });
window.addEventListener('pointerdown', resetWheelScroll, { capture: true, passive: true });
window.addEventListener('keydown', resetWheelScroll, { capture: true });

function usesOwnScroll(target) {
  return target instanceof Element && target.closest('.page-nav, model-viewer, .dashboard-screen, input, textarea, select, [contenteditable]');
}

window.addEventListener('touchstart', event => {
  if (event.touches.length !== 1 || usesOwnScroll(event.target)) {
    swipe = undefined;
    return;
  }
  const { clientX, clientY } = event.touches[0];
  swipe = { clientX, clientY, target: null, direction: 0, moved: false };
}, { passive: true });

window.addEventListener('touchmove', event => {
  if (!swipe || event.touches.length !== 1 || !event.cancelable) return;
  const touch = event.touches[0];
  const vertical = swipe.clientY - touch.clientY;
  if (!swipe.direction) {
    const horizontal = Math.abs(swipe.clientX - touch.clientX);
    if (horizontal > 5 && horizontal > Math.abs(vertical)) {
      swipe = undefined;
      return;
    }
    if (Math.abs(vertical) < 4) return;
    swipe.direction = Math.sign(vertical);
    swipe.target = nextScrollStop(swipe.direction, 0);
    if (swipe.target === null) {
      swipe = undefined;
      return;
    }
  }

  event.preventDefault();
  if (!swipe.moved && vertical * swipe.direction >= 22) {
    swipe.moved = true;
    moveToStop(swipe.target);
  }
}, { passive: false });

function finishSwipe() {
  swipe = undefined;
}
window.addEventListener('touchend', finishSwipe, { passive: true });
window.addEventListener('touchcancel', finishSwipe, { passive: true });

window.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || usesOwnScroll(event.target)) return;
  if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
  const direction = event.key === 'PageDown' ? 1 : -1;
  const top = nextScrollStop(direction, window.innerHeight);
  if (top === null) return;
  event.preventDefault();
  moveToStop(top);
});

document.querySelectorAll('[data-optional-image]').forEach(image => {
  function showImageFallback() {
    const placeholder = image.parentElement.querySelector('.media-placeholder');
    if (placeholder) {
      image.hidden = true;
      placeholder.hidden = false;
    } else {
      image.closest('[data-image-container]').hidden = true;
    }
  }

  image.addEventListener('error', showImageFallback, { once: true });
  if (image.complete && !image.naturalWidth) showImageFallback();
});

background.addEventListener('load', sendBackgroundVisibility);
function setBackground(enabled) {
  backgroundToggle.setAttribute('aria-pressed', String(enabled));
  backgroundToggle.querySelector('[data-background-label]').textContent = enabled
    ? 'Turn off the background animation'
    : 'Turn on the background animation';
  background.hidden = !enabled;
  if (enabled) {
    background.src = background.dataset.backgroundSrc;
    requestPageUpdate();
  } else {
    background.removeAttribute('src');
  }
}
backgroundToggle.addEventListener('click', () => setBackground(background.hidden));
setBackground(true);

const timeline = document.querySelector('.process-timeline');
const topicLinks = Array.from(processNav.querySelectorAll('a'));
const timelineNodes = Array.from(timeline.querySelectorAll('button'), button => {
  const id = button.getAttribute('aria-controls');
  return {
    button,
    panel: document.getElementById(id),
    link: topicLinks.find(link => link.hash === `#${id}`),
  };
});
let expandedNode = timelineNodes.find(node => node.button.getAttribute('aria-expanded') === 'true');

function setExpandedNode(nextNode) {
  if (nextNode === expandedNode) return;
  if (expandedNode) {
    expandedNode.button.setAttribute('aria-expanded', 'false');
    expandedNode.panel.hidden = true;
    expandedNode.link.removeAttribute('aria-current');
  }
  expandedNode = nextNode;
  if (nextNode) {
    nextNode.button.setAttribute('aria-expanded', 'true');
    nextNode.panel.hidden = false;
    nextNode.link.setAttribute('aria-current', 'location');
  }
}

timelineNodes.forEach(node => {
  node.panel.hidden = node !== expandedNode;
  node.link.addEventListener('click', event => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) setExpandedNode(node);
  });
  node.button.addEventListener('click', () => {
    setExpandedNode(expandedNode === node ? null : node);
    if (expandedNode) {
      expandedNode.panel.querySelector('h3').focus({ preventScroll: true });
      const panelTop = expandedNode.panel.getBoundingClientRect().top;
      const navHeight = mobileLayout.matches ? pageNav.offsetHeight : 0;
      if (panelTop < navHeight + 16 || panelTop > window.innerHeight - 100) {
        expandedNode.panel.scrollIntoView({ block: 'start' });
      }
    }
  });
});

function showLinkedTopic() {
  const node = timelineNodes.find(item => item.link.hash === location.hash);
  if (!node || node === expandedNode) return;
  setExpandedNode(node);
  requestAnimationFrame(() => node.panel.scrollIntoView({ block: 'start' }));
}
window.addEventListener('hashchange', showLinkedTopic);
showLinkedTopic();

const referenceDisclosures = Array.from(document.querySelectorAll('.reference-disclosure'), button => ({
  button,
  panel: document.getElementById(button.getAttribute('aria-controls')),
}));
referenceDisclosures.forEach(({ button, panel }) => {
  button.addEventListener('click', () => {
    const opening = panel.hidden;
    for (const disclosure of referenceDisclosures) {
      const expanded = opening && disclosure.button === button;
      disclosure.panel.hidden = !expanded;
      disclosure.button.setAttribute('aria-expanded', String(expanded));
    }
    if (opening) panel.querySelector('h3').scrollIntoView({ block: 'nearest' });
  });
});

document.querySelectorAll('.photo-gallery').forEach(gallery => {
  const slides = Array.from(gallery.querySelectorAll('.gallery-slide'));
  const controls = gallery.querySelector('.gallery-controls');
  const status = gallery.querySelector('.gallery-status');
  const dotList = gallery.querySelector('.gallery-dots');
  if (slides.length < 2) return;

  let visibleSlide = 0;
  let galleryReady = false;
  const dots = slides.map((slide, index) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'gallery-dot';
    dot.setAttribute('aria-label', `Show photo ${index + 1} of ${slides.length}`);
    dot.addEventListener('click', () => showSlide(index));
    dotList.append(dot);
    return dot;
  });

  function prepareAdjacentPhotos() {
    if (!galleryReady) return;
    for (const step of [-1, 1]) {
      const image = slides[(visibleSlide + step + slides.length) % slides.length].querySelector('img');
      if (image && image.loading !== 'eager') {
        image.fetchPriority = 'low';
        image.loading = 'eager';
      }
    }
  }

  function showSlide(index) {
    slides[visibleSlide].hidden = true;
    dots[visibleSlide].removeAttribute('aria-current');
    visibleSlide = (index + slides.length) % slides.length;
    slides[visibleSlide].hidden = false;
    dots[visibleSlide].setAttribute('aria-current', 'true');
    status.textContent = `${visibleSlide + 1} of ${slides.length}`;
    prepareAdjacentPhotos();
  }

  gallery.querySelectorAll('[data-slide-step]').forEach(button => {
    button.addEventListener('click', () => showSlide(visibleSlide + Number(button.dataset.slideStep)));
  });

  gallery.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    showSlide(visibleSlide + (event.key === 'ArrowLeft' ? -1 : 1));
    if (dotList.contains(event.target)) dots[visibleSlide].focus();
  });

  showSlide(0);
  controls.hidden = false;

  const galleryObserver = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    galleryObserver.disconnect();
    galleryReady = true;
    prepareAdjacentPhotos();
  }, { rootMargin: '250px' });
  galleryObserver.observe(gallery);
});

const dashboardFrame = document.querySelector('.dashboard-embed');

async function connectDashboard() {
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const externalUrl = dashboardFrame.dataset.liveSrc.trim();

  try {
    let source;
    if (externalUrl) {
      source = new URL(externalUrl);
      if (source.protocol !== 'https:') return;
    } else {
      if (!localHost || !/^https?:$/.test(location.protocol)) return;
      const response = await fetch('/api/v2/health', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return;
      source = new URL(dashboardFrame.getAttribute('src'), document.baseURI);
    }

    source.searchParams.delete('demo');
    dashboardFrame.src = source.href;
  } catch {
    // The sample dashboard remains visible if its live data source is unavailable.
  }
}

if (dashboardFrame) connectDashboard();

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
