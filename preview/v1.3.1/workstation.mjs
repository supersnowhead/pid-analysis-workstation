import {number, timestamp, defaultMapping} from './csv.mjs';
import {infoKeys,signalUnit} from './metadata.mjs';

export const styles = {
  solid: [], dash: [8, 4], dot: [2, 4], dashdot: [9, 3, 2, 3]
};

export function qualityEmphasis(affected,total){
  const percent=total>0?affected*100/total:0;
  return {percent,level:affected>=100||(affected>=10&&percent>=5)?'substantial':affected?'present':'none'};
}

export function sampleModel(data, mapping) {
  const rows = data.rows.map((record, row) => {
    const time = mapping.time < 0 ? null : timestamp(record[mapping.time], mapping.mode);
    return {row,time:time!==null&&Math.abs(time)<=Number.MAX_SAFE_INTEGER?time:NaN};
  });
  const intervals = [];
  const issues={missing:[],invalid:[],duplicates:[],reversed:[],gaps:[]};
  let duplicates = 0, reversed = 0, missing = 0, invalid = 0;
  for (const {row, time} of rows) {
    if (!Number.isFinite(time)) {
      if (mapping.time >= 0 && String(data.rows[row][mapping.time] ?? '').trim()) { invalid++;issues.invalid.push(row); }
      else { missing++;issues.missing.push(row); }
    }
    if (row === 0) continue;
    const dt = time - rows[row - 1].time;
    if (dt > 0) intervals.push(dt);
    else if (dt === 0) {duplicates++;issues.duplicates.push(row);}
    else if (dt < 0) {reversed++;issues.reversed.push(row);}
  }
  intervals.sort((a,b) => a-b);
  const nominal = intervals.length >= 2 ? intervals[Math.floor(intervals.length / 2)] : null;
  const gap = nominal === null ? Infinity : nominal * 4;
  if (gap!==Infinity) for (let i=1;i<rows.length;i++) if(rows[i].time-rows[i-1].time>gap) issues.gaps.push(i);
  const gaps=issues.gaps.length;
  const recorded = rows.filter(s => Number.isFinite(s.time)).sort((a,b) => a.time-b.time || a.row-b.row);
  const duration = recorded.length >= 2 ? recorded.at(-1).time-recorded[0].time : null;
  const longestGap = issues.gaps.reduce((max,row)=>Math.max(max,rows[row].time-rows[row-1].time),0);
  const effectiveRate = duration > 0 && !duplicates && !reversed ? (recorded.length-1)/duration : null;
  return {rows, recorded, gap, nominal, gaps, duplicates, reversed, missing, invalid, issues, duration, longestGap, effectiveRate};
}

export function signalKey(c, pen) {
  const role = c.pidConfirmed===false?null:['sp','pv','cv'].find(key => c.mapping[key] === pen.column);
  const unit=String(signalUnit(c,pen.column)).trim().toLowerCase();
  if (role) return 'pid:' + role + '|' + unit;
  const source = String(c.data.header[pen.column] ?? '').trim().toLowerCase();
  return c.data.headerless || /^column \d+$/.test(source) || !source ? '' :
    source + '|' + unit;
}

export function analysisMapping(c) {
  const mapping={...c.mapping};
  if(!c.pidConfirmed)return {...mapping,sp:-1,pv:-1,cv:-1};
  const u=key=>signalUnit(c,mapping[key]).trim().toLowerCase();
  if(mapping.sp>=0&&mapping.pv>=0&&(mapping.sp===mapping.pv||u('sp')&&u('pv')&&u('sp')!==u('pv'))){
    mapping.sp=-1;mapping.pv=-1;
  }
  if(mapping.cv===c.mapping.sp||mapping.cv===c.mapping.pv)mapping.cv=-1;
  return mapping;
}

export function markerIdentifier(value) {
  const text=String(value??'').trim();
  return /^\d+$/.test(text)?text.replace(/^0+(?=\d)/,''):text.toLowerCase();
}
export function nextMarkerId(markers) {
  const used=new Set(markers.map(marker=>markerIdentifier(marker.id)));
  let id=1;
  while(used.has(String(id)))id++;
  return id;
}

export function assignedLane(c, p, selected) {
  if (p.lane != null) return p.lane;
  if (c === selected) return c.pens.indexOf(p);
  const key = signalKey(c,p);
  const matches = key && selected ? selected.pens.map((pen, i) => pen.column >= 0 && signalKey(selected,pen) === key ? i : -1).filter(i=>i>=0) : [];
  return Array.isArray(matches) && matches.length === 1 ? matches[0] : -1;
}

