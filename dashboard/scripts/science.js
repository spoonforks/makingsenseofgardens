(() => {
  'use strict';

  const soilColor = '#426951';
  const weatherColor = '#38677e';
  const airQualityColor = '#8a5546';
  const metrics = [
    {key: 'soilMoisture', label: 'Soil moisture', unit: '%', digits: 0, floor: 0, color: soilColor},
    {key: 'soilTemperature', label: 'Soil temperature', unit: '°C', digits: 1, color: soilColor},
    {key: 'airTemperature', label: 'Air temperature', unit: '°C', digits: 1, color: weatherColor},
    {key: 'humidity', label: 'Air humidity', unit: '%', digits: 0, floor: 0, color: weatherColor},
    {key: 'pressure', label: 'Air pressure', unit: 'hPa', digits: 1, floor: 0, color: weatherColor},
    {key: 'co2', label: 'CO₂', title: 'Carbon dioxide (CO₂)', unit: 'ppm', digits: 0, floor: 0, color: airQualityColor},
    {key: 'voc', label: 'VOC index', note: 'Relative level of airborne chemicals', unit: '', digits: 0, floor: 0, color: airQualityColor},
    {key: 'pm', label: 'Particles', title: 'Airborne particles', unit: 'µg/m³', digits: 1, floor: 0, color: airQualityColor},
    {key: 'vpd', label: 'VPD', title: 'Vapor pressure deficit', note: 'Higher values mean greater drying potential', unit: 'kPa', digits: 2, floor: 0, color: weatherColor}
  ];
  const date = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'Europe/Amsterdam'
  });
  const dayMs = 86400000;
  const numberFormats = [0, 1, 2].map(maximumFractionDigits => ({
    value: new Intl.NumberFormat('en-GB', {maximumFractionDigits}),
    signed: new Intl.NumberFormat('en-GB', {maximumFractionDigits, signDisplay: 'exceptZero'})
  }));
  const view = $('science-view');
  const trend = $('science-trend');
  const range = $('science-range');
  const plot = $('science-plot');
  const pmSize = $('science-pm-size');
  const status = $('science-status');
  const useLiveReadings = !forceDemoMode && location.protocol !== 'file:';
  const cardList = [];
  let activeCard;
  let readings;
  let latest;
  let dailyReadings;
  let dataNote;
  let request;
  let chartPoints = [];
  let pointIndex;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function seriesKey(metric) {
    return metric.key === 'pm' ? pmSize.value : metric.key;
  }

  function readingLabel(value, metric) {
    const unit = metric.unit && (metric.unit === '%' ? '%' : ' ' + metric.unit);
    return numberFormats[metric.digits].value.format(value) + unit;
  }

  function pointPercent(index, count) {
    return count === 1 ? 50 : 100 * index / (count - 1);
  }

  function linePath(points, lower, upper) {
    return points.map(({value, position}, index) => {
      const x = 10 * position;
      const y = 100 * (upper - value) / (upper - lower);
      return (index === 0 ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2);
    }).join(' ');
  }

  function buildCards() {
    const cards = $('science-readings');
    for (const metric of metrics) {
      const button = element('button', null, 'science-card');
      button.type = 'button';
      button.setAttribute('aria-controls', trend.id);
      button.style.setProperty('--series-color', metric.color);
      const name = element('span', metric.label, 'science-card-name');
      const value = element('strong', null, 'science-card-value');
      const sparkline = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      sparkline.classList.add('science-sparkline');
      sparkline.setAttribute('viewBox', '0 0 1000 100');
      sparkline.setAttribute('preserveAspectRatio', 'none');
      sparkline.setAttribute('aria-hidden', 'true');
      const line = document.createElementNS(sparkline.namespaceURI, 'path');
      sparkline.append(line);
      button.append(name, value, sparkline);
      cards.append(button);
      const card = {metric, button, name, value, line};
      cardList.push(card);
      button.addEventListener('click', event => {
        activeCard.button.setAttribute('aria-pressed', 'false');
        activeCard = card;
        button.setAttribute('aria-pressed', 'true');
        drawTrend();
        if (event.detail && trend.getBoundingClientRect().top < view.getBoundingClientRect().top) {
          trend.scrollIntoView({block: 'start'});
        }
      });
    }
    activeCard = cardList[0];
    for (const card of cardList) card.button.setAttribute('aria-pressed', String(card === activeCard));
  }

  function seriesFor(key) {
    let points;
    if (dailyReadings) {
      points = [];
      for (const [day, samples] of dailyReadings) {
        let sum = 0;
        let count = 0;
        for (const sample of samples) {
          if (!Number.isFinite(sample[key])) continue;
          const weight = sample[key + 'Count'] ?? 1;
          sum += sample[key] * weight;
          count += weight;
        }
        if (count) points.push({timestamp: Date.parse(day), day, value: sum / count});
      }
    } else {
      points = readings.filter(sample => Number.isFinite(sample[key]))
        .map(sample => ({timestamp: sample.timestamp, value: sample[key]}));
    }
    const first = points[0]?.timestamp;
    const duration = points.at(-1)?.timestamp - first;
    return points.map((point, index) => ({
      ...point, position: duration > 0 ? 100 * (point.timestamp - first) / duration : pointPercent(index, points.length)
    }));
  }

  function drawCard({metric, name, value, line}) {
    const key = seriesKey(metric);
    const series = seriesFor(key);
    const valueNow = latest[key];
    if (metric.key === 'pm') name.textContent = pmSize.selectedOptions[0].textContent + ' particles';
    value.replaceChildren(Number.isFinite(valueNow) ? numberFormats[metric.digits].value.format(valueNow) : '—');
    if (metric.unit && Number.isFinite(valueNow)) value.append(element('small', metric.unit));

    if (series.length < 2) {
      line.setAttribute('d', '');
      return;
    }
    const values = series.map(sample => sample.value);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const padding = (high - low) * 0.1 || 1;
    line.setAttribute('d', linePath(series, low - padding, high + padding));
  }

  function chartScale(low, high, metric) {
    const precision = 10 ** -metric.digits;
    const rawStep = Math.max((high - low) / 3, precision);
    const magnitude = 10 ** Math.floor(Math.log10(rawStep));
    const step = Math.max(precision, [1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= rawStep) * magnitude);
    const lower = Math.max(metric.floor ?? -Infinity, Math.floor(low / step) * step);
    return {lower, upper: lower + 4 * step, step};
  }

  function drawTrend() {
    const {metric} = activeCard;
    const series = seriesFor(seriesKey(metric));
    const isPm = metric.key === 'pm';
    const title = metric.title ?? metric.label;
    const note = [metric.note, series.length && dataNote].filter(Boolean).join(' · ');
    trend.style.setProperty('--series-color', metric.color);
    $('science-metric-title').textContent = title;
    $('science-metric-note').textContent = note;
    $('science-metric-note').hidden = !note;
    $('science-pm-control').hidden = !isPm;
    $('science-unit').textContent = metric.unit || 'Index';
    const empty = !series.length;
    $('science-empty').hidden = !empty;
    $('science-chart').hidden = empty;
    $('science-stats').hidden = empty;
    $('science-point').hidden = empty;
    if (empty) {
      chartPoints = [];
      return;
    }

    const values = series.map(sample => sample.value);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const {lower, upper, step} = chartScale(low, high, metric);
    const path = linePath(series, lower, upper);
    $('science-line').setAttribute('d', path);
    $('science-area').setAttribute('d', values.length === 1 ? '' : path + ' L1000 100 L0 100Z');

    const yLabels = [];
    const xLabels = [];
    for (let tick = 0; tick <= 4; tick++) {
      const axisValue = Number((upper - step * tick).toFixed(3));
      const yLabel = element('span', countFmt.format(axisValue));
      yLabel.style.top = tick * 25 + '%';
      yLabels.push(yLabel);
    }
    const axisFormat = range.value === '1' ? clockFmt : date;
    const ticks = Math.min(5, series.length);
    const start = series[0].timestamp;
    const duration = series.at(-1).timestamp - start;
    for (let tick = 0; tick < ticks; tick++) {
      const position = pointPercent(tick, ticks);
      const xLabel = element('span', axisFormat.format(start + duration * position / 100));
      xLabel.style.left = position + '%';
      xLabels.push(xLabel);
    }
    $('science-y-labels').replaceChildren(...yLabels);
    $('science-x-labels').replaceChildren(...xLabels);

    const change = numberFormats[metric.digits].signed.format(values.at(-1) - values[0]);
    const changeUnit = metric.unit === '%' ? ' percentage points' : metric.unit && ' ' + metric.unit;
    $('science-stats').replaceChildren(
      ...[['Low', readingLabel(low, metric)], ['High', readingLabel(high, metric)], ['Net change', change + changeUnit]]
        .map(([label, value]) => {
          const item = element('div');
          item.append(element('dt', label), element('dd', value));
          return item;
        })
    );

    chartPoints = series.map(sample => ({
      ...sample,
      y: 100 * (upper - sample.value) / (upper - lower)
    }));
    plot.setAttribute('aria-label', (isPm ? pmSize.selectedOptions[0].textContent : title) + ' trend readings');
    plot.setAttribute('aria-valuemax', chartPoints.length - 1);
    pointIndex = -1;
    setPoint(chartPoints.length - 1);
  }

  function setPoint(index) {
    const last = chartPoints.length - 1;
    index = Math.max(0, Math.min(last, index));
    if (pointIndex === index) return;
    pointIndex = index;
    const {value, timestamp, day, y, position} = chartPoints[index];
    const valueLabel = readingLabel(value, activeCard.metric);
    const timeLabel = day ? date.format(timestamp) : date.format(timestamp) + ' · ' + clockFmt.format(timestamp);
    $('science-point-value').textContent = valueLabel;
    $('science-point-time').textContent = timeLabel;
    $('science-point-time').dateTime = day ?? new Date(timestamp).toISOString();
    $('science-marker').style.setProperty('--point-x', position + '%');
    $('science-marker').style.setProperty('--point-y', y + '%');
    plot.setAttribute('aria-valuenow', index);
    plot.setAttribute('aria-valuetext', valueLabel + ' on ' + timeLabel);
  }

  function pointFromPointer(event) {
    const {left, width} = plot.getBoundingClientRect();
    if (!width || !chartPoints.length) return;
    const position = 100 * (event.clientX - left) / width;
    let nearest = 0;
    for (let index = 1; index < chartPoints.length; index++) {
      if (Math.abs(chartPoints[index].position - position) < Math.abs(chartPoints[nearest].position - position)) nearest = index;
    }
    setPoint(nearest);
  }

  plot.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse') pointFromPointer(event);
  });
  plot.addEventListener('click', pointFromPointer);
  plot.addEventListener('keydown', event => {
    if (!chartPoints.length) return;
    const last = chartPoints.length - 1;
    const pageStep = Math.max(1, Math.round(last / 10));
    const positions = {
      ArrowLeft: pointIndex - 1, ArrowDown: pointIndex - 1,
      ArrowRight: pointIndex + 1, ArrowUp: pointIndex + 1,
      PageDown: pointIndex - pageStep, PageUp: pointIndex + pageStep,
      Home: 0, End: last
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    setPoint(positions[event.key]);
  });

  function renderReadings(samples, newest, firstDay, period) {
    if (!cardList.length) buildCards();
    latest = newest;
    readings = firstDay ? samples.filter(sample => sample.day >= firstDay) : samples;
    dailyReadings = null;
    if (period === '90' || period === 'all') {
      dailyReadings = new Map();
      for (const sample of readings) {
        if (!dailyReadings.has(sample.day)) dailyReadings.set(sample.day, []);
        dailyReadings.get(sample.day).push(sample);
      }
    }
    dataNote = dailyReadings ? 'Daily averages' : newest.device_id && period !== '1' ? 'Hourly averages' : '';
    status.textContent = newest.device_id ? 'Sensor data · ' + newest.device_id : 'Sample data';
    cardList.forEach(drawCard);
    drawTrend();
  }

  async function show() {
    const period = range.value;
    const today = Date.parse(dateKeyFmt.format(Date.now()));
    const midnight = today - (Number(period) - 1) * dayMs;
    const firstDay = period === 'all' ? null : new Date(midnight).toISOString().slice(0, 10);
    request?.abort();

    if (useLiveReadings) {
      const current = new AbortController();
      request = current;
      // Fetch through the local midnight boundary and trim in Amsterdam time below.
      const since = firstDay ? Math.max(0, midnight - dayMs / 2) : 0;
      const resolution = period === '1' ? 'raw' : 'hourly';
      try {
        const response = await fetch(`/api/sensors/readings?since=${since}&resolution=${resolution}`, {
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(6000)])
        });
        if (!response.ok) throw new Error('Sensor history unavailable');
        const {latest: newest, readings: samples} = await response.json();
        if (current.signal.aborted || view.hidden) return;
        if (newest) {
          const dated = samples.map(sample => ({...sample, day: dateKeyFmt.format(sample.timestamp)}));
          renderReadings(dated, newest, firstDay, period);
          return;
        }
      } catch {
        if (current.signal.aborted || view.hidden) return;
      } finally {
        if (request === current) request = null;
      }
    }

    const samples = scienceSamples();
    renderReadings(samples, samples.at(-1), firstDay, period);
  }

  const header = view.querySelector('.analytics-header');
  const page = header.parentElement;
  new ResizeObserver(() => {
    if (view.hidden) return;
    const topGap = trend.getBoundingClientRect().top - page.getBoundingClientRect().top;
    page.style.setProperty('--science-bottom-gap', topGap + 'px');
  }).observe(header);

  range.addEventListener('change', show);
  pmSize.addEventListener('change', () => {
    drawCard(activeCard);
    drawTrend();
  });
  window.GardenScience = {show};
  if (!view.hidden) show();
  if (useLiveReadings) setInterval(() => { if (!view.hidden && !request) show(); }, 60000);
})();
