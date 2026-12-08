const gardenDetections = (() => {
  'use strict';

  const DETECTIONS_SHOWN = 6;
  const BIRD_FREQUENCY_SIZE_STEP = 0.04;
  const list = $('birds');
  const cards = new Map();
  const changes = new EventTarget();
  const samples = birds.slice(0, DETECTIONS_SHOWN).map(bird => ({
    id: bird.id,
    scientificName: bird.latin
  }));
  let recent = [];
  let frequencies = new Map();
  let refreshRequest;

  async function read(path) {
    const response = await fetch(birdnetApi(path), {cache: 'no-store', signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('BirdNET-Go returned HTTP ' + response.status);
    return response.json();
  }

  function isDetection(row) {
    return Number.isInteger(row?.id) && typeof row.scientificName === 'string' && row.scientificName.length > 0 &&
      row.verified !== 'false_positive';
  }

  function detectionTime(row) {
    // Prefer when the recording started, which is stable across both feeds.
    return Date.parse(row.beginTime) || Date.parse(row.timestamp) || 0;
  }

  function birdCard(row, arrived) {
    const species = byScientificName.get(row.scientificName);
    const label = species?.nl || row.commonName || row.scientificName;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bird';
    button.style.setProperty('--bird-direction', Math.random() < 0.5 ? -1 : 1);
    if (arrived) button.classList.add('bird-arrival');
    if (species) button.dataset.bird = species.id;
    const time = row.time?.slice(0, 5) || (detectionTime(row) ? clockFmt.format(detectionTime(row)) : '');
    button.setAttribute('aria-label', [label, time && 'Heard at ' + time, 'View species'].filter(Boolean).join('. '));
    if (time) button.title = label + ' · ' + time;

    const image = document.createElement('img');
    image.src = speciesArtwork(row.scientificName);
    image.alt = '';
    image.draggable = false;
    image.addEventListener('error', () => image.remove(), {once: true});
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = label;
    button.append(image, name);
    button.addEventListener('click', () => {
      if (species) openBird(species.id);
      else setLocation(speciesHref(row.scientificName), {view: 'overview'});
    });
    return button;
  }

  function render(arrivalId) {
    const hasDetections = recent.length > 0;
    const visible = hasDetections ? recent : samples;
    const active = new Set(visible.map(row => row.id));
    for (const [id, card] of cards) {
      if (active.has(id)) continue;
      card.remove();
      cards.delete(id);
    }

    const visibleCounts = new Map();
    for (const row of visible) {
      visibleCounts.set(row.scientificName, (visibleCounts.get(row.scientificName) ?? 0) + 1);
    }
    const counts = visible.map(row => Math.max(
      hasDetections ? frequencies.get(row.scientificName) ?? 0 : 0,
      visibleCounts.get(row.scientificName)
    ));
    const ranks = [...new Set(counts)].sort((a, b) => a - b);
    visible.forEach((row, index) => {
      if (!cards.has(row.id)) cards.set(row.id, birdCard(row, row.id === arrivalId));
      const card = cards.get(row.id);
      card.style.setProperty('--bird-size', 1 + ranks.indexOf(counts[index]) * BIRD_FREQUENCY_SIZE_STEP);
      const slot = list.children[index];
      if (slot !== card) list.insertBefore(card, slot ?? null);
    });
    list.setAttribute('aria-label', hasDetections ? 'Latest bird detections' : 'Illustrated demo birds');
  }

  function updateRecent(rows, {arrivalId, keepRecent = false} = {}) {
    const hadDetections = recent.length > 0;
    const detections = new Map(keepRecent ? recent.map(row => [row.id, row]) : []);
    for (const row of rows) {
      if (isDetection(row)) detections.set(row.id, row);
    }
    recent = [...detections.values()]
      .sort((a, b) => detectionTime(b) - detectionTime(a) || b.id - a.id)
      .slice(0, DETECTIONS_SHOWN);
    render(arrivalId);
    if (hadDetections !== (recent.length > 0)) {
      if (recent.length) refreshFrequencies();
      else frequencies.clear();
      changes.dispatchEvent(new Event('change'));
    }
  }

  function refresh() {
    if (forceDemoMode) return;
    if (refreshRequest) return refreshRequest;
    const requestedAfter = recent;
    refreshRequest = read('/detections/recent?limit=' + DETECTIONS_SHOWN).then(rows => {
      if (!Array.isArray(rows)) return;
      // Keep any stream detections that arrived while this snapshot was in flight.
      updateRecent(rows, {keepRecent: recent !== requestedAfter});
    }).catch(() => {
      // Keep the current birds when BirdNET-Go is temporarily unavailable.
    }).finally(() => {
      refreshRequest = undefined;
    });
    return refreshRequest;
  }

  async function refreshFrequencies() {
    if (!recent.length) return;
    try {
      const rows = await read('/analytics/species/summary');
      if (!recent.length) return;
      frequencies = new Map(rows.map(row => [row.scientific_name, row.count]));
      render();
    } catch {
      // Keep sizing from the last available counts.
    }
  }

  function receive(event) {
    let row;
    try {
      row = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!isDetection(row) || recent.some(detection => detection.id === row.id)) return;
    frequencies.set(row.scientificName, (frequencies.get(row.scientificName) ?? 0) + 1);
    updateRecent([row], {arrivalId: row.id, keepRecent: true});
  }

  function connect() {
    const stream = new EventSource(birdnetApi('/detections/stream'));
    stream.addEventListener('open', refresh);
    stream.addEventListener('detection', receive);
    stream.addEventListener('message', receive);
    stream.addEventListener('error', () => {
      if (stream.readyState === EventSource.CLOSED) setTimeout(connect, 30000);
    });
  }

  render();
  if (!forceDemoMode) {
    refresh();
    connect();
    setInterval(refresh, 15000);
    setInterval(refreshFrequencies, 60000);
  }
  return {
    get hasDetections() { return recent.length > 0; },
    refresh,
    onChange(listener) { changes.addEventListener('change', listener); }
  };
})();
