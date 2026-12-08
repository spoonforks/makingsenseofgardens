(() => {
  'use strict';

  const POLL_ACTIVE_MS = 2000;
  const POLL_IDLE_MS = 2500;
  const timeFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  let visible = false;
  let streamAttached = false;
  let pollTimer = null;
  let lastSnapshotKey = '';
  let lastCameraState = {};
  let dismissedSession = null;

  const el = id => document.getElementById(id);

  function syncAlert() {
    const alertBox = el('camera-alert');
    if (!alertBox) return;
    const isLive = Boolean(lastCameraState.live);
    const sessionKey = lastCameraState.started_at || 'live';
    const onMainScreen = el('app')?.dataset.view === 'dashboard';
    alertBox.hidden = !(isLive && onMainScreen && dismissedSession !== sessionKey);
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : timeFmt.format(d);
  }

  function detachStream() {
    const img = el('camera-stream-img');
    if (img && streamAttached) {
      img.removeAttribute('src');
      streamAttached = false;
    }
  }

  function renderStatus(data) {
    const cam = data?.camera || {};
    const snapshots = Array.isArray(data?.snapshots) ? data.snapshots : [];
    const isLive = Boolean(cam.live);
    lastCameraState = cam;
    if (!isLive) dismissedSession = null;

    // Subtle glowing dot on the Garden shortcut button whenever a bird is live
    const dot = el('camera-live-dot');
    if (dot) dot.hidden = !isLive;
    syncAlert();

    if (!visible) {
      detachStream();
      return;
    }

    const statusLine = el('camera-status');
    const pill = el('camera-live-pill');
    const streamImg = el('camera-stream-img');
    const stillImg = el('camera-still-img');
    const placeholder = el('camera-placeholder');

    if (statusLine) {
      statusLine.textContent = isLive
        ? `Live stream · ${cam.device_id || 'garden-esp32-cam'}`
        : `Resting · ${cam.device_id || 'garden-esp32-cam'} (waiting for PIR motion)`;
    }

    if (pill) {
      pill.dataset.live = String(isLive);
      pill.textContent = isLive ? 'Live now' : 'Resting';
    }

    if (el('camera-meta-state')) el('camera-meta-state').textContent = isLive ? 'Streaming' : 'Deep sleep';
    if (el('camera-meta-ai')) el('camera-meta-ai').textContent = cam.last_prediction || 'Waiting for snapshot';
    if (el('camera-meta-last')) el('camera-meta-last').textContent = snapshots[0] ? formatTime(snapshots[0].ts) : 'None yet';
    if (el('camera-meta-count')) el('camera-meta-count').textContent = String(snapshots.length);

    if (isLive) {
      if (placeholder) placeholder.hidden = true;
      if (stillImg) stillImg.hidden = true;
      if (streamImg) {
        streamImg.hidden = false;
        if (!streamAttached) {
          streamImg.src = '/api/camera/stream?t=' + Date.now();
          streamAttached = true;
        }
      }
    } else {
      detachStream();
      if (streamImg) streamImg.hidden = true;
      if (cam.last_snapshot && stillImg) {
        const stillSrc = '/api/camera/snapshots/' + encodeURIComponent(cam.last_snapshot);
        if (stillImg.getAttribute('src') !== stillSrc) {
          stillImg.src = stillSrc;
        }
        stillImg.hidden = false;
        if (placeholder) placeholder.hidden = true;
      } else {
        if (stillImg) stillImg.hidden = true;
        if (placeholder) placeholder.hidden = false;
      }
    }

    const gallery = el('camera-gallery');
    const emptyMsg = el('camera-gallery-empty');
    if (gallery) {
      const key = snapshots.map(s => `${s.file}:${s.prediction}`).join('|');
      if (key !== lastSnapshotKey) {
        lastSnapshotKey = key;
        gallery.replaceChildren();
        if (emptyMsg) emptyMsg.hidden = snapshots.length > 0;
        for (const snap of snapshots) {
          const fig = document.createElement('figure');
          fig.className = 'camera-card';

          const img = document.createElement('img');
          img.src = '/api/camera/snapshots/' + encodeURIComponent(snap.file);
          img.alt = snap.prediction || 'Bird camera snapshot';
          img.loading = 'lazy';

          const cap = document.createElement('figcaption');
          const label = document.createElement('span');
          label.className = 'camera-card-label';
          label.textContent = snap.prediction || 'Snapshot saved';

          const time = document.createElement('time');
          time.dateTime = snap.ts || '';
          time.textContent = formatTime(snap.ts);

          cap.append(label, time);
          fig.append(img, cap);
          gallery.append(fig);
        }
      }
    }
  }

  async function poll() {
    if (forceDemoMode || location.protocol === 'file:') return;
    try {
      const response = await fetch('/api/camera/status', { cache: 'no-store' });
      if (!response.ok) return;
      renderStatus(await response.json());
    } catch {
      // Ignore transient network errors while server restarts
    }
  }

  function schedulePoll() {
    if (forceDemoMode || location.protocol === 'file:') return;
    clearInterval(pollTimer);
    pollTimer = setInterval(poll, visible ? POLL_ACTIVE_MS : POLL_IDLE_MS);
  }

  const streamImg = el('camera-stream-img');
  if (streamImg) {
    streamImg.addEventListener('error', () => {
      detachStream();
      poll();
    });
  }

  const closeBtn = el('camera-alert-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      dismissedSession = lastCameraState.started_at || 'live';
      syncAlert();
    });
  }

  window.GardenCamera = {
    show() {
      visible = true;
      poll();
      schedulePoll();
    },
    hide() {
      visible = false;
      detachStream();
      schedulePoll();
    },
    syncAlert,
  };

  if (forceDemoMode) {
    el('camera-status').textContent = 'Demo view · Live camera unavailable';
    el('camera-live-pill').textContent = 'Offline';
    const placeholder = el('camera-placeholder');
    const heading = document.createElement('strong');
    heading.textContent = 'Live camera unavailable';
    placeholder.replaceChildren(heading, 'The live feed and snapshots require a connection to the Chirp camera server.');
    el('camera-meta-state').textContent = 'Offline';
    el('camera-meta-ai').textContent = '—';
  }

  if (location.hash === '#camera') {
    visible = true;
  }
  poll();
  schedulePoll();
})();
