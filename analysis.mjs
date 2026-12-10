import { number } from './csv.mjs';

export function analyze(dataset, mapping, indexed, { band = 1, min = 0, max = 100, hasTime = true, maxGap = Infinity } = {}) {
  let count = 0, sum = 0, absolute = 0, peak = 0, inside = 0;
  let pvCount = 0, pvMean = 0, pvM2 = 0, outputs = 0, saturated = 0, movement = 0, moves = 0;
  let iae = 0, ise = 0, coverage = 0, previous = null, firstTime = Infinity, lastTime = -Infinity, timed = 0;
  for (const { row, time } of indexed) {
    const record = dataset.rows[row];
    if (Number.isFinite(time)) { firstTime = Math.min(firstTime,time); lastTime = Math.max(lastTime,time); timed++; }
    const sp = number(record[mapping.sp]), pv = number(record[mapping.pv]), cv = number(record[mapping.cv]);
    const error = sp !== null && pv !== null ? sp - pv : null;
    if (error !== null) {
      count++;
      sum += error;
      absolute += Math.abs(error);
      peak = Math.max(peak, Math.abs(error));
      if (Math.abs(error) <= band) inside++;
    }
    if (pv !== null) {
      pvCount++;
      const delta = pv - pvMean;
      pvMean += delta / pvCount;
      pvM2 += delta * (pv - pvMean);
    }
    if (cv !== null) {
      outputs++;
      if (cv <= min || cv >= max) saturated++;
    }
    if (previous && row === previous.row + 1) {
      if (cv !== null && previous.cv !== null) { movement += Math.abs(cv - previous.cv); moves++; }
      if (hasTime && time > previous.time && time - previous.time <= maxGap && error !== null && previous.error !== null) {
        const dt = time - previous.time;
        const prior = previous.error;
        const absArea = prior * error < 0
          ? (prior ** 2 + error ** 2) / (2 * (Math.abs(prior) + Math.abs(error)))
          : (Math.abs(prior) + Math.abs(error)) / 2;
        iae += dt * absArea;
        ise += dt * (prior ** 2 + prior * error + error ** 2) / 3;
        coverage += dt;
      }
    }
    previous = { row, time, cv, error };
  }
  return [
    ['Samples', indexed.length], ['Duration · s', hasTime && timed > 1 ? lastTime - firstTime : null],
    ['Mean error', count ? sum / count : null], ['Peak |error|', count ? peak : null],
    ['Mean |error|', count ? absolute / count : null], ['Integrated |error|', coverage ? iae : null],
    ['Integrated squared error', coverage ? ise : null], ['Integrated coverage · s', coverage || null],
    ['PV standard deviation', pvCount > 1 ? Math.sqrt(Math.max(0, pvM2) / pvCount) : null],
    ['CV saturation · %', outputs && min < max ? saturated * 100 / outputs : null],
    ['CV total movement', moves ? movement : null], ['Within error band · %', count && Number.isFinite(band) && band >= 0 ? inside * 100 / count : null],
    ['SP/PV pairs', count || null]
  ];
}
