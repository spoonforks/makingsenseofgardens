const scienceSamples = (() => {
  'use strict';

  const hourMs = 3600000;
  const daysAvailable = 180;
  const start = Date.UTC(2024, 0, 1);
  const cycle = (hour, period) => Math.sin(2 * Math.PI * hour / period);
  const tenths = value => Math.round(value * 10) / 10;
  const clampPercent = value => Math.round(Math.max(0, Math.min(100, value)));
  let latestHour;
  let samples;

  function reading(timestamp, day) {
    const hour = (timestamp - start) / hourMs;
    const [localHour] = clockFmt.format(timestamp).split(':').map(Number);
    const daytime = cycle(localHour - 9, 24);
    const warmSpell = cycle(hour, 179) * 2.7 + cycle(hour, 463) * 1.8;
    const weatherFront = cycle(hour + 23, 137);
    const sinceRain = hour % 101;
    const moisturePulse = 21 * Math.exp(-sinceRain / 39);
    const morning = Math.max(0, cycle(localHour - 3, 24));
    const fineDust = 2.8 + morning * 3.2 + 1.3 * cycle(hour + 19, 83)
      + 4 * Math.max(0, cycle(hour + 43, 149)) ** 8;
    const coarseDust = 0.9 + 1.8 * Math.max(0, daytime) + 1.1 * (1 + weatherFront);
    const airTemperature = tenths(14.2 + warmSpell + 3.3 * daytime + 0.35 * cycle(hour, 17));
    const humidity = clampPercent(72 - 10 * daytime - 1.3 * warmSpell + 7 * weatherFront);
    // Match FAO-56 equation 11 used for readings from the Pi.
    const saturation = 0.6108 * Math.exp(17.27 * airTemperature / (airTemperature + 237.3));

    return {
      timestamp,
      day,
      soilMoisture: clampPercent(24 + moisturePulse + 3 * cycle(hour, 257) - daytime),
      soilTemperature: tenths(12.4 + 0.58 * warmSpell + 1.1 * cycle(localHour - 12, 24)),
      airTemperature,
      humidity,
      vpd: saturation * (1 - humidity / 100),
      pressure: tenths(1015 + 6.5 * weatherFront + 4.2 * cycle(hour + 12, 285) + 0.4 * cycle(hour, 12)),
      co2: Math.round(443 + 22 * morning + 12 * cycle(hour + 21, 65) + 4 * cycle(hour, 7)),
      voc: Math.round(90 + 23 * morning + 11 * cycle(hour + 13, 69) + 9 * cycle(hour, 13)),
      pm1: tenths(fineDust * 0.74),
      pm25: tenths(fineDust),
      pm4: tenths(fineDust + 0.48 * coarseDust),
      pm10: tenths(fineDust + coarseDust)
    };
  }

  return () => {
    const hour = Math.floor(Date.now() / hourMs) * hourMs;
    if (hour !== latestHour) {
      latestHour = hour;
      const today = Date.parse(dateKeyFmt.format(hour));
      const firstDay = new Date(today - (daysAvailable - 1) * 24 * hourMs).toISOString().slice(0, 10);
      samples = [];
      for (let timestamp = hour; ; timestamp -= hourMs) {
        const day = dateKeyFmt.format(timestamp);
        if (day < firstDay) break;
        samples.push(reading(timestamp, day));
      }
      samples.reverse();
    }
    return samples;
  };
})();
