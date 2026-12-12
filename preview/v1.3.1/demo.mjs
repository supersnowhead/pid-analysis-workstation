export function demoCSV(variant = 0, count = 330) {
  const rows = ['Timestamp,SP,PV,CV,Flow,Marker,Note'];
  for (let i = 0; i < count; i++) {
    const t = i * .25;
    const step = Math.max(0, t - 14);
    const sp = t < 14 ? 38 : 64;
    const pv = t < 14 ? 38 : 64 - 26 * Math.exp(-step / (variant ? 6 : 9)) +
      (variant ? 4 : 9) * Math.exp(-step / 14) * Math.sin(step / (variant ? 2.4 : 3));
    const cv = t < 14 ? 31 : 52 + 24 * Math.exp(-step / 6);
    const marker = i === 56 ? '1,Setpoint step' : i === 200 ? '2,Steady-state check' : ',';
    const date = new Date(Date.UTC(2026, 0, 15, 9, variant * 20) + t * 1000).toISOString().replace('T',' ');
    const noise = .42 * Math.sin(i * .81) + .27 * Math.sin(i * 1.77);
    rows.push(`${date},${sp},${i === 132 ? '' : (pv + noise).toFixed(3)},${(cv + noise * 2).toFixed(3)},${(12 + pv * .18 + noise / 2).toFixed(3)},${marker}`);
  }
  return rows.join('\n');
}
