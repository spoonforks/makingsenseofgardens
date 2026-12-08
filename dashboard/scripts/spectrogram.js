(() => {
  'use strict';

  const HLS_SCRIPT = 'vendor/hls.light.min.js';
  const DISPLAY_FREQUENCY = 12000;
  const COLUMNS_PER_SECOND = 30;
  let playerLibrary;

  function node(tag, text, className) {
    const result = document.createElement(tag);
    if (text) result.textContent = text;
    if (className) result.className = className;
    return result;
  }

  function loadPlayer() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!playerLibrary) {
      playerLibrary = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = HLS_SCRIPT;
        script.onload = () => resolve(window.Hls);
        script.onerror = () => {
          script.remove();
          reject(new Error('The bundled audio player could not load.'));
        };
        document.head.append(script);
      }).catch(error => {
        playerLibrary = null;
        throw error;
      });
    }
    return playerLibrary;
  }

  async function request(path, {body, signal, keepalive = false} = {}) {
    const response = await fetch('/api/v2' + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? {'Content-Type': 'application/json'} : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal,
      keepalive
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error('BirdNET-Go is restricting access to live audio.');
      }
      throw new Error('BirdNET-Go could not open the audio stream (HTTP ' + response.status + ').');
    }
    return response.json();
  }

  function colorMap() {
    const stops = [[34, 36, 47], [57, 48, 75], [74, 79, 116], [72, 126, 126], [178, 139, 70], [252, 221, 153]];
    return Array.from({length: 256}, (_, value) => {
      const position = value / 255 * (stops.length - 1);
      const index = Math.min(stops.length - 2, Math.floor(position));
      const amount = position - index;
      return stops[index].map((channel, i) => Math.round(channel + (stops[index + 1][i] - channel) * amount));
    });
  }

  function drawWaterfall(canvas, stream) {
    const context = canvas.getContext('2d', {alpha: false});
    const width = canvas.width, height = canvas.height;
    const bins = new Uint8Array(stream.analyser.frequencyBinCount);
    const column = context.createImageData(1, height);
    const colors = colorMap();
    const hzPerBin = stream.audioContext.sampleRate / stream.analyser.fftSize;
    let lastFrame = 0;

    context.fillStyle = '#22242f';
    context.fillRect(0, 0, width, height);

    function frame(timestamp) {
      if (timestamp - lastFrame >= 1000 / COLUMNS_PER_SECOND) {
        lastFrame = timestamp;
        stream.analyser.getByteFrequencyData(bins);
        for (let y = 0; y < height; y++) {
          const hz = (1 - y / (height - 1)) * DISPLAY_FREQUENCY;
          const bin = Math.min(bins.length - 1, Math.round(hz / hzPerBin));
          const [red, green, blue] = colors[bins[bin]];
          const offset = y * 4;
          column.data[offset] = red;
          column.data[offset + 1] = green;
          column.data[offset + 2] = blue;
          column.data[offset + 3] = 255;
        }
        context.drawImage(canvas, 1, 0, width - 1, height, 0, 0, width - 1, height);
        context.putImageData(column, width - 1, 0);
      }
      stream.frame = requestAnimationFrame(frame);
    }
    stream.frame = requestAnimationFrame(frame);
  }

  async function availableSources(signal) {
    try {
      const data = await request('/system/audio/sources', {signal});
      return (data.sources || []).filter(source => source.state === 'running');
    } catch (error) {
      if (signal.aborted) throw error;
      // The audio level feed is also available to guests on normal installations.
      return new Promise((resolve, reject) => {
        const events = new EventSource('/api/v2/streams/audio-level');
        const timeout = setTimeout(() => finish([], null), 4000);
        function abort() { finish(null, signal.reason); }
        function finish(value, failure) {
          events.close();
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
          if (failure) reject(failure);
          else resolve(value);
        }
        signal.addEventListener('abort', abort, {once: true});
        events.onmessage = event => {
          try {
            const levels = Object.values(JSON.parse(event.data).levels || {});
            if (levels.length) finish(levels.map(row => ({id: row.source, name: row.name})), null);
          } catch { /* Wait for the next audio level event. */ }
        };
      });
    }
  }

  function mount(container, signal) {
    container.removeAttribute('aria-busy');
    const message = node('p', '', 'analytics-note');
    message.setAttribute('role', 'status');
    if (location.protocol === 'file:') {
      message.textContent = 'Open the dashboard through its local server to start the live spectrogram.';
      const server = node('a', 'Open the dashboard server', 'analytics-back');
      server.href = 'http://127.0.0.1:8000/#analytics/spectrogram';
      container.replaceChildren(message, server);
      return () => {};
    }

    const controls = node('div', null, 'spectrogram-controls');
    const source = node('select');
    source.setAttribute('aria-label', 'Audio source');
    source.disabled = true;
    const start = node('button', 'Start spectrogram', 'spectrogram-start');
    const sound = node('button', 'Unmute audio');
    start.disabled = sound.disabled = true;
    controls.append(source, start, sound);

    const frame = node('div', null, 'spectrogram-frame');
    const axis = node('div', null, 'spectrogram-axis');
    for (const label of ['12 kHz', '9 kHz', '6 kHz', '3 kHz', '0 kHz']) {
      axis.append(node('span', label));
    }
    const canvas = node('canvas', null, 'spectrogram-canvas');
    canvas.width = 630;
    canvas.height = 200;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Scrolling live audio frequencies from the BirdNET-Go microphone');
    frame.append(axis, canvas);
    const time = node('div', null, 'spectrogram-time analytics-note');
    time.append(node('span', '−21 s'), node('span', 'Now'));
    container.replaceChildren(controls, message, frame, time);
    let stream = null;

    function stop(reason = 'Spectrogram stopped.') {
      const previous = stream;
      stream = null;
      if (previous) {
        previous.abort.abort();
        clearInterval(previous.heartbeat);
        cancelAnimationFrame(previous.frame);
        previous.player?.destroy();
        previous.audio.pause();
        previous.audio.removeAttribute('src');
        previous.audio.load();
        previous.audioContext.close().catch(() => {});
        const body = {session_id: previous.session};
        request('/streams/hls/' + encodeURIComponent(previous.source) + '/stop', {body, keepalive: true})
          .catch(() => {});
      }
      start.textContent = 'Start spectrogram';
      source.disabled = source.options.length < 2;
      sound.disabled = true;
      sound.textContent = 'Unmute audio';
      message.textContent = reason;
    }

    async function begin() {
      if (!source.value) return;
      const audio = new Audio();
      const audioContext = new AudioContext();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      analyser.minDecibels = -95;
      analyser.maxDecibels = -32;
      analyser.smoothingTimeConstant = .25;
      const gain = audioContext.createGain();
      gain.gain.value = 0;
      audioContext.createMediaElementSource(audio).connect(analyser);
      analyser.connect(gain);
      gain.connect(audioContext.destination);
      const current = {
        source: source.value, session: crypto.randomUUID(), audio, audioContext, analyser, gain,
        abort: new AbortController(), player: null, muted: true
      };
      stream = current;
      message.textContent = 'Connecting to the microphone…';
      start.textContent = 'Stop spectrogram';
      source.disabled = true;
      const streamSignal = current.abort.signal;
      const timeout = AbortSignal.timeout(22000);
      const startupSignal = AbortSignal.any([streamSignal, timeout]);

      try {
        await Promise.race([
          audioContext.resume(),
          new Promise((_, reject) => startupSignal.addEventListener('abort', () => reject(startupSignal.reason), {once: true}))
        ]);
        const Player = await loadPlayer();
        if (stream !== current) return;
        const data = await request('/streams/hls/' + encodeURIComponent(current.source) + '/start', {
          body: {session_id: current.session}, signal: startupSignal
        });
        if (stream !== current) return;
        if (!data.stream_token || !data.playlist_url?.startsWith('/api/v2/streams/hls/t/')) {
          throw new Error('BirdNET-Go did not return a live audio playlist.');
        }
        const sendHeartbeat = () => request('/streams/hls/heartbeat', {
          body: {stream_token: data.stream_token, session_id: current.session},
          signal: AbortSignal.any([streamSignal, AbortSignal.timeout(6000)])
        }).catch(() => {});
        sendHeartbeat();
        current.heartbeat = setInterval(sendHeartbeat, 20000);

        audio.addEventListener('playing', () => {
          if (stream !== current) return;
          message.textContent = 'Live · ' + source.selectedOptions[0].textContent;
          sound.disabled = false;
          if (current.frame == null) drawWaterfall(canvas, current);
        });
        audio.addEventListener('error', () => {
          if (stream === current) stop('Could not play the live audio stream. Try starting it again.');
        });
        timeout.addEventListener('abort', () => {
          if (stream === current && current.frame == null) stop('The live feed did not start in time. Try again.');
        }, {once: true});
        if (Player?.isSupported()) {
          current.player = new Player({backBufferLength: 8, maxBufferLength: 10});
          current.player.on(Player.Events.ERROR, (_, error) => {
            if (stream === current && error.fatal) stop('The live audio connection was interrupted. Try again.');
          });
          current.player.loadSource(data.playlist_url);
          current.player.attachMedia(audio);
        } else if (audio.canPlayType('application/vnd.apple.mpegurl')) {
          audio.src = data.playlist_url;
        } else {
          throw new Error('This browser cannot play the BirdNET-Go audio stream. Use Chromium on the Pi.');
        }
        await audio.play();
      } catch (error) {
        if (stream === current) stop(error.name === 'TimeoutError' ? 'The live feed timed out. Try again.' : error.message);
      }
    }

    start.addEventListener('click', () => {
      if (stream) stop();
      else begin().catch(error => stop(error.message));
    });
    sound.addEventListener('click', () => {
      if (!stream) return;
      stream.muted = !stream.muted;
      stream.gain.gain.value = stream.muted ? 0 : 1;
      sound.textContent = stream.muted ? 'Unmute audio' : 'Mute audio';
    });
    message.textContent = 'Looking for enabled microphones…';
    availableSources(AbortSignal.any([signal, AbortSignal.timeout(10000)])).then(sources => {
      if (signal.aborted) return;
      for (const info of sources) {
        const option = node('option', info.name || 'Microphone');
        option.value = info.id;
        source.append(option);
      }
      source.disabled = sources.length < 2;
      start.disabled = sources.length === 0;
      message.textContent = sources.length
        ? 'Press Start to display the live audio frequencies.'
        : 'No running audio source. Check the microphone in BirdNET-Go’s Audio settings.';
    }).catch(error => {
      if (!signal.aborted) message.textContent = error.name === 'TimeoutError'
        ? 'The microphone lookup timed out. Reopen this tab to retry.'
        : error.message;
    });

    const onPageHide = () => stop();
    window.addEventListener('pagehide', onPageHide, {once: true});
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      stop();
    };
  }

  window.GardenSpectrogram = {mount};
})();

