(() => {
  'use strict';

  const WEATHER_LOCATION = {latitude: 52.3676, longitude: 4.9041};
  const MINUTE = 60000;
  const HOUR = 60 * MINUTE;
  const RAIN_INTERVAL = 15 * MINUTE;
  const RAIN_HORIZON = 12 * HOUR;
  const RAIN_LEVELS = [6, 4, 2];
  const REFRESH_INTERVAL = 5 * MINUTE;
  // Demo rainfall rates in mm/h, grouped into four quarter-hours per hour.
  const DEMO_RAIN_RATES = [
    0.7, 1.1, 1.4, 1.2,
    0.9, 0.6, 0.3, 0.1,
    0, 0, 0, 0,
    0.2, 0.5, 0.9, 1.3,
    1.8, 1.6, 1.1, 0.7,
    0.4, 0.1, 0, 0,
    0, 0.2, 0.5, 0.8,
    1.1, 0.9, 0.5, 0.2,
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0
  ];
  const temperature = $('temperature');
  const weatherIcon = $('weather-icon');
  const weatherGlyph = $('weather-glyph');
  const rainPlot = $('rain-plot');
  const rainLabels = $('rain-labels');
  const rainStatus = $('rain-status');
  let weather;
  let refreshing = false;

  const conditions = {
    0: ['Clear sky', 'clear'],
    1: ['Mainly clear', 'partly'],
    2: ['Partly cloudy', 'partly'],
    3: ['Overcast', 'cloud'],
    45: ['Fog', 'fog'],
    48: ['Freezing fog', 'fog'],
    51: ['Light drizzle', 'rain'],
    53: ['Moderate drizzle', 'rain'],
    55: ['Dense drizzle', 'rain'],
    56: ['Light freezing drizzle', 'rain'],
    57: ['Dense freezing drizzle', 'rain'],
    61: ['Light rain', 'rain'],
    63: ['Moderate rain', 'rain'],
    65: ['Heavy rain', 'rain'],
    66: ['Light freezing rain', 'rain'],
    67: ['Heavy freezing rain', 'rain'],
    71: ['Light snow', 'snow'],
    73: ['Moderate snow', 'snow'],
    75: ['Heavy snow', 'snow'],
    77: ['Snow grains', 'snow'],
    80: ['Light rain showers', 'rain'],
    81: ['Moderate rain showers', 'rain'],
    82: ['Heavy rain showers', 'rain'],
    85: ['Light snow showers', 'snow'],
    86: ['Heavy snow showers', 'snow'],
    95: ['Thunderstorm', 'thunder'],
    96: ['Thunderstorm with light hail', 'thunder'],
    97: ['Heavy thunderstorm', 'thunder'],
    99: ['Thunderstorm with heavy hail', 'thunder']
  };
  const cloud = '<use href="#weather-cloud"/>';
  const raisedCloud = '<use href="#weather-cloud" transform="translate(0 -28)"/>';
  const glyphs = {
    cloud: '<use href="#weather-cloud" transform="translate(0 -14)"/>',
    fog: raisedCloud + '<path d="M23 86h100M36 99h74"/>',
    rain: raisedCloud + '<path d="m49 83-8 16m36-16-8 16m36-16-8 16"/>',
    snow: raisedCloud + '<path d="M48 86v16m-7-12 14 8m0-8-14 8m58-12v16m-7-12 14 8m0-8-14 8"/>',
    thunder: raisedCloud + '<path d="m78 75-14 17h15l-11 15"/>'
  };

  function renderCurrent(current) {
    const timestamp = current?.time * 1000;
    const fresh = Math.abs(Date.now() - timestamp) < 30 * MINUTE;
    const temp = current?.temperature_2m;
    const hasTemperature = fresh && Number.isFinite(temp);
    temperature.textContent = hasTemperature ? Math.round(temp) + '°C' : '—';
    const temperatureLabel = hasTemperature ? temp + '°C at ' + clockFmt.format(timestamp) : 'Temperature unavailable';
    temperature.setAttribute('aria-label', temperatureLabel);
    temperature.title = temperatureLabel;

    const [label, kind] = (fresh && conditions[current.weather_code]) || ['Weather conditions unavailable', null];
    const light = current?.is_day === 0 ? 'moon' : 'sun';
    const sky = '<use href="#weather-' + light + '"/>';
    const icons = {
      clear: '<use href="#weather-' + light + '" transform="translate(-24 9)"/>',
      partly: '<g mask="url(#weather-sun-mask)">' + sky + '</g>' + cloud
    };
    weatherGlyph.innerHTML = icons[kind] ?? glyphs[kind] ?? '';
    weatherIcon.setAttribute('aria-label', label);
  }

  function rainWindow(forecast, start, end) {
    const slices = [];
    let cursor = start;
    for (const [index, time] of (forecast?.time ?? []).entries()) {
      const intervalEnd = time * 1000;
      if (intervalEnd <= cursor) continue;
      const rain = forecast.rain?.[index];
      const showers = forecast.showers?.[index];
      if (intervalEnd - RAIN_INTERVAL > cursor || !Number.isFinite(rain) || !Number.isFinite(showers)) return null;
      const sliceEnd = Math.min(intervalEnd, end);
      // The source reports millimeters accumulated over the preceding 15 minutes.
      slices.push({start: cursor, end: sliceEnd, rate: (rain + showers) * HOUR / RAIN_INTERVAL});
      cursor = sliceEnd;
      if (cursor === end) return slices;
    }
    return null;
  }

  function renderRain() {
    const {width, height} = rainPlot.parentElement.getBoundingClientRect();
    if (!width || !height) return;
    const start = Date.now();
    const end = start + RAIN_HORIZON;
    const showSamples = !gardenDetections.hasDetections;
    const slices = showSamples
      ? DEMO_RAIN_RATES.map((rate, index) => ({
        start: start + index * RAIN_INTERVAL,
        end: start + (index + 1) * RAIN_INTERVAL,
        rate
      }))
      : rainWindow(weather?.minutely_15, start, end);
    rainPlot.toggleAttribute('hidden', !slices);
    rainLabels.toggleAttribute('hidden', !slices);
    rainStatus.hidden = Boolean(slices);
    if (!slices) {
      rainStatus.textContent = weather === undefined ? 'Loading rain forecast…' : 'Rain forecast unavailable';
      return;
    }
    rainStatus.textContent = '';

    const peak = Math.max(...slices.map(slice => slice.rate));
    const baseline = height * 0.83;
    const heavy = RAIN_LEVELS[0];
    // Keep the three intensity lines fixed and fit heavier peaks above them.
    const yFor = value => value <= heavy
      ? baseline - height * 0.6 * value / heavy
      : height * (0.23 - 0.11 * (value - heavy) / Math.max(2, peak - heavy));
    const xFor = time => (time - start) * width / RAIN_HORIZON;
    const f = number => number.toFixed(2);
    const hLine = (y, className) => '<line class="' + className + '" x1="0" x2="' + width + '" y1="' + f(y) + '" y2="' + f(y) + '"/>';
    const grid = [...rainLabels.children].map((label, i) => {
      const value = RAIN_LEVELS[i];
      const y = yFor(value);
      label.style.top = y / height * 100 + '%';
      label.title = value + ' mm/h';
      return hLine(y, 'grid-line');
    }).join('');
    let previousX = 0;
    let previousY = yFor(slices[0].rate);
    let line = 'M 0 ' + f(previousY);
    for (const slice of slices) {
      // Interpolate through the interval means with rounded joins that cannot overshoot.
      const x = xFor((slice.start + slice.end) / 2);
      const y = yFor(slice.rate);
      const mid = f((previousX + x) / 2);
      line += ' C ' + mid + ' ' + f(previousY) + ' ' + mid + ' ' + f(y) + ' ' + f(x) + ' ' + f(y);
      previousX = x;
      previousY = y;
    }
    line += ' H ' + f(width);
    const area = line + ' V ' + f(baseline) + ' H 0 Z';
    const spacing = width < 320 ? 4 : width < 560 ? 3 : 2;
    const labelInset = 6 + 3.7 * parseFloat(getComputedStyle(rainPlot).fontSize);
    const tickLength = Math.min(9, height * 0.045);
    const timeLabel = (x, label, anchor) => '<text class="axis-time" x="' + f(x) + '" y="' + f(height * 0.97) +
      '" text-anchor="' + anchor + '">' + label + '</text>';
    let labels = timeLabel(0, 'Now', 'start');
    let ticks = '';
    for (let time = Math.ceil(start / HOUR) * HOUR; time < end; time += HOUR) {
      const label = clockFmt.format(time);
      const x = xFor(time);
      const showLabel = Number(label.slice(0, 2)) % spacing === 0 && x > labelInset && x < width - labelInset;
      const y = baseline + tickLength * (showLabel ? 1 : 0.6);
      ticks += '<line class="rain-tick" x1="' + f(x) + '" x2="' + f(x) + '" y1="' + f(baseline) + '" y2="' + f(y) + '"/>';
      if (showLabel) labels += timeLabel(x, label, 'middle');
    }
    labels += timeLabel(width, clockFmt.format(end), 'end');

    rainPlot.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    rainPlot.setAttribute('aria-label', showSamples
      ? 'Sample light rain over the next 12 hours'
      : peak > 0
      ? 'Rain intensity for the next 12 hours, from light to heavy'
      : 'No rain forecast in the next 12 hours');
    const paths = peak > 0 ? '<path class="rain-fill" d="' + area + '"/><path class="rain-outline" d="' + line + '"/>' : '';
    const nowLine = '<line class="rain-now" x1="0" x2="0" y1="' + f(height * 0.13) + '" y2="' + f(baseline) + '"/>';
    rainPlot.innerHTML = grid + paths + nowLine + hLine(baseline, 'base-line') + ticks + labels;
  }

  function renderWeather() {
    const showSamples = !gardenDetections.hasDetections;
    renderCurrent(showSamples
      ? {time: Math.floor(Date.now() / 1000), temperature_2m: 13, weather_code: 61}
      : weather?.current);
    renderRain();
  }

  async function refresh() {
    if (!gardenDetections.hasDetections || refreshing) return;
    refreshing = true;
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      ...WEATHER_LOCATION,
      current: 'temperature_2m,weather_code,is_day',
      minutely_15: 'rain,showers',
      forecast_minutely_15: RAIN_HORIZON / RAIN_INTERVAL + 4,
      timeformat: 'unixtime'
    });
    try {
      const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(8000)});
      if (!response.ok) throw new Error('Weather request failed');
      weather = await response.json();
    } catch {
      weather = null;
    } finally {
      refreshing = false;
    }
    renderWeather();
  }

  new ResizeObserver(renderRain).observe(rainPlot.parentElement);
  gardenDetections.onChange(() => {
    renderWeather();
    refresh();
  });
  renderWeather();
  if (!forceDemoMode) setInterval(refresh, REFRESH_INTERVAL);
})();