const quote = value => /[",\r\n]/.test(String(value ?? '')) ? '"' + String(value).replaceAll('"','""') + '"' : String(value ?? '');
const lines = rows => rows.map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
const literal = value => 'T:' + String(value ?? '');
function exact(value) {
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0,value);
  return 'N:' + bytes.getBigUint64(0).toString(16).toUpperCase().padStart(16,'0');
}
function markersByRow(c) {
  const map = new Map();
  for (const marker of c.markers) {
    if (map.has(marker.index)) throw Error('CSV supports one marker per sample. Save Workspace to keep multiple markers.');
    map.set(marker.index,marker);
  }
  return map;
}

export function exportReadiness(c, excel){
  if(new Set(c.markers.map(marker=>marker.index)).size!==c.markers.length)
    return 'This format holds one marker per sample. Use PID Capture CSV to keep all markers.';
  if(!excel)return '';
  if(c.data.rows.length>99999)return 'The Excel importer supports up to 99,999 samples.';
  if(!c.data.epoch)return 'The current Excel format requires its fixed channel layout and recorded Excel timestamps. Save this capture as PID Capture CSV.';
  if(!Number.isFinite(c.quality.recorded[0]?.time))return 'Excel-compatible export needs recorded timestamps.';
  const original=defaultMapping(c.data);
  if(c.mapping.time!==original.time||c.mapping.mode!==original.mode)return 'Restore the original Excel timestamp mapping to export exact timestamps.';
  if(c.markers.some(marker=>marker.source!=='Excel'&&(!Number.isInteger(number(marker.id))||number(marker.id)<1)))
    return 'Excel marker numbers must be positive integers.';
  return '';
}

export function exportAnnotated(c, excel) {
  const blocker=exportReadiness(c,excel);
  if(blocker)throw Error(blocker);
  const markers = markersByRow(c);
  if (!excel) {
    // Neutralize spreadsheet formulas in generic text while keeping numeric cells numeric.
    const cell = value => typeof value === 'string' && number(value) === null && /^[\s]*[=+@-]/.test(value)
      ? "'" + value : value;
    return lines([
      [...c.data.header,'Annotation ID','Annotation note'].map(cell),
      ...c.data.rows.map((row,i)=>[...row,markers.get(i)?.id ?? '',markers.get(i)?.note ?? ''].map(cell))
    ]);
  }
  const data = c.data;
  const wireFields=tag=>data.records.find(row=>row[0]===tag);
  const head=wireFields('HEAD').slice(0,17);
  const unitRow=wireFields('UNIT')?.slice(0,17)??['UNIT',...Array(16).fill('T:')];
  const info=wireFields('INFO')?.slice(0,7)??['INFO',...Array(6).fill('')];
  infoKeys.forEach((key,i)=>{if(Object.hasOwn(c.pid??{},key)) info[i+1]=literal(c.pid[key]);});
  for(const [col,value] of Object.entries(c.signalUnits??{})) unitRow[Number(col)+1]=literal(value);
  const metadata=[head,unitRow,info];
  const dashNames = {solid:'Solid',dash:'Dash',dot:'Dot',dashdot:'DashDot'};
  const pens = c.pens.map((p,i)=>{
    const color = /^#[\da-f]{6}$/i.test(p.color) ? p.color : '#00B0F0';
    const rgb = [1,3,5].map(j=>parseInt(color.slice(j,j+2),16));
    const col = (p.column>=1 && p.column<=10 || p.column===14 || p.column===15) ? String.fromCharCode(65+p.column) : '';
    const exportedUnit = signalUnit(c,p.column);
    return ['PEN',i+1,literal(p.name),literal(p.name),...rgb,p.visible && col?'Y':'N',p.width,dashNames[p.style]||'Solid',col,p.axis+1,literal(exportedUnit)];
  });
  const axes = c.axes.map((axis,i) => {
    const rgb = /^#[\da-f]{6}$/i.test(axis.color??'') ? [1,3,5].map(pos=>parseInt(axis.color.slice(pos,pos+2),16)) : data.records.find(row=>row[0]==='AXIS' && Number(row[1])===i+1)?.slice(5,8) ?? [64,64,64];
    return ['AXIS',i+1,axis.manual?'Y':'N',exact(axis.min),exact(axis.max),...rgb];
  });
  const samples = data.records.filter(row=>row[0]==='ROW').map((source,i)=>{
    const row = source.slice(0,17), marker = markers.get(i);
    if (marker?.source === 'Excel') return row;
    const originalId=data.rows[i][11],originalNote=data.rows[i][12];
    const hadMarker=(originalId!=null&&originalId!==''&&number(originalId)!==0)||(originalNote!=null&&originalNote!=='');
    if (!marker&&!hadMarker) return row;
    const id=marker ? number(marker.id) : null;
    if (marker && (!Number.isInteger(id) || id < 1)) throw Error('Excel marker numbers must be positive integers.');
    row[12] = marker ? String(id) : '';
    row[13] = marker && marker.note !== '' ? literal(marker.note) : '';
    if (!marker) row[14] = '';
    return row;
  });
  return lines([['PIDV11DATA',2,data.epoch],...metadata,...pens,...axes,...samples]);
}
