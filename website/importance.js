(() => {
  'use strict';

  const landscape = document.querySelector('[data-importance-landscape]');
  const home = document.getElementById('home');
  const stage = landscape.querySelector('.importance-stage');
  const globe = stage.querySelector('.importance-globe');
  const map = stage.querySelector('.importance-map-world');
  const detail = map.querySelector('.importance-city-detail');
  const gardenImage = stage.querySelector('.importance-garden-image');
  const blurredGarden = stage.querySelector('.importance-garden-image--blurred');
  const gardenWash = stage.querySelector('.importance-garden-wash');
  const veil = stage.querySelector('.importance-scene-veil');
  const [worldPanel, cityPanel, gardenPanel, purposePanel] = stage.querySelectorAll('.importance-panel');
  const count = stage.querySelector('[data-importance-count]');
  const citation = stage.querySelector('.importance-stat-source a');
  const total = Number.parseInt(count.textContent, 10);
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const tallViewport = window.matchMedia('(min-height: 600px), (min-width: 721px) and (min-height: 500px)');

  let enabled = false;
  let frame;
  let sceneTop = 0;
  let screenWidth = 0;
  let screenHeight = 0;
  let mapWidth = 0;
  let mapHeight = 0;
  let previousProgress;
  let previousZoom;
  let previousGlobeScale;
  let countStarted = false;

  function ease(value, start, end) {
    const fraction = Math.min(1, Math.max(0, (value - start) / (end - start)));
    return fraction * fraction * (3 - 2 * fraction);
  }

  function opacity(element, value) {
    const rounded = String(Math.round(value * 1000) / 1000);
    if (element.style.opacity !== rounded) element.style.opacity = rounded;
  }

  function positionMap(zoomProgress) {
    if (zoomProgress === previousZoom) return;
    previousZoom = zoomProgress;

    const scale = 1 + 8.3 * zoomProgress;
    const pan = ease(zoomProgress, 0, 0.54);
    const targetX = 0.5 + (808.4 / 3200 - 0.5) * pan;
    const targetY = 0.5 + (911.1 / 2307 - 0.5) * pan;
    const scaledWidth = mapWidth * scale;
    const scaledHeight = mapHeight * scale;
    const left = Math.min(0, Math.max(screenWidth - scaledWidth, screenWidth / 2 - targetX * scaledWidth));
    const top = Math.min(0, Math.max(screenHeight - scaledHeight, screenHeight / 2 - targetY * scaledHeight));
    map.style.transform = `translate3d(${left}px, ${top}px, 0) scale(${scale})`;
  }

  function animateCount() {
    countStarted = true;
    const started = performance.now();

    function updateCount(now) {
      const fraction = enabled && !document.hidden ? Math.min(1, (now - started) / 800) : 1;
      const label = `${Math.floor(total * fraction)}%`;
      if (count.textContent !== label) count.textContent = label;
      if (fraction < 1) requestAnimationFrame(updateCount);
    }

    requestAnimationFrame(updateCount);
  }

  function sceneProgress() {
    return Math.min(3, Math.max(0, (window.scrollY - sceneTop) / screenHeight));
  }

  function updateScene() {
    frame = undefined;
    if (!enabled || !screenHeight) return;

    const progress = sceneProgress();
    if (progress === previousProgress) return;
    previousProgress = progress;

    const city = ease(progress, 0.55, 1);
    const garden = ease(progress, 1.68, 2);
    const purpose = ease(progress, 2.56, 3);
    const zoom = ease(progress, 1.09, 1.83);
    const globeScale = 1 + 8 * ease(progress, 0.16, 0.99);
    const cityTextOpacity = ease(city, 0.48, 1) * (1 - ease(garden, 0, 0.52));

    if (globeScale !== previousGlobeScale) {
      globe.style.transform = `scale3d(${globeScale}, ${globeScale}, 1)`;
      previousGlobeScale = globeScale;
    }
    positionMap(zoom);
    opacity(globe, 1 - city);
    opacity(map, city * (1 - garden));
    opacity(detail, ease(zoom, 0.55, 0.73));
    opacity(gardenImage, garden);
    opacity(blurredGarden, garden * purpose);
    opacity(gardenWash, (0.25 + 0.38 * purpose) * garden);

    // Keep the brief veil between scenes on the image layers.
    const blend = Math.max(city * (1 - city), garden * (1 - garden), purpose * (1 - purpose));
    opacity(veil, 0.76 * blend);
    opacity(worldPanel, 1 - ease(city, 0, 0.52));
    opacity(cityPanel, cityTextOpacity);
    opacity(gardenPanel, ease(garden, 0.48, 1) * (1 - ease(purpose, 0, 0.52)));
    opacity(purposePanel, ease(purpose, 0.48, 1));

    const citationTabIndex = cityTextOpacity > 0.65 ? 0 : -1;
    if (citation.tabIndex !== citationTabIndex) citation.tabIndex = citationTabIndex;
    if (!countStarted && city >= 0.75 && garden <= 0.25) animateCount();
  }

  function requestSceneUpdate() {
    if (!enabled || !screenHeight || frame !== undefined || sceneProgress() === previousProgress) return;
    frame = requestAnimationFrame(updateScene);
  }

  function measureScene() {
    if (!enabled) return;
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const stickyTop = Number.parseFloat(getComputedStyle(stage).top) || 0;
    sceneTop = window.scrollY + landscape.getBoundingClientRect().top - stickyTop;

    if (width !== screenWidth || height !== screenHeight) {
      screenWidth = width;
      screenHeight = height;
      const fit = Math.max(width / 3200, height / 2307);
      mapWidth = 3200 * fit;
      mapHeight = 2307 * fit;
      map.style.width = `${mapWidth}px`;
      map.style.height = `${mapHeight}px`;
      previousZoom = undefined;
      previousProgress = undefined;
    }

    requestSceneUpdate();
  }

  function updateMotion() {
    enabled = !motion.matches && tallViewport.matches && CSS.supports('position', 'sticky');
    landscape.classList.toggle('has-scroll-visuals', enabled);
    if (enabled) {
      if (!countStarted) count.textContent = '0%';
      previousProgress = undefined;
      measureScene();
    } else {
      for (const panel of [worldPanel, cityPanel, gardenPanel, purposePanel]) panel.style.removeProperty('opacity');
      count.textContent = `${total}%`;
      citation.removeAttribute('tabindex');
    }
  }

  const sizeObserver = new ResizeObserver(measureScene);
  sizeObserver.observe(stage);
  sizeObserver.observe(home);
  const sceneObserver = new IntersectionObserver(([entry]) => {
    stage.classList.toggle('is-near-view', entry.isIntersecting);
  }, { rootMargin: '220px' });
  sceneObserver.observe(stage);
  window.addEventListener('resize', measureScene);
  window.addEventListener('scroll', requestSceneUpdate, { passive: true });
  motion.addEventListener('change', updateMotion);
  tallViewport.addEventListener('change', updateMotion);
  updateMotion();
})();
