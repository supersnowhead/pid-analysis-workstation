import { number } from './csv.mjs';

export function signalStatistics(data, column, indexed) {
  let min=Infinity,max=-Infinity,mean=0,m2=0,valid=0;
  for(const {row} of indexed){
    const v=number(data.rows[row][column]);
    if(v===null)continue;
    valid++;min=Math.min(min,v);max=Math.max(max,v);
    const delta=v-mean;
    mean+=delta/valid;m2+=delta*(v-mean);
  }
  return [valid?min:null,valid?max:null,valid?mean:null,valid?Math.sqrt(Math.max(0,m2)/valid):null,
    valid?max-min:null,valid,indexed.length-valid];
}

export function measuredBandTime(data,mapping,indexed,band,gap){
  let previous=null,coverage=0,inside=0;
  if(!(band>=0&&Number.isFinite(band)))return {coverage,inside};
  for(const {row,time} of indexed){
    const sp=number(data.rows[row][mapping.sp]),pv=number(data.rows[row][mapping.pv]);
    const error=sp===null||pv===null?null:sp-pv;
    const dt=time-previous?.time;
    if(previous&&row===previous.row+1&&dt>0&&dt<=gap&&error!==null&&previous.error!==null){
      coverage+=dt;
      const delta=error-previous.error;
      if(delta===0){if(Math.abs(error)<=band)inside+=dt;}
      else{
        const bounds=[(-band-previous.error)/delta,(band-previous.error)/delta].sort((a,b)=>a-b);
        inside+=dt*Math.max(0,Math.min(1,bounds[1])-Math.max(0,bounds[0]));
      }
    }
    previous={row,time,error};
  }
  return {coverage,inside};
}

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
