(() => {
  'use strict';

  const pages = {
    summary: 'Summary',
    species: 'Species',
    activity: 'Activity patterns',
    trends: 'Trends',
    nocturnal: 'Nocturnal activity',
    biodiversity: 'Biodiversity',
    spectrogram: 'Live spectrogram'
  };
  const analyticsView = $('overview-view');
  const content = $('analytics-content');
  const status = $('analytics-status');
  const period = $('analytics-range');
  const refresh = $('analytics-refresh');
  const shortDate = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'Europe/Amsterdam'
  });
  const fullDate = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Amsterdam'
  });
  const monthDate = new Intl.DateTimeFormat('en-GB', {month: 'short', year: '2-digit', timeZone: 'UTC'});
  const percentage = new Intl.NumberFormat('en-GB', {style: 'percent', maximumFractionDigits: 0});
  const compactCount = new Intl.NumberFormat('en-GB', {notation: 'compact', maximumFractionDigits: 1});
  const palette = ['#527991', '#9f574a', '#ac813b', '#6a7957', '#856879'];
  const hourLabels = Array.from({length: 24}, (_, i) => String(i).padStart(2, '0') + ':00');
  const catalog = byScientificName;
  const sampleRequests = new WeakSet();
  let activeHash = null;
  let request = null;
  let stopSpectrogram = null;

  class BirdnetUnavailable extends Error {}

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function link(text, href, className) {
    const node = element('a', text, className);
    node.href = href;
    return node;
  }

  function svg(tag, attributes = {}, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text != null) node.textContent = text;
    return node;
  }

  function displayDate(value, formatter = fullDate) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? formatter.format(date) : '—';
  }

  function displayTime(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime())
      ? displayDate(value, shortDate) + ' · ' + clockFmt.format(date)
      : '—';
  }

  function count(value) {
    return value == null ? '—' : countFmt.format(value);
  }

  function detectionCount(value) {
    return count(value) + (value === 1 ? ' detection' : ' detections');
  }

  function confidence(value) {
    return value == null ? '—' : percentage.format(value);
  }

  function daysInPeriod(value, lifetime) {
    const today = dateKeyFmt.format(new Date());
    const dayMs = 86400000;
    const last = Date.parse(today);
    let first = last - (Number(value) - 1) * dayMs;
    if (value === 'all') {
      let earliest = today;
      for (const row of lifetime) {
        const heard = Date.parse(row.first_heard);
        if (!Number.isFinite(heard)) continue;
        const date = dateKeyFmt.format(heard);
        if (date < earliest) earliest = date;
      }
      first = Date.parse(earliest);
    }
    return Array.from({length: (last - first) / dayMs + 1}, (_, index) =>
      new Date(first + index * dayMs).toISOString().slice(0, 10));
  }

  function parameters(dates) {
    return {start_date: dates[0], end_date: dates.at(-1)};
  }

  async function json(path, params = {}, signal) {
    if (sampleRequests.has(signal)) return sampleAnalytics(path, params);
    const query = new URLSearchParams(params);
    let response;
    try {
      response = await fetch(birdnetApi(path) + (query.size ? '?' + query : ''), {
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
      });
    } catch (error) {
      if (error instanceof TypeError || error.name === 'TimeoutError') {
        throw new BirdnetUnavailable('Could not reach BirdNET-Go.');
      }
      throw error;
    }
    if (!response.ok) {
      if (response.status >= 500) throw new BirdnetUnavailable('BirdNET-Go returned HTTP ' + response.status + '.');
      if (response.status === 401 || response.status === 403) {
        throw new Error('BirdNET-Go is restricting access to this data.');
      }
      throw new Error('BirdNET-Go returned HTTP ' + response.status + '.');
    }
    return response.json();
  }

  function speciesLabel(scientificName, commonName) {
    return catalog.get(scientificName)?.nl || commonName || scientificName;
  }

  function artwork(scientificName, tryFutureArt = false) {
    const bird = catalog.get(scientificName);
    if (!bird && !tryFutureArt) return null;
    const img = element('img', null, 'analytics-art');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', () => img.remove(), {once: true});
    img.src = speciesArtwork(scientificName);
    return img;
  }

  function metrics(items) {
    const list = element('dl', null, 'analytics-metrics');
    for (const [label, value] of items) {
      const entry = element('div', null, 'analytics-metric');
      entry.append(element('dt', label), element('dd', value));
      list.append(entry);
    }
    return list;
  }

  function panel(title, note) {
    const section = element('section', null, 'analytics-panel');
    if (title) section.append(element('h2', title));
    if (note) section.append(element('p', note, 'analytics-note'));
    return section;
  }

  function empty(message) {
    return element('p', message, 'analytics-empty');
  }

  function gridTable(headers, rows) {
    const container = element('div', null, 'analytics-scroll-table');
    const table = element('table', null, 'analytics-table');
    const head = table.createTHead().insertRow();
    for (const label of headers) {
      const cell = element('th', label);
      cell.scope = 'col';
      head.append(cell);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const value of row) {
        const cell = tr.insertCell();
        if (value instanceof Node) cell.append(value);
        else cell.textContent = value;
      }
    }
    container.append(table);
    return container;
  }

  function pager() {
    const nav = element('div', null, 'analytics-pagination');
    const previous = element('button', '‹');
    previous.type = 'button';
    previous.setAttribute('aria-label', 'Previous page');
    const next = element('button', '›');
    next.type = 'button';
    next.setAttribute('aria-label', 'Next page');
    const label = element('span', null, 'analytics-note');
    label.setAttribute('role', 'status');
    nav.append(previous, label, next);
    function update(page, pages) {
      nav.hidden = pages <= 1;
      previous.disabled = page <= 1;
      next.disabled = page >= pages;
      label.textContent = page + ' / ' + pages;
      label.setAttribute('aria-label', 'Page ' + page + ' of ' + pages);
    }
    return {nav, previous, next, label, update};
  }

  function paginate(size, result, render) {
    const controls = pager();
    let rows = [];
    let page = 1;
    function draw() {
      const start = (page - 1) * size;
      result.replaceChildren(...render(rows.slice(start, start + size)));
      controls.update(page, Math.ceil(rows.length / size));
    }
    controls.previous.addEventListener('click', () => { page -= 1; draw(); });
    controls.next.addEventListener('click', () => { page += 1; draw(); });
    return {
      nav: controls.nav,
      reset(items) {
        rows = items;
        page = 1;
        draw();
      }
    };
  }

  function appendPagedTable(section, headers, rows, size, message) {
    const heading = element('div', null, 'analytics-table-heading');
    heading.append(section.firstElementChild);
    const result = element('div');
    const pages = paginate(size, result, items => [items.length ? gridTable(headers, items) : empty(message)]);
    heading.append(pages.nav);
    section.append(heading, result);
    pages.reset(rows);
  }

  function legend(groups) {
    const key = element('div', null, 'analytics-legend');
    groups.forEach((group, index) => {
      const item = element('span', group.label, 'analytics-key');
      item.style.setProperty('--key-color', group.color || palette[index % palette.length]);
      key.append(item);
    });
    return key;
  }

  function plot(title, labels, groups, options = {}) {
    const section = panel(options.showTitle === false ? null : title, options.note);
    const finite = groups.flatMap(group => group.values.filter(Number.isFinite));
    if (!finite.length || !labels.length) {
      section.append(empty('No observations in this period.'));
      return section;
    }
    const low = Math.min(0, ...finite);
    const high = Math.max(1, ...finite);
    const step = Math.max(1, Math.ceil((high - low) / 4));
    const bottom = Math.floor(low / step) * step;
    const top = Math.ceil(high / step) * step;
    const W = 720, H = 224, left = 85, right = 41, upper = 15, base = 190;
    const width = W - left - right;
    const slot = options.bars ? width / labels.length : width / Math.max(1, labels.length - 1);
    const x = index => left + (options.bars ? index + .5 : (labels.length === 1 ? .5 : index)) * slot;
    const y = value => base - (value - bottom) / (top - bottom) * (base - upper);
    const figure = svg('svg', {viewBox: '0 0 ' + W + ' ' + H, class: 'analytics-chart', role: 'img', 'aria-label': title});
    figure.append(svg('title', {}, title));

    for (let value = bottom; value <= top; value += step) {
      figure.append(
        svg('line', {x1: left, x2: W - right, y1: y(value), y2: y(value), class: value === 0 ? 'chart-axis' : 'chart-grid'}),
        svg('text', {x: left - 8, y: y(value) + 6, 'text-anchor': 'end'},
          Math.abs(value) >= 10000 ? compactCount.format(value) : count(value))
      );
    }
    const labelsToShow = Math.min(6, labels.length);
    const indices = new Set(Array.from({length: labelsToShow}, (_, i) =>
      Math.round(i * (labels.length - 1) / Math.max(1, labelsToShow - 1))
    ));
    for (const index of indices) {
      figure.append(svg('text', {
        x: x(index), y: base + 24, 'text-anchor': 'middle'
      }, labels[index]));
    }

    groups.forEach((group, seriesIndex) => {
      const color = group.color || palette[seriesIndex % palette.length];
      const barWidth = slot * .75 / groups.length;
      let path = '', drawing = false;
      group.values.forEach((value, i) => {
        if (!Number.isFinite(value)) {
          drawing = false;
          return;
        }
        const tip = group.label + ' · ' + labels[i] + ' · ' + count(value);
        if (options.bars) {
          const bar = svg('rect', {
            x: x(i) - slot * .375 + seriesIndex * barWidth, width: barWidth,
            y: Math.min(y(value), y(0)), height: Math.abs(y(value) - y(0)), rx: 2, fill: color
          });
          bar.append(svg('title', {}, tip));
          figure.append(bar);
        } else {
          path += (drawing ? ' L ' : ' M ') + x(i) + ' ' + y(value);
          drawing = true;
          const point = svg('circle', {
            cx: x(i), cy: y(value), r: labels.length < 40 ? 3 : 2, fill: color
          });
          point.append(svg('title', {}, tip));
          figure.append(point);
        }
      });
      if (path) figure.append(svg('path', {d: path, class: 'chart-series', stroke: color, 'pointer-events': 'none'}));
    });
    section.append(figure);
    if (groups.length > 1 || options.legend) section.append(legend(groups));
    return section;
  }

  function dateAxis(dates) {
    const unit = dates.length > 1095 ? 'year' : dates.length > 90 ? 'month' : 'day';
    const length = {year: 4, month: 7, day: 10}[unit];
    const buckets = new Map();
    for (const date of dates) {
      const key = date.slice(0, length);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(date);
    }
    const groups = [...buckets.values()];
    const labels = groups.map(([date]) => {
      if (unit === 'year') return date.slice(0, 4);
      return displayDate(date, unit === 'month' ? monthDate : shortDate);
    });
    return {unit, groups, labels};
  }

  const sum = values => values.reduce((total, value) => total + value, 0);

  function dateValues(rows, axis, {field = 'count', aggregate = sum, missing = 0} = {}) {
    const values = new Map((rows || []).map(row => [row.date, row[field]]));
    return axis.groups.map(group => aggregate(group.map(date => values.get(date) ?? missing)));
  }

  async function detectionSeries(dates, signal, species) {
    const params = parameters(dates);
    if (species) params.species = species;
    if (dates.length === 1) {
      const hourly = await json('/analytics/time/distribution/hourly', params, signal);
      const byHour = new Map(hourly.map(row => [row.hour, row.count]));
      const values = hourLabels.map((_, hour) => byHour.get(hour) ?? 0);
      return {labels: hourLabels, values, total: sum(values), unit: 'hour'};
    }
    const axis = dateAxis(dates);
    const result = await json(species ? '/analytics/time/daily/batch' : '/analytics/time/daily', params, signal);
    const series = species ? result[species] : result;
    const values = dateValues(series?.data, axis);
    return {labels: axis.labels, values, total: series?.total ?? sum(values), unit: axis.unit};
  }

  function detectionTable(rows, {showSpecies = false, showAudio = false} = {}) {
    const headers = [...(showSpecies ? ['Species'] : []), 'Heard', 'Confidence', ...(showAudio ? ['Recording'] : [])];
    return gridTable(headers, rows.map(row => {
      const when = element('time', displayTime(row.timestamp));
      if (row.timestamp) when.dateTime = row.timestamp;
      let recording = '—';
      if (showAudio && row.clipName && Number.isInteger(row.id)) {
        recording = element('audio');
        recording.controls = true;
        recording.preload = 'none';
        recording.src = birdnetApi('/audio/' + row.id);
        recording.setAttribute('aria-label', 'Recording from ' + displayTime(row.timestamp));
        recording.addEventListener('error', () => recording.replaceWith(document.createTextNode('Unavailable')));
      }
      return [
        ...(showSpecies ? [link(speciesLabel(row.scientificName, row.commonName), speciesHref(row.scientificName))] : []),
        when, confidence(row.confidence), ...(showAudio ? [recording] : [])
      ];
    }));
  }

  async function showSummary(dates, signal, lifetime) {
    const params = parameters(dates);
    const [species, daily, detections] = await Promise.all([
      lifetime ?? json('/analytics/species/summary', params, signal),
      detectionSeries(dates, signal),
      json('/detections', {...params, limit: 12}, signal)
    ]);
    const latest = detections.data.filter(row => row.verified !== 'false_positive').slice(0, 6);
    const leader = [...species].sort((a, b) => b.count - a.count)[0];
    const stats = metrics([
      ['Detections', count(daily.total)], ['Species heard', count(species.length)],
      ['Last heard', displayTime(latest[0]?.timestamp)]
    ]);
    const recent = panel('Recent detections');
    recent.append(latest.length ? detectionTable(latest, {showSpecies: true}) : empty('No detections in this period.'));
    const side = element('div', null, 'analytics-stack');
    if (leader) {
      const most = panel('Most heard');
      const feature = element('div', null, 'analytics-feature');
      const art = artwork(leader.scientific_name, true);
      if (art) feature.append(art);
      const label = element('div');
      label.append(
        link(speciesLabel(leader.scientific_name, leader.common_name), speciesHref(leader.scientific_name)),
        element('p', detectionCount(leader.count), 'analytics-note')
      );
      feature.append(label);
      most.append(feature);
      side.append(most);
    }
    side.append(plot('Detections by ' + daily.unit, daily.labels, [
      {label: 'Detections', values: daily.values}
    ], {bars: true}));
    const split = element('div', null, 'analytics-summary-grid');
    split.append(recent, side);
    return [stats, split];
  }

  async function showSpecies(dates, signal, lifetime) {
    const rows = lifetime ?? await json('/analytics/species/summary', parameters(dates), signal);
    const controls = element('div', null, 'analytics-filter');
    const search = element('input');
    search.type = 'search';
    search.id = 'species-search';
    search.placeholder = 'Common or scientific name';
    const label = element('label', 'Find a species');
    label.htmlFor = search.id;
    controls.append(label, search);
    const list = element('div', null, 'analytics-species-list');
    const results = element('div');
    const items = [...rows].sort((a, b) => b.count - a.count).map(row => {
      const name = speciesLabel(row.scientific_name, row.common_name);
      const item = link(null, speciesHref(row.scientific_name), 'analytics-species-row');
      const art = artwork(row.scientific_name, true);
      if (art) item.append(art);
      const copy = element('div');
      copy.append(
        element('strong', name),
        element('p', row.scientific_name, 'analytics-latin'),
        element('p', 'Last heard ' + displayTime(row.last_heard), 'analytics-note')
      );
      item.append(copy, element('span', count(row.count), 'analytics-count'));
      return {item, text: [name, row.common_name, row.scientific_name].join(' ').toLowerCase()};
    });
    const pages = paginate(8, results, visible => {
      if (visible.length) {
        list.replaceChildren(...visible.map(({item}) => item));
        return [list];
      }
      return [empty(search.value.trim() ? 'No matching species.' : 'No species heard in this period.')];
    });
    function filter() {
      const match = search.value.trim().toLowerCase();
      pages.reset(items.filter(({text}) => text.includes(match)));
    }
    search.addEventListener('input', filter);
    filter();
    return [controls, results, pages.nav];
  }

  async function showProfile(scientificName, dates, signal, allSpecies) {
    const batchSize = 5;
    const historyParams = {species: scientificName, limit: batchSize};
    const [lifetime, firstPage, historyChart] = await Promise.all([
      allSpecies ?? json('/analytics/species/summary', {}, signal),
      json('/detections', historyParams, signal),
      detectionSeries(dates, signal, scientificName)
    ]);
    const record = lifetime.find(row => row.scientific_name === scientificName);
    const bird = catalog.get(scientificName);
    const common = record?.common_name || firstPage.data[0]?.commonName;
    const hero = element('div', null, 'analytics-profile-hero');
    const art = artwork(scientificName, true);
    if (art) hero.append(art);
    const description = element('div');
    description.append(
      element('h2', speciesLabel(scientificName, common)),
      element('p', [bird?.en, scientificName].filter(Boolean).join(' · '), 'analytics-latin')
    );
    if (bird) description.append(element('p', bird.description, 'analytics-profile-copy'));
    hero.append(description);
    const totals = metrics([
      ['Lifetime detections', count(record?.count ?? 0)],
      ['First heard', displayDate(record?.first_heard)],
      ['Last heard', displayTime(record?.last_heard)],
      ['Average confidence', confidence(record?.avg_confidence)]
    ]);
    const history = panel();
    const heading = element('div', null, 'analytics-history-heading');
    heading.append(element('h2', 'Detection history'), link('← All species', '#analytics/species', 'analytics-back'));
    const results = element('div');
    const pagination = pager();
    history.append(heading, results, pagination.nav);

    let page = firstPage;
    function drawPage() {
      const rows = page.data || [];
      results.replaceChildren(rows.length
        ? detectionTable(rows, {showAudio: true})
        : empty('No recorded detections for this species yet.'));
      pagination.update(page.current_page, page.total_pages);
    }
    async function move(direction) {
      pagination.previous.disabled = pagination.next.disabled = true;
      const offset = Math.max(0, page.offset + direction * batchSize);
      try {
        const result = await json('/detections', {...historyParams, offset}, signal);
        if (signal.aborted) return;
        page = result;
        drawPage();
      } catch {
        if (signal.aborted) return;
        drawPage();
        pagination.label.removeAttribute('aria-label');
        pagination.label.textContent = 'Could not load that page.';
      }
    }
    pagination.previous.addEventListener('click', () => move(-1));
    pagination.next.addEventListener('click', () => move(1));
    drawPage();
    const trend = plot('Detections by ' + historyChart.unit, historyChart.labels, [
      {label: 'Detections', values: historyChart.values}
    ], {bars: true});
    const overview = element('div', null, 'analytics-stack');
    overview.append(hero, totals, trend);
    return [overview, history];
  }

  function heatmap(data) {
    const axis = dateAxis(data.dates ?? []);
    const section = panel('Activity by ' + (axis.unit === 'day' ? 'date' : axis.unit) + ' and time',
      'Darker cells show more detections (' + data.slotResolutionMinutes + '-min intervals)');
    if (!axis.labels.length) {
      section.append(empty('No observations in this period.'));
      return section;
    }
    const left = 86, top = 12, width = 618, baseline = 190;
    const slots = 1440 / data.slotResolutionMinutes;
    const rowHeight = (baseline - top) / axis.labels.length;
    const slotWidth = width / slots;
    const figure = svg('svg', {
      viewBox: '0 0 720 224', role: 'img',
      class: 'analytics-chart', 'aria-label': 'Detection heatmap by date and time'
    });
    figure.append(svg('rect', {x: left, y: top, width, height: baseline - top, fill: '#e8ddca'}));
    const groupByDate = new Map();
    axis.groups.forEach((dates, index) => dates.forEach(date => groupByDate.set(date, index)));
    const cells = new Map();
    data.cells.count.forEach((value, i) => {
      const row = groupByDate.get(data.dates[data.cells.dateIndex[i]]);
      const key = row * slots + data.cells.slot[i];
      cells.set(key, (cells.get(key) ?? 0) + value);
    });
    let max = 1;
    for (const value of cells.values()) max = Math.max(max, value);
    for (const [key, value] of cells) {
      const row = Math.floor(key / slots), slot = key % slots;
      const cell = svg('rect', {
        x: left + slot * slotWidth, y: top + row * rowHeight,
        width: slotWidth, height: rowHeight, fill: palette[0],
        opacity: .2 + .8 * Math.sqrt(value / max)
      });
      const minutes = slot * data.slotResolutionMinutes;
      cell.append(svg('title', {}, axis.labels[row] + ' · ' + clockLabel(minutes) + ' · ' + count(value)));
      figure.append(cell);
    }
    const rowStep = Math.max(1, Math.ceil(axis.labels.length / 5));
    axis.labels.forEach((label, i) => {
      if (i % rowStep === 0) figure.append(svg('text', {
        x: left - 7, y: Math.max(18, top + (i + .5) * rowHeight + 6), 'text-anchor': 'end'
      }, label));
    });
    for (const hour of [0, 6, 12, 18, 24]) {
      const x = left + width * hour / 24;
      figure.append(
        svg('line', {x1: x, x2: x, y1: top, y2: baseline, stroke: '#f9f3e8', 'pointer-events': 'none'}),
        svg('text', {x, y: baseline + 23, 'text-anchor': hour === 0 ? 'start' : hour === 24 ? 'end' : 'middle'}, hour + ':00')
      );
    }
    section.append(figure);
    return section;
  }

  async function showActivity(dates, signal) {
    const params = parameters(dates);
    const [hourly, heat, bySpecies, dawn] = await Promise.all([
      json('/analytics/time/distribution/hourly', params, signal),
      json('/analytics/time/heatmap', params, signal),
      json('/analytics/time/distribution/species', {...params, limit: 4}, signal),
      json('/analytics/time/dawn-onset', params, signal)
    ]);
    const hourlyChart = plot('Detections by hour', hourLabels, [
      {label: 'Detections', values: hourly.map(row => row.count)}
    ], {bars: true, note: 'Amsterdam time'});
    const speciesChart = plot('When each species calls', hourLabels, bySpecies.map(row => ({
      label: speciesLabel(row.scientificName, row.commonName), values: row.buckets
    })), {legend: true});
    const axis = dateAxis(dates);
    const onset = dateValues(dawn, axis, {
      field: 'onsetRelMinutes', missing: null,
      aggregate: values => {
        const observed = values.filter(Number.isFinite);
        return observed.length ? Math.round(sum(observed) / observed.length) : null;
      }
    });
    const chorus = plot(axis.unit === 'day' ? 'Dawn chorus onset' : 'Mean dawn onset by ' + axis.unit, axis.labels, [
      {label: 'Minutes from civil dawn', values: onset}
    ], {bars: dates.length === 1, note: 'Minutes before (−) or after (+) civil dawn'});
    return [hourlyChart, heatmap(heat), speciesChart, chorus];
  }

  async function showTrends(dates, signal, lifetime) {
    const params = parameters(dates);
    const [daily, annual, species] = await Promise.all([
      detectionSeries(dates, signal),
      json('/analytics/time/year-over-year', {date: dates.at(-1)}, signal),
      lifetime ?? json('/analytics/species/summary', params, signal)
    ]);
    const groups = [{label: 'Detections', values: daily.values}];
    if (daily.unit === 'day') {
      const average = daily.values.map((_, index) => {
        const window = daily.values.slice(Math.max(0, index - 6), index + 1);
        return Math.round(sum(window) / window.length * 10) / 10;
      });
      groups.push({label: '7-day average', values: average});
    }
    const dailyChart = plot('Detections by ' + daily.unit, daily.labels, groups, {bars: daily.unit === 'hour'});
    const yearChart = plot('Year over year', annual.points.map(row => displayDate(row.date, shortDate)), [
      {label: String(annual.currentYear), values: annual.points.map(row => row.thisYear)},
      {label: String(annual.previousYear), values: annual.points.map(row => row.lastYear)}
    ], {note: 'Cumulative detections through the same calendar day'});
    const section = panel('Species trend');
    section.classList.add('analytics-trend-species');
    if (!species.length) {
      section.append(empty('No species heard in this period.'));
      return [dailyChart, yearChart, section];
    }
    const select = element('select');
    select.id = 'trend-species';
    const options = [...species].sort((a, b) => b.count - a.count);
    for (const row of options) {
      const option = element('option', speciesLabel(row.scientific_name, row.common_name));
      option.value = row.scientific_name;
      select.append(option);
    }
    const filter = element('div', null, 'analytics-filter');
    select.setAttribute('aria-label', 'Species for trend chart');
    filter.append(select);
    const result = element('div', null, 'analytics-trend-result');
    section.append(filter, result);
    let serial = 0;
    async function loadSpecies() {
      const version = ++serial;
      const scientificName = select.value;
      const name = select.selectedOptions[0].textContent;
      result.replaceChildren(element('p', 'Loading species trend…', 'analytics-note'));
      try {
        const series = await detectionSeries(dates, signal, scientificName);
        if (signal.aborted || version !== serial) return;
        const chart = plot(name + ' detections by ' + series.unit, series.labels, [
          {label: name, values: series.values}
        ], {bars: true, showTitle: false});
        result.replaceChildren(...chart.childNodes);
      } catch {
        if (!signal.aborted && version === serial) result.replaceChildren(empty('Could not load this species trend.'));
      }
    }
    select.addEventListener('change', loadSpecies);
    loadSpecies();
    return [dailyChart, yearChart, section];
  }

  function clockLabel(minutes) {
    return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
  }

  function nightClock(hourly, sun, spansMultipleDays) {
    const section = panel('Nocturnal clock', sun.available
      ? 'Shaded arc shows civil night on ' + displayDate(sun.date, shortDate) + (spansMultipleDays ? ' (mid-period).' : '.')
      : 'Sun times are unavailable for this station.');
    const figure = svg('svg', {
      viewBox: '0 0 360 326', class: 'analytics-chart night-clock',
      role: 'img', 'aria-label': '24-hour clock of bird detections'
    });
    const center = [180, 163];
    const point = (minutes, radius) => {
      const angle = minutes / 1440 * 2 * Math.PI - Math.PI / 2;
      return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
    };
    figure.append(svg('circle', {cx: center[0], cy: center[1], r: 106, fill: '#ece0cd', stroke: '#ccbfac'}));
    if (sun.available) {
      const from = point(sun.civilDusk, 96);
      const to = point(sun.civilDawn, 96);
      const largeArc = 1440 - sun.civilDusk + sun.civilDawn > 720 ? 1 : 0;
      figure.append(svg('path', {
        d: 'M ' + from.join(' ') + ' A 96 96 0 ' + largeArc + ' 1 ' + to.join(' '),
        fill: 'none', stroke: palette[0], 'stroke-width': 20, opacity: '.24'
      }));
    }
    figure.append(svg('circle', {cx: center[0], cy: center[1], r: 53, fill: '#f7f0e4', stroke: '#ccbfac'}));
    const highest = Math.max(1, ...hourly.map(row => row.count));
    for (const row of hourly) {
      const minutes = row.hour * 60 + 30;
      const [x1, y1] = point(minutes, 65);
      const [x2, y2] = point(minutes, 69 + 32 * row.count / highest);
      const mark = svg('line', {
        x1, y1, x2, y2, stroke: row.count ? palette[0] : '#a89984',
        'stroke-width': row.count ? 8 : 2, 'stroke-linecap': 'round'
      });
      mark.append(svg('title', {}, hourLabels[row.hour] + ' · ' + detectionCount(row.count)));
      figure.append(mark);
    }
    for (const hour of [0, 6, 12, 18]) {
      const [x, y] = point(hour * 60, 132);
      figure.append(svg('text', {x, y: y + 5, 'text-anchor': 'middle'}, hourLabels[hour]));
    }
    const total = hourly.reduce((sum, row) => sum + row.count, 0);
    figure.append(
      svg('text', {x: center[0], y: center[1] + 1, 'text-anchor': 'middle', class: 'night-count'}, count(total)),
      svg('text', {x: center[0], y: center[1] + 20, 'text-anchor': 'middle'}, total === 1 ? 'detection' : 'detections')
    );
    section.append(figure);
    return section;
  }

  async function showNocturnal(dates, signal) {
    const params = parameters(dates);
    const [hourly, sun] = await Promise.all([
      json('/analytics/time/distribution/hourly', params, signal),
      json('/analytics/sun', params, signal)
    ]);
    const nightHours = sun.available ? hourly.filter(row =>
      (row.hour + 1) * 60 <= sun.civilDawn || row.hour * 60 >= sun.civilDusk
    ) : [];
    const busyHours = [...nightHours].filter(row => row.count > 0).sort((a, b) => b.count - a.count);
    const totals = metrics([
      ['Detections in full night hours', sun.available ? count(nightHours.reduce((sum, row) => sum + row.count, 0)) : '—'],
      ['Civil dusk', sun.available ? clockLabel(sun.civilDusk) : '—'],
      ['Civil dawn', sun.available ? clockLabel(sun.civilDawn) : '—']
    ]);
    const busiest = panel('Night activity by hour');
    appendPagedTable(busiest, ['Hour', 'Detections'], busyHours.map(row => [
      hourLabels[row.hour], count(row.count)
    ]), 7, sun.available ? 'No detections in full night hours.' : 'Sun times are needed to identify night hours.');
    const side = element('div', null, 'analytics-stack');
    side.append(totals, busiest);
    return [nightClock(hourly, sun, dates.length > 1), side];
  }

  async function showBiodiversity(dates, signal, lifetime) {
    const params = parameters(dates);
    const [diversity, accumulation, phenology, discoveries] = await Promise.all([
      json('/analytics/species/diversity', params, signal),
      json('/analytics/species/accumulation', params, signal),
      json('/analytics/species/phenology', {...params, limit: 12}, signal),
      json('/analytics/species/detections/new', lifetime ? {...params, limit: Math.max(1, lifetime.length)} : params, signal)
    ]);
    const axis = dateAxis(dates);
    const peak = values => Math.max(...values);
    const totals = metrics([
      ['Species heard', count(accumulation.at(-1)?.cumulativeSpecies ?? 0)],
      ['New to the garden', count(discoveries.length)],
      ['Most species in one day', count(diversity.max_diversity ?? 0)]
    ]);
    const charts = [
      plot('Species accumulated', axis.labels, [
        {label: 'Species', values: dateValues(accumulation, axis, {field: 'cumulativeSpecies', aggregate: peak})}
      ], {bars: axis.labels.length === 1}),
      plot(axis.unit === 'day' ? 'Daily species richness' : 'Peak daily richness by ' + axis.unit, axis.labels, [
        {label: 'Species', values: dateValues(diversity.data, axis, {field: 'unique_species', aggregate: peak})}
      ], {bars: true})
    ];
    const first = panel('New species');
    appendPagedTable(first, ['Species', 'First heard'], discoveries.map(row => [
      link(speciesLabel(row.scientific_name, row.common_name), speciesHref(row.scientific_name)),
      displayDate(row.first_heard_date)
    ]), 3, 'No new species in this period.');
    const visits = panel('Species presence');
    appendPagedTable(visits, ['Species', 'First', 'Last', 'Detections'], phenology.map(row => [
      link(speciesLabel(row.scientificName, row.commonName), speciesHref(row.scientificName)),
      displayDate(row.firstSeen, shortDate), displayDate(row.lastSeen, shortDate), count(row.count)
    ]), 3, 'No species heard in this period.');
    return [totals, ...charts, first, visits];
  }

  const renderers = {
    summary: showSummary, species: showSpecies, activity: showActivity,
    trends: showTrends, nocturnal: showNocturnal, biodiversity: showBiodiversity
  };

  function route(hash) {
    const [, tab, id] = hash.split('/');
    let scientificName = null;
    if (tab === 'species' && id) {
      try { scientificName = decodeURIComponent(id); } catch { /* Keep the species index. */ }
    }
    return {page: Object.hasOwn(pages, tab) ? tab : 'summary', scientificName};
  }

  async function navigate(hash, force = false) {
    if (hash === activeHash && !force) return;
    const routeChanged = hash !== activeHash;
    activeHash = hash;
    request?.abort();
    stopSpectrogram?.();
    stopSpectrogram = null;
    if (!hash) return;
    request = new AbortController();
    const {signal} = request;
    const {page, scientificName} = route(hash);
    if (routeChanged) {
      delete content.dataset.page;
      content.replaceChildren();
    }

    for (const item of $('analytics-nav').querySelectorAll('a')) {
      if (item.dataset.page === page) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    $('analytics-title').textContent = scientificName ? 'Species profile' : pages[page];
    $('analytics-tools').hidden = page === 'spectrogram';
    status.removeAttribute('data-state');
    if (routeChanged) {
      analyticsView.scrollTop = 0;
      $('analytics-title').focus({preventScroll: true});
    }

    if (page === 'spectrogram') {
      content.dataset.page = page;
      if (forceDemoMode) {
        status.textContent = 'Demo data';
        content.replaceChildren(empty('The live spectrogram uses the BirdNET-Go microphone.'));
      } else {
        status.textContent = 'BirdNET-Go microphone';
        stopSpectrogram = window.GardenSpectrogram.mount(content, signal);
      }
      return;
    }
    const showSamples = !gardenDetections.hasDetections;
    if (showSamples) sampleRequests.add(signal);
    status.textContent = showSamples ? 'Loading demo data…' : 'Loading BirdNET-Go data…';
    refresh.disabled = true;
    content.setAttribute('aria-busy', 'true');
    const selectedPeriod = period.value;
    async function load() {
      const lifetime = selectedPeriod === 'all' ? await json('/analytics/species/summary', {}, signal) : null;
      if (signal.aborted) return;
      const dates = daysInPeriod(selectedPeriod, lifetime);
      return scientificName ? showProfile(scientificName, dates, signal, lifetime) : renderers[page](dates, signal, lifetime);
    }
    try {
      let result;
      try {
        result = await load();
      } catch (error) {
        if (signal.aborted || !(error instanceof BirdnetUnavailable)) throw error;
        sampleRequests.add(signal);
        result = await load();
      }
      if (signal.aborted) return;
      content.dataset.page = scientificName ? 'profile' : page;
      content.replaceChildren(...result);
      status.textContent = sampleRequests.has(signal) ? 'Demo data' : 'BirdNET-Go · Updated ' + clockFmt.format(new Date());
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = sampleRequests.has(signal) ? 'Demo data unavailable' : 'BirdNET-Go unavailable';
      status.dataset.state = 'error';
      delete content.dataset.page;
      content.replaceChildren(empty(error.message));
    } finally {
      if (!signal.aborted) {
        refresh.disabled = false;
        content.removeAttribute('aria-busy');
      }
    }
  }

  period.addEventListener('change', () => navigate(activeHash, true));
  refresh.addEventListener('click', async () => {
    const currentRequest = request;
    await gardenDetections.refresh();
    if (!currentRequest?.signal.aborted) navigate(activeHash, true);
  });
  gardenDetections.onChange(() => {
    if (activeHash && route(activeHash).page !== 'spectrogram') navigate(activeHash, true);
  });
  window.GardenAnalytics = {navigate};
  if (!analyticsView.hidden) navigate(location.hash);
})();

