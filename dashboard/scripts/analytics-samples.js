const sampleAnalytics = (() => {
  'use strict';

  const DAY = 86400000;
  const hours = [4, 5, 6, 6, 7, 7, 8, 8, 9, 10, 12, 15, 18, 21];
  let datasetDate;
  let detections;

  const dateKey = time => new Date(time).toISOString().slice(0, 10);

  function group(rows, key) {
    const groups = new Map();
    for (const row of rows) {
      const value = row[key];
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value).push(row);
    }
    return groups;
  }

  function generate(today) {
    const last = Date.parse(today);
    const rows = [];
    for (let day = 729; day >= 0; day--) {
      const midnight = last - day * DAY;
      const speciesCount = day < 4 ? birds.length : birds.length - 1;
      const total = 12 + (day * 13 % 23);
      for (let i = 0; i < total; i++) {
        const bird = birds[(day + i * 7 + Math.floor(i / 3)) % speciesCount];
        const hour = hours[(i + day) % hours.length];
        const timestamp = new Date(midnight + (hour * 60 + (i * 17 + day * 3) % 60) * 60000);
        const [localHour, minute] = clockFmt.format(timestamp).split(':').map(Number);
        rows.push({
          id: rows.length + 1, scientificName: bird.latin, commonName: bird.en,
          timestamp: timestamp.toISOString(), confidence: (73 + (i * 11 + day * 7) % 27) / 100,
          date: dateKey(midnight), hour: localHour, minutes: localHour * 60 + minute
        });
      }
    }
    return rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  function summary(bySpecies) {
    return [...bySpecies].map(([scientificName, rows]) => ({
      scientific_name: scientificName, common_name: rows[0].commonName,
      first_heard: rows.at(-1).timestamp, last_heard: rows[0].timestamp, count: rows.length,
      avg_confidence: rows.reduce((total, row) => total + row.confidence, 0) / rows.length
    })).sort((a, b) => b.count - a.count);
  }

  function hourly(rows) {
    const buckets = Array(24).fill(0);
    for (const row of rows) buckets[row.hour]++;
    return buckets;
  }

  function sunTimes(date) {
    const day = (Date.parse(date) - Date.UTC(Number(date.slice(0, 4)), 0, 1)) / DAY;
    const season = Math.cos((day - 172) / 365 * 2 * Math.PI);
    return {available: true, date, civilDawn: Math.round(390 - 105 * season), civilDusk: Math.round(1140 + 150 * season)};
  }

  return (path, params) => {
    const today = dateKeyFmt.format(new Date());
    if (datasetDate !== today) {
      detections = generate(today);
      datasetDate = today;
    }
    const {start_date = '', end_date = today, species, limit, offset = 0} = params;
    const rows = detections.filter(row => row.date >= start_date && row.date <= end_date &&
      (!species || row.scientificName === species));

    switch (path) {
      case '/detections':
        return {data: rows.slice(offset, offset + limit), offset,
          current_page: Math.floor(offset / limit) + 1, total_pages: Math.ceil(rows.length / limit)};
      case '/analytics/species/summary':
        return summary(group(rows, 'scientificName'));
      case '/analytics/time/daily':
      case '/analytics/time/daily/batch': {
        const series = {total: rows.length,
          data: [...group(rows, 'date')].map(([date, daily]) => ({date, count: daily.length}))};
        return species ? {[species]: series} : series;
      }
      case '/analytics/time/distribution/hourly':
        return hourly(rows).map((count, hour) => ({hour, count}));
      case '/analytics/time/distribution/species':
        return [...group(rows, 'scientificName').values()].sort((a, b) => b.length - a.length)
          .slice(0, limit).map(items => ({scientificName: items[0].scientificName,
            commonName: items[0].commonName, buckets: hourly(items)}));
      case '/analytics/time/heatmap': {
        const dates = [...group(rows, 'date').keys()].reverse();
        const indices = new Map(dates.map((date, i) => [date, i]));
        return {dates, slotResolutionMinutes: 30, cells: {
          dateIndex: rows.map(row => indices.get(row.date)),
          slot: rows.map(row => Math.floor(row.minutes / 30)), count: rows.map(() => 1)
        }};
      }
      case '/analytics/sun':
        return sunTimes(dateKey((Date.parse(start_date) + Date.parse(end_date)) / 2));
      case '/analytics/time/dawn-onset':
        return [...group(rows, 'date')].map(([date, daily]) => {
          const {civilDawn} = sunTimes(date);
          const first = daily.findLast(row => row.minutes >= civilDawn - 60);
          return {date, onsetRelMinutes: first ? first.minutes - civilDawn : null};
        });
      case '/analytics/time/year-over-year': {
        const end = new Date(params.date);
        const currentYear = end.getUTCFullYear(), previousYear = currentYear - 1;
        const points = Array.from({length: end.getUTCMonth() + 1}, (_, month) => {
          const date = dateKey(Math.min(+end, Date.UTC(currentYear, month + 1, 0)));
          const previousDate = previousYear + date.slice(4);
          return {date, thisYear: rows.filter(row => row.date.startsWith(currentYear) && row.date <= date).length,
            lastYear: rows.filter(row => row.date.startsWith(previousYear) && row.date <= previousDate).length};
        });
        return {currentYear, previousYear, points};
      }
      case '/analytics/species/diversity': {
        const data = [...group(rows, 'date')].map(([date, daily]) => ({date,
          unique_species: new Set(daily.map(row => row.scientificName)).size}));
        return {data, max_diversity: Math.max(0, ...data.map(row => row.unique_species))};
      }
      case '/analytics/species/accumulation': {
        const seen = new Set();
        return [...group(rows, 'date')].reverse().map(([date, daily]) => {
          for (const row of daily) seen.add(row.scientificName);
          return {date, cumulativeSpecies: seen.size};
        });
      }
      case '/analytics/species/phenology':
        return summary(group(rows, 'scientificName')).slice(0, limit).map(row => ({
          scientificName: row.scientific_name, commonName: row.common_name,
          firstSeen: row.first_heard, lastSeen: row.last_heard, count: row.count
        }));
      case '/analytics/species/detections/new':
        return summary(group(detections, 'scientificName'))
          .map(row => ({...row, first_heard_date: dateKeyFmt.format(new Date(row.first_heard))}))
          .filter(row => row.first_heard_date >= start_date && row.first_heard_date <= end_date)
          .sort((a, b) => b.first_heard_date.localeCompare(a.first_heard_date)).slice(0, limit);
      default:
        throw new Error('No sample data for ' + path);
    }
  };
})();
