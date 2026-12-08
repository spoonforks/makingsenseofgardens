(() => {
  'use strict';

  const home = document.getElementById('home');
  if (!home || typeof Element.prototype.animate !== 'function') return;

  const birds = Array.from(home.querySelectorAll('.home-bird'));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const scrollTimeline = typeof ScrollTimeline === 'function' && CSS.supports('animation-range', '0px 100px')
    ? new ScrollTimeline({ source: document.scrollingElement, axis: 'block' })
    : null;
  const duration = 1000;
  const clamp = value => Math.max(0, Math.min(1, value));
  const poses = [
    { offset: 0, opacity: 1, easing: 'ease-out' },
    { offset: 0.23, x: 0.12, y: 0.21, rise: -1.6, bank: 0.4, turn: 170, scale: 1.035, opacity: 1, easing: 'ease-in-out' },
    { offset: 0.63, x: 0.49, y: 0.61, rise: -2.2, bank: 0.82, turn: 180, scale: 0.97, opacity: 0.94, easing: 'ease-in' },
    { offset: 1, x: 1, y: 1, bank: 1, turn: 180, scale: 0.89, opacity: 0 },
  ].map(toKeyframe);
  let flights = [];
  const departures = birds.map(bird => Number.parseFloat(getComputedStyle(bird).getPropertyValue('--flight-start')));
  let distance = 0;
  let renderedProgress = -1;
  let queued = false;

  function toKeyframe({ offset, opacity, easing, x = 0, y = 0, rise = 0, bank = 0, turn = 0, scale = 1 }) {
    const movement = `translate(calc(var(--flight-x) * ${x}), calc(var(--flight-y) * ${y} + ${rise}svh))`;
    const heading = `rotate(calc(var(--angle) + var(--flight-bank) * ${bank})) rotateY(${turn}deg)`;
    return {
      offset,
      opacity,
      easing,
      transform: `${movement} var(--bird-origin) ${heading} scaleX(var(--facing, 1)) scale(${scale})`,
    };
  }

  function drawFlight() {
    queued = false;
    const progress = clamp(window.scrollY / distance);
    if (renderedProgress === progress) return;
    renderedProgress = progress;
    for (const flight of flights) {
      const time = duration * clamp((progress - flight.departure) / 0.77);
      if (time === flight.time) continue;
      flight.animation.currentTime = time;
      flight.time = time;
    }
  }

  function requestFlight() {
    if (queued || !flights.length || (renderedProgress === 1 && window.scrollY >= distance)) return;
    queued = true;
    requestAnimationFrame(drawFlight);
  }

  function measureHome() {
    const nextDistance = Math.min(400, Math.max(160, home.offsetHeight * 0.44));
    if (nextDistance === distance) return;
    distance = nextDistance;
    applyMotionPreference();
  }

  function applyMotionPreference() {
    for (const { animation } of flights) animation.cancel();
    flights = [];
    renderedProgress = -1;
    if (reducedMotion.matches) return;

    flights = birds.map((bird, index) => {
      const departure = departures[index];
      if (scrollTimeline) {
        return { animation: bird.animate(poses, {
          timeline: scrollTimeline,
          rangeStart: `${distance * departure}px`,
          rangeEnd: `${distance * (departure + 0.77)}px`,
          fill: 'both',
        }) };
      }

      const animation = bird.animate(poses, { duration, fill: 'both' });
      animation.pause();
      return { animation, departure };
    });
    if (!scrollTimeline) drawFlight();
  }

  measureHome();
  if (!scrollTimeline) window.addEventListener('scroll', requestFlight, { passive: true });
  new ResizeObserver(measureHome).observe(home);
  reducedMotion.addEventListener('change', applyMotionPreference);
})();
