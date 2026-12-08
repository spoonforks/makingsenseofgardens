(() => {
  'use strict';

  const figure = document.querySelector('[data-chirp-model]');
  if (!figure) return;

  const viewer = figure.querySelector('model-viewer');
  const status = figure.querySelector('.chirp-model-status');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const calloutLayer = figure.querySelector('.chirp-callouts');
  // Positions in the 760 × 600 poster used before the 3D scan loads.
  const posterPoints = { bird: [399, 88], climate: [386, 262], soil: [351, 526] };
  const callouts = Array.from(calloutLayer.querySelectorAll('[data-chirp-callout]'), item => ({
    key: item.dataset.chirpCallout,
    label: item.querySelector('.chirp-callout-label'),
    connector: item.querySelector('.chirp-callout-connector'),
    line: item.querySelector('.chirp-callout-line'),
    dot: item.querySelector('.chirp-callout-dot'),
  }));
  let modelReady = false;
  let modelInView = false;
  let manualControl = false;
  let calloutFrame = 0;
  let geometry;

  function measureCallouts() {
    const rect = calloutLayer.getBoundingClientRect();
    const labels = callouts.map(({ label, dot }) => {
      const box = label.getBoundingClientRect();
      return {
        left: box.left - rect.left,
        top: box.top - rect.top,
        right: box.right - rect.left,
        bottom: box.bottom - rect.top,
        dotRadius: Number.parseFloat(getComputedStyle(dot).width) / 2,
      };
    });
    const scale = Math.min(rect.width / 760, rect.height / 600);
    return {
      labels, scale, width: rect.width, height: rect.height,
      posterLeft: (rect.width - 760 * scale) / 2,
      posterTop: (rect.height - 600 * scale) / 2,
    };
  }

  function drawCallouts() {
    calloutFrame = 0;
    const { labels, scale, width, height, posterLeft, posterTop } = geometry ??= measureCallouts();

    callouts.forEach(({ key, connector, line, dot }, index) => {
      const [posterX, posterY] = posterPoints[key];
      const point = modelReady
        ? viewer.queryHotspot(`hotspot-${key}`)?.canvasPosition
        : { x: posterLeft + posterX * scale, y: posterTop + posterY * scale };

      const visible = point && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height;
      if (dot.hidden !== !visible) {
        connector.toggleAttribute('hidden', !visible);
        dot.hidden = !visible;
      }
      if (!visible) return;

      const box = labels[index];
      const x = Math.max(box.left, Math.min(box.right, point.x));
      const y = Math.max(box.top, Math.min(box.bottom, point.y));
      const dx = point.x - x;
      const dy = point.y - y;
      const length = Math.hypot(dx, dy);
      // Tuck the line one stroke width inside the marker so there is no visible gap.
      const trim = box.dotRadius - 1;
      const fraction = length > trim ? (length - trim) / length : 0;
      line.setAttribute('x1', x);
      line.setAttribute('y1', y);
      line.setAttribute('x2', x + dx * fraction);
      line.setAttribute('y2', y + dy * fraction);
      dot.style.transform = `translate(${point.x}px, ${point.y}px)`;
    });
    if (modelReady && viewer.autoRotate) scheduleCallouts();
  }

  function scheduleCallouts() {
    if (!calloutFrame) calloutFrame = requestAnimationFrame(drawCallouts);
  }

  function invalidateCalloutLayout() {
    geometry = undefined;
    scheduleCallouts();
  }

  function updateRotation() {
    if (!modelReady) return;
    viewer.autoRotate = modelInView && !manualControl && !reducedMotion.matches && !document.hidden;
    scheduleCallouts();
  }

  function takeControl() {
    if (manualControl) return;
    manualControl = true;
    updateRotation();
  }

  viewer.addEventListener('pointerdown', takeControl, { passive: true });
  viewer.addEventListener('focusin', takeControl);
  viewer.addEventListener('wheel', event => {
    // Keep ordinary scrolling on the page. Trackpad pinch arrives as Ctrl + wheel.
    if (!event.shiftKey && !event.ctrlKey) event.stopPropagation();
  }, { capture: true, passive: true });
  viewer.addEventListener('camera-change', event => {
    if (event.detail.source === 'user-interaction') takeControl();
    scheduleCallouts();
  });
  reducedMotion.addEventListener('change', updateRotation);
  document.addEventListener('visibilitychange', updateRotation);
  const labelObserver = new ResizeObserver(invalidateCalloutLayout);
  labelObserver.observe(calloutLayer);
  callouts.forEach(({ label }) => labelObserver.observe(label));
  document.fonts.ready.then(invalidateCalloutLayout);
  scheduleCallouts();


  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.addEventListener('load', resolve, { once: true });
      script.addEventListener('error', reject, { once: true });
      document.head.append(script);
    });
  }

  function showPoster() {
    modelReady = false;
    figure.classList.remove('is-model-ready');
    status.textContent = 'Chirp 3D scan · Interactive view unavailable on this device.';
    scheduleCallouts();
  }

  async function loadModel() {
    status.textContent = 'Loading the Chirp 3D model…';

    try {
      await Promise.all([
        loadScript(figure.dataset.viewerScript),
        loadScript(figure.dataset.modelScript),
      ]);

      const payload = window.chirpModelPayload;
      delete window.chirpModelPayload;
      const buffer = typeof Uint8Array.fromBase64 === 'function'
        ? Uint8Array.fromBase64(payload)
        : Uint8Array.from(atob(payload), character => character.charCodeAt(0));
      const modelUrl = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));

      viewer.addEventListener('load', () => {
        viewer.removeAttribute('aria-hidden');
        modelReady = true;
        figure.classList.add('is-model-ready');
        status.textContent = 'Drag to rotate. Pinch or hold Shift while scrolling to zoom.';
        updateRotation();
      }, { once: true });

      viewer.addEventListener('error', () => {
        URL.revokeObjectURL(modelUrl);
        showPoster();
      }, { once: true });

      viewer.setAttribute('src', modelUrl);
    } catch {
      showPoster();
    }
  }

  if ('IntersectionObserver' in window) {
    const visibilityObserver = new IntersectionObserver(([entry]) => {
      modelInView = entry.isIntersecting;
      updateRotation();
    }, { threshold: 0.1 });
    visibilityObserver.observe(viewer);

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      loadModel();
    }, { rootMargin: '260px' });
    observer.observe(figure);
  } else {
    modelInView = true;
    loadModel();
  }
})();
