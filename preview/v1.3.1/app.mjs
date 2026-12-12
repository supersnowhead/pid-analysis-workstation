import { importCSV, defaultMapping, number, readCaptureCSV, writeCaptureCSV, readDelimited, tableCSV } from './csv.mjs';
import { analyze, signalStatistics, measuredBandTime } from './analysis.mjs';
import { coordinates, timeline, drawTrend, lowerBound, offset, label, inspectIndex, chartRangeValue, formatDuration, quickDuration } from './chart.mjs';
import { assignedLane, exportAnnotated, exportReadiness, sampleModel, signalKey, styles, nextMarkerId, markerIdentifier, analysisMapping, qualityEmphasis } from './workstation.mjs';
import {fields as pidFields, importedMetadata, metadataValue, signalUnit} from './metadata.mjs';


const by = id => document.getElementById(id);
const el = (tag, text, attributes = {}) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};
const option = (value, title) => el('option', title, {value});
const toggle = (value, title) => {
  const node = el('input', undefined, {type: 'checkbox', 'aria-label': title});
  node.checked = value;
  return node;
};
const numeric = (value, title, attributes = {}) => {
  const node = el('input', undefined, {type: 'number', step: 'any', 'aria-label': title, ...attributes});
  node.value = value ?? '';
  return node;
};
const palette = ['#52ddba', '#ffd36c', '#83adff', '#ea95d5', '#f49e70'];
const lightPalette = ['#007e67', '#986000', '#255fbd', '#9f357d', '#ab4c1e'];
const captures = [];
let selected = null, unit = 'elapsed', view = [0, 1], cursor = null, serial = 0, frame = 0;
let bounds = { left: 63, width: 1 };
let playbackPoint=null;
let drag = null;
let measurement=null, measurementUnit=null, measuringCursor=null;
let measurementFractions=null, measurementStatsTimer=null;
const hiddenMeasurements=new Set();
let chartReferenceId=null;
let workspaceName='';
const canvas = by('trend');
const status = (message, error = false) => {
  by('status').textContent = message;
  by('status').dataset.error = error;
};
const columnName = (data, i) => String(data.header[i] || 'Column ' + (i + 1)) +
  (data.units[i] ? ' · ' + data.units[i] : '');
const captureName = c => c.data.name;
function penSwatch(c, pen, extraClass = '') {
  const style = pen.style === 'inherit' ? 'solid' : pen.style;
  const swatch = el('span', undefined, {class: ['swatch', style, extraClass].filter(Boolean).join(' '), 'aria-hidden':'true'});
  swatch.style.setProperty('--swatch', pen.color);
  return swatch;
}
function namedPalette(title, choose){
  const menu=el('select',undefined,{'aria-label':title,title});
  menu.append(option('','Palette'));
  for(const [name,color] of standardColors){const shade=option(color,'■ '+name);shade.style.color=color;menu.append(shade);}
  menu.onchange=()=>{if(menu.value)choose(menu.value);menu.value='';};
  return menu;
}
function columns(data, current, title) {
  const select = el('select', undefined, {'aria-label': title});
  select.append(option(-1, 'Unmapped'));
  data.header.forEach((_, i) => select.append(option(i, columnName(data, i))));
  select.value = current ?? -1;
  return select;
}

function timeCoordinates(c) {
  const rows=c.quality.rows;
  c.interval=c.intervalMode==='manual'?c.manualInterval:c.quality.nominal;
  const sample=new Float64Array(rows.length),estimated=new Float64Array(c.interval>0?rows.length:0);
  for(let i=0;i<rows.length;i++)sample[i]=i;
  for(let i=0;i<estimated.length;i++)estimated[i]=i*c.interval;
  const elapsed=new Float64Array(c.quality.recorded.length);
  for(let i=0;i<elapsed.length;i++)elapsed[i]=c.quality.recorded[i].time-c.origin;
  c.coordinates={sample,estimated,elapsed};
}

function rebuild(capture, mapping) {
  capture.mapping = mapping;
  capture.quality = sampleModel(capture.data,mapping);
  const origin = capture.quality.rows.find(row=>Number.isFinite(row.time));
  capture.origin = origin?.time ?? NaN;
  const raw = origin ? String(capture.data.rows[origin.row][mapping.time]??'') : '';
  capture.hasClock = !!capture.data.epoch || ['1900','1904'].includes(mapping.mode) ||
    /^\s*(?:\d{4}-\d\d-\d\d|\d{1,2}\/\d{1,2}\/\d{4})/.test(raw);
  capture.gap = capture.quality.gap;
  capture.index = capture.quality.rows;
  capture.recordedRows = Uint32Array.from(capture.quality.recorded, ({row})=>row);
  capture.cache = new Map();
  timeCoordinates(capture);
  if (!capture.markers || capture.importMapping?.marker !== mapping.marker || capture.importMapping?.note !== mapping.note) {
    capture.markers = (capture.markers??[]).filter(marker=>marker.source==='Website');
    const source = capture.data.epoch ? 'Excel' : 'Imported';
    capture.data.rows.forEach((row,i)=>{
      const id=row[mapping.marker],note=row[mapping.note];
      if ((id != null && id !== '' && number(id) !== 0) || (note != null && note !== ''))
        capture.markers.push({index:i,id:id||String(i+1),note:note??'',source});
    });
  }
  capture.importMapping = mapping;
}

function add(data, variant) {
  const base = data.name;
  let suffix = 2;
  while (captures.some(c => c.data.name === data.name)) data.name = base + " (" + suffix++ + ")";
  const mapping = defaultMapping(data);
  const c = { data, interval:null, intervalMode:'auto',manualInterval:null,pidConfirmed:variant!==undefined,reference:-1,pid:{},pidOrigins:{},importedPID:importedMetadata(data),signalUnits:{},playRange:[null,null], visible: true, id: ++serial, color: palette[(serial-1) % palette.length] };
  rebuild(c, mapping);
  const suggestions = [...new Set([mapping.sp, mapping.pv, mapping.cv,
    ...data.header.map((_, i) => i).filter(i => ![mapping.time, mapping.marker, mapping.note].includes(i)
      && data.rows.slice(0, 64).some(row => number(row[i]) !== null))])].filter(i => i >= 0);
  c.pens = Array.from({length: 5}, (_, i) => {
    const column = suggestions[i] ?? -1;
    return { column, name: column < 0 ? 'Pen ' + (i + 1) : columnName(data, column),
      color: preferredPalette()[i], defaultColor: true, visible: column >= 0 && (variant === undefined || i < 3), width: 1.6,
      axis: i === 2 || i === 3 ? 1 : 0, style:'inherit', ...data.pens[i], ...(data.pens[i] ? {defaultColor:false} : {}) };
  });
  c.axes = [0, 1].map(i => ({manual:false, min:0, max:100,...data.axes[i]}));
  c.lanes=Array.from({length:5},()=>({manual:false,min:0,max:100}));
  captures.push(c);
  return c;
}

function importText(text, name) {
  const saved = readCaptureCSV(text);
  if (saved) {
    const [capture] = restoreCaptures({format:'PID-WORKSPACE',version:1,captures:[saved]});
    appendCaptures([capture]);
  } else selected = add(importCSV(text, name));
  if (!selected.quality.recorded.length) {
    unit = 'sample';
    by('unit').value = unit;
  } else if (unit==='estimated' && !selected.interval) {
    unit='elapsed';by('unit').value=unit;
  }
  fit();
  renderPanels();
  const q=selected.quality;
  status([('Imported '+label(selected.index.length,0)+' samples into '+captureName(selected)+'.'),
    selected.data.headerless?'No header detected. Column labels are placeholders.':'',
    q.missing+q.invalid?' Some timestamps are unavailable. All rows are available in Sample Number.':'',
    ...(selected.data.warnings??[])].filter(Boolean).join(' '));
}

const mode = () => by('chart-mode').value;
const activeCaptures = (axis=unit) => captures.filter(c => c.visible && coordinates(c,axis).length);
const chartReference=(axis=unit)=>{
  const displayed=activeCaptures(axis);
  return displayed.find(c=>c.id===chartReferenceId)??displayed[0]??null;
};
function refreshChartReference(){
  const picker=by('chart-reference'), ref=chartReference();
  const displayed=activeCaptures();
  picker.replaceChildren(...displayed.map(c=>option(c.id,c.data.name)));
  picker.disabled=displayed.length<2;
  picker.value=ref?.id??'';
  by('capture-title').textContent=displayed.length===1?ref.data.name:displayed.length?'Trend comparison · '+displayed.length+' captures':'Trend comparison';
}
by('chart-reference').onchange=()=>{
  pausePlayback();chartReferenceId=Number(by('chart-reference').value);updateTrend(true);
};
function fullRange(axis){
  const active=activeCaptures(axis);
  return active.length?[Math.min(...active.map(c=>coordinates(c,axis)[0]-offset(c,axis))),
    Math.max(...active.map(c=>coordinates(c,axis).at(-1)-offset(c,axis)))]:null;
}
function fit() {
  view=fullRange(unit)??[0,1];
  if (view[0] === view[1]) view[1] += 1;
  cursor = null;playbackPoint=null;
  updateTrend(true);
}

function closest(x, target) {
  const i = lowerBound(x, target);
  return i === x.length || (i > 0 && target - x[i-1] <= x[i] - target) ? i-1 : i;
}
function updateTrend(updateMetrics = false) {
  const estimated=by('unit').querySelector('option[value="estimated"]');
  estimated.disabled=!captures.some(c=>c.visible&&c.interval>0);
  if(unit==='estimated'&&estimated.disabled){unit='sample';by('unit').value=unit;cursor=null;}
  const clock=by('unit').querySelector('option[value="clock"]');
  clock.disabled=!activeCaptures('clock').length;
  if(unit==='clock'&&clock.disabled){unit=activeCaptures('elapsed').length?'elapsed':'sample';by('unit').value=unit;view=fullRange(unit)??[0,1];}
  if(measurement&&measurementUnit!==unit) clearMeasurement();
  if(measurementFractions)measurement=measurementFractions.map(value=>value===null?null:view[0]+value*(view[1]-view[0]));
  if (!frame) frame = requestAnimationFrame(() => {
    frame = 0;
    const ref=chartReference();
    const range=ref?ref.playRange.map(row=>row==null?null:pointAt(ref,row)):[];
    const highlight=qualityPointer?.c.visible?qualityPointer.points.map(row=>pointAt(qualityPointer.c,row)):[];
    bounds = drawTrend(canvas, captures, ref, view, unit, cursor,mode(),
      {grid:preferences.grid,range,highlight,measurement,
        measurementDuration:measurementSpan(ref),playbackDuration:playbackSpan(ref)});
    renderLegend();
    renderCursor();renderPlayback();renderMeasurement();
    for(const output of by('axis-settings').querySelectorAll('output')){
      const range=bounds.scale.get(Number(output.dataset.group));
      const text=range?'Effective '+range.map(n=>label(n,2)).join(' to '):'No visible signal';
      if(output.textContent!==text)output.textContent=text;
    }
  });
  if (updateMetrics) { refreshChartReference();renderMetrics();scheduleSave(); }
}

function captureInspection(c, axis=cursor, useInspector=true) {
  const xs=coordinates(c,unit);
  if(useInspector&&qualityPointer?.c===c&&axis===cursor&&cursor===pointAt(c,qualityPointer.row))return {sample:c.index[qualityPointer.row]};
  if(useInspector&&playbackPoint?.c===c&&axis===playbackPoint.location)return {sample:c.index[playbackPoint.row]};
  if(axis===null)return {};
  const rows=timeline(c,unit);
  const result=inspectIndex(xs,rows,axis+offset(c,unit),c.gap,unit==='elapsed'||unit==='clock');
  return {sample:rows[result.index],inGap:result.inGap};
}
const captureAt=(c,axis=cursor)=>captureInspection(c,axis).sample;
function pointAt(c,row) {
  const time=c.quality.rows[row]?.time;
  return (unit==='sample'?row:unit==='estimated'?row*c.interval:time-c.origin)-offset(c,unit);
}
function measurementSpan(ref){
  if(!measurement?.every(Number.isFinite))return '';
  const [a,b]=measurement;
  if(unit==='estimated')return quickDuration(a,b,'estimated');
  if(unit==='sample'){
    const capture=[ref,...activeCaptures()].filter(Boolean).find(c=>measurement.every(point=>captureInspection(c,point,false).sample));
    if(!capture)return 'Sample endpoints unavailable';
    const [first,last]=measurement.map(point=>captureInspection(capture,point,false).sample);
    if(Number.isFinite(first?.time)&&Number.isFinite(last?.time))return quickDuration(first.time,last.time,'recorded');
    return quickDuration(first.row,last.row,'sample');
  }
  return quickDuration(a,b,'recorded axis');
}
function playbackSpan(ref){
  if(!ref||ref.playRange.some(row=>row===null))return '';
  const [a,b]=ref.playRange;
  if(by('timing').value==='estimated'&&ref.interval>0)return quickDuration(a*ref.interval,b*ref.interval,'estimated');
  const [first,last]=[a,b].map(row=>ref.index[row]?.time);
  return Number.isFinite(first)&&Number.isFinite(last)?quickDuration(first,last,'recorded'):quickDuration(a,b,'sample');
}
function recordedLabel(c,sample) {
  if (!Number.isFinite(sample.time)) return 'Unavailable';
  const raw=c.data.rows[sample.row][c.mapping.time];
  const stamp=excelClock(c)?formatClock(sample.time,false):null;
  return stamp?stamp+' (Excel clock)':String(raw).replace(/(:\d{2})\.(\d+)/,(_,time,fraction)=>time+(fraction.replace(/0+$/,'')?'.'+fraction.replace(/0+$/,''):''));
}
function renderCursor() {
  const panel = by('cursor'), floating=by('floating-inspector');
  panel.replaceChildren();
  if (cursor === null || !activeCaptures().length) {
    panel.append(el('span','Move across the chart or press the arrow keys to inspect samples.'));
    floating.hidden=true;
    return;
  }
  const entries=activeCaptures().map(c=>[c,captureInspection(c)]);
  const signals=new Map();
  const pens=c=>c.pens.filter(p=>p.visible&&p.column>=0);
  const indexedPens=c=>{
    const result=new Map(),occurrences=new Map();
    for(const pen of pens(c)){
      const key=signalKey(c,pen)||c.id+':'+pen.column;
      const ordinal=(occurrences.get(key)??0)+1;
      occurrences.set(key,ordinal);result.set(JSON.stringify([key,ordinal]),pen);
    }
    return result;
  };
  const columns=new Map(entries.map(([c])=>[c,indexedPens(c)]));
  for(const indexed of columns.values())for(const [key,pen] of indexed)
    if(!signals.has(key))signals.set(key,pen.name);
  const ordered=[...signals];
  const table=el('table'), head=table.createTHead().insertRow();
  for(const title of ['Capture','Sample','Recorded time',...signals.values()])head.append(el('th',title,{scope:'col'}));
  const body=table.createTBody();
  for(const [c,{sample,inGap}] of entries){
    const row=body.insertRow(), source=sample?c.data.rows[sample.row]:[];
    const indexed=columns.get(c);
    row.append(el('th',captureName(c),{scope:'row'}),el('td',sample?'#'+(sample.row+1):'Unavailable'),el('td',sample?recordedLabel(c,sample):inGap?'Recording gap':'Unavailable'));
    for(const [signal] of ordered){
      const pen=indexed.get(signal);
      const value=el('td',sample&&pen?label(number(source[pen.column])??NaN):'Unavailable');
      if(sample&&pen)value.prepend(penSwatch(c,pen,'inspector-swatch'));
      row.append(value);
    }
  }
  panel.append(table);
  floating.hidden=!by('floating').checked || !hoverPoint;
  if(!floating.hidden){
    floating.replaceChildren(table.cloneNode(true));
    const maxLeft=Math.max(0,window.innerWidth-floating.offsetWidth-8);
    floating.style.left=Math.min(maxLeft,hoverPoint.x+13)+'px';
    floating.style.top=Math.max(0,Math.min(window.innerHeight-floating.offsetHeight-8,hoverPoint.y+14))+'px';
  }
}
function renderLegend(){
  const panel=by('legend');
  const signature=mode()+JSON.stringify(bounds.traces.map(({c,pen,group})=>[c.id,c.data.name,pen.name,pen.color,pen.style,signalUnit(c,pen.column),group]));
  if(panel.dataset.signature!==signature){
    panel.dataset.signature=signature;panel.replaceChildren();
    const legendCaptures=[...new Set(bounds.traces.map(t=>t.c))];
    for(const c of legendCaptures){
      const wrap=el('div',undefined,{class:'legend-group'});
      if(legendCaptures.length>1)wrap.append(el('strong',c.data.name,{title:c.data.name}));
      for(const {pen,group} of bounds.traces.filter(t=>t.c===c)){
        const dash=pen.style==='inherit' ? 'solid' : pen.style;
        const swatch=penSwatch(c,pen);
        const units=signalUnit(c,pen.column);
        const title=pen.name+(units?' ['+units+']':'')+(mode()==='stack'?'':group?' · R':' · L');
        const item=el('span',undefined,{class:'legend-item',title:c.data.name+' · '+title+' · '+dash});
        item.append(swatch,el('span',title));wrap.append(item);
      }
      panel.append(wrap);
    }
  }
  const groupUnits=new Map();
  for(const {c,pen,group} of bounds.traces){
    if(!groupUnits.has(group))groupUnits.set(group,new Set());
    groupUnits.get(group).add(signalUnit(c,pen.column)||'units unspecified');
  }
  const groups=[...groupUnits].map(([group,units])=>(mode()==='stack'?'Lane '+(group+1):group?'Right':'Left')+
    (units.size>1?' axis: Mixed units ('+[...units].join(' / ')+')':' axis: '+[...units][0]));
  const descriptions={
    sample:'Sample Number is the sequential recorded position.',
    clock:'Calendar time places captures at their recorded dates. Use elapsed time to compare aligned captures.',
    elapsed:'Recorded Elapsed Time measures actual time from recording start or the selected reference.',
    estimated:'Estimated Elapsed Time uses sample position and the active Auto or Manual interval.'
  };
  const hidden=mode()==='stack'?activeCaptures().reduce((sum,c)=>sum+c.pens.filter(p=>p.visible&&p.column>=0&&assignedLane(c,p,chartReference())<0).length,0):0;
  const message=[...groups,hidden?hidden+' unassigned signals. Select their capture and set a lane.':'',
    descriptions[unit],groups.some(group=>group.includes('Mixed units'))?'Mixed-unit signals share a display axis only.':'',unit==='elapsed'||unit==='clock'?'Chart lines break across recording gaps.':''].filter(Boolean).join(' · ');
  const note=by('scale-note');if(note.textContent!==message)note.textContent=message;
  by('unit').title=descriptions[unit];
}
function showChartDetails(show){
  const note=by('scale-note');
  note.hidden=!show;
  by('chart-info').textContent=show?'Hide Chart Details':'Show Chart Details';
  by('chart-info').setAttribute('aria-expanded',String(show));
}
by('chart-info').onclick=()=>showChartDetails(by('scale-note').hidden);

function renderMetrics() {
  const metrics = by('metrics');
  metrics.replaceChildren();
  const active = captures.filter(c => c.visible);
  if (!active.length) {by('metric-explanation').textContent='';by('configure-pid').disabled=!selected;return;}
  const opts = {band: by('band').valueAsNumber, min: by('cv-min').valueAsNumber, max: by('cv-max').valueAsNumber};
  const values = active.map(c => {
    const xs = coordinates(c, unit), shift = offset(c, unit);
    const index = by('scope').value === 'window'
      ? timeline(c,unit).slice(lowerBound(xs, view[0] + shift), lowerBound(xs, view[1] + shift + 1e-9)).sort((a,b)=>a.row-b.row) : c.index;
    return analyze(c.data,analysisMapping(c),index,{...opts, hasTime:c.quality.recorded.length > 0, maxGap:c.gap});
  });
  by('configure-pid').disabled=!selected;
  const blocked=active.some(c=>!c.pidConfirmed);
  const mixed=active.some(c=>c.pidConfirmed&&c.mapping.sp>=0&&c.mapping.pv>=0&&analysisMapping(c).sp<0);
  by('metric-explanation').textContent=blocked?'Confirm PID signal roles only for captures that represent a PID loop. General trending is available without confirmation.':
    mixed?'SP and PV have different units or share a source. Review the mapping before comparing PID error.':
    'Unavailable values need confirmed roles or valid consecutive timestamps.';
  const header = el('thead'), headerRow = el('tr');
  headerRow.append(el('th','Metric'));
  for (const c of active) headerRow.append(el('th',captureName(c)));
  header.append(headerRow); metrics.append(header);
  const body = el('tbody');
  for (const [i,[title]] of values[0].entries()) {
    const row = el('tr');
    const heading=el('td',title);
    if(metricHelp[title]){
      const info=el('button','ⓘ',{class:'metric-info','aria-label':'Explain '+title});
      info.onclick=()=>{by('metric-explanation').textContent=metricHelp[title];};
      heading.append(info);
    }
    row.append(heading);
    for (const cells of values) row.append(el('td',label(cells[i][1])));
    body.append(row);
  }
  metrics.append(body);
}
function renderCaptures() {
  const panel = by('captures');
  panel.replaceChildren();
  by('capture-count').textContent = captures.length;
  for (const c of captures) {
    const card = el('div',undefined,{class:'capture' + (c===selected?' active':'')});
    card.style.setProperty('--capture', c.color);
    const visible = toggle(c.visible,'Show ' + captureName(c));
    visible.onchange = () => { c.visible = visible.checked; if(!c.visible&&playing?.c===c)pausePlayback();renderMarkers();renderPIDComparison();updateTrend(true); };
    const choose = el('button',undefined,{'aria-pressed': c===selected,title:captureName(c)});
    const names={solid:'solid',dash:'dashed',dot:'dotted',dashdot:'dash-dot'};
    const stylesShown=[...new Set(c.pens.filter(p=>p.visible&&p.column>=0).map(p=>names[p.style==='inherit'?'solid':p.style]))];
    const description=stylesShown.length>1?'mixed styles ('+stylesShown.join(', ')+')':stylesShown[0]??'no visible pens';
    choose.append(el('strong',captureName(c)),el('small',label(c.data.rows.length,0)+' samples · '+description));
    choose.onclick = () => { selected=c;status('');renderPanels(); };
    const remove = el('button','×',{class:'remove','aria-label':'Remove ' + captureName(c)});
    remove.onclick = () => { if(playing?.c===c)pausePlayback();captures.splice(captures.indexOf(c),1); if (selected===c) selected=captures.at(-1)??null; fit(); renderPanels(); };
    card.append(visible,choose,remove); panel.append(card);
  }
}

function updatePens() { updateTrend();renderCaptures();renderQuality();scheduleSave(); }

function renderPens() {
  const grid = by('pen-grid'), settings = by('axis-settings');
  grid.replaceChildren(); settings.replaceChildren();
  if (!selected) return;
  const c = selected;
  const headings=el('div',undefined,{class:'pen-row pen-head'});
  for(const title of ['Show','Color','Display label','Source column','Units','Width','Opacity %','Line style',mode()==='stack'?'Lane':'Axis'])headings.append(el('span',title));
  grid.append(headings);
  c.pens.forEach((pen,i) => {
    const row = el('div',undefined,{class:'pen-row'});
    const enabled = toggle(pen.visible,'Show pen ' + (i+1));
    const tint = el('input',undefined,{type:'color','aria-label':'Pen '+(i+1)+' color'});
    tint.value = pen.color;
    const name = el('input',undefined,{type:'text','aria-label':'Pen '+(i+1)+' name',maxlength:60});
    name.value=pen.name;
    const source = columns(c.data,pen.column,'Pen '+(i+1)+' source');
    const stroke = numeric(pen.width,'Pen '+(i+1)+' width',{min:.25,max:20,list:'pen-width-choices'});
    const opacity=numeric(pen.opacity??100,'Pen '+(i+1)+' opacity percent',{min:0,max:100});
    opacity.oninput=()=>{if(Number.isFinite(opacity.valueAsNumber)){pen.opacity=clamp(0,opacity.valueAsNumber,100);updateTrend();scheduleSave();}};
    opacity.onchange=()=>{opacity.value=pen.opacity??100;};
    const axis = el('select',undefined,{'aria-label':'Pen '+(i+1)+' axis'});
    const stack=mode()==='stack';
    if(stack){
      axis.append(option('auto','Auto match'),option(-1,'Unassigned'));
      for(let j=0;j<5;j++)axis.append(option(j,'Lane '+(j+1)));
      axis.value=pen.lane??'auto';
    } else {
      axis.append(option(0,'Left axis'),option(1,'Right axis')); axis.value=pen.axis;
    }
    const style=el('select',undefined,{'aria-label':'Pen '+(i+1)+' line style'});
    for(const [value,title] of [['inherit','Capture style'],['solid','Solid'],['dash','Dashed'],['dot','Dotted'],['dashdot','Dash-dot']])style.append(option(value,title));
    style.value=pen.style;style.onchange=()=>{pen.style=style.value;updatePens();};
    const colorControl=el('div',undefined,{class:'color-control'});
    colorControl.append(tint,namedPalette('Pen '+(i+1)+' palette',value=>{tint.value=value;tint.oninput();}));
    const units=el('input',undefined,{type:'text',maxlength:80,'aria-label':'Pen '+(i+1)+' signal units',placeholder:'Unknown',title:'Engineering units of the source signal. Used for display and checking compatible PID roles.'});
    units.value=signalUnit(c,pen.column);units.disabled=pen.column<0;
    units.onchange=()=>{
      c.signalUnits[pen.column]=units.value.trim();
      renderPens();renderPID();
      updateTrend(true);
    };
    enabled.onchange=()=>{pen.visible=enabled.checked;updatePens();};
    name.onchange=()=>{pen.name=name.value;updatePens();};
    tint.oninput=()=>{pen.color=tint.value;pen.defaultColor=false;updatePens();};
    source.onchange=()=>{pen.column=+source.value;units.value=signalUnit(c,pen.column);units.disabled=pen.column<0;updatePens();};
    stroke.onchange=()=>{pen.width=Math.min(20,Math.max(.25,+stroke.value||1));stroke.value=pen.width;updatePens();};
    axis.onchange=()=>{if(stack)pen.lane=axis.value==='auto'?null:+axis.value;else pen.axis=+axis.value;updatePens();};
    row.append(enabled,colorControl,name,source,units,stroke,opacity,style,axis); grid.append(row);
  });
  (mode()==='stack'?c.lanes:c.axes).forEach((axis,i)=>{
    const side=mode()==='stack'?'Lane '+(i+1):i?'Right':'Left';
    const panel=el('fieldset',undefined,{class:'axis'});
    panel.append(el('legend', side+(mode()==='stack'?'':' axis')));
    const type=el('select',undefined,{'aria-label':side+' axis mode'});
    type.append(option('auto','Auto'),option('manual','Manual'));
    type.value=axis.manual?'manual':'auto';
    const min=numeric(axis.min,side+' axis minimum'),max=numeric(axis.max,side+' axis maximum');
    const field=(text,input)=>{
      const label=el('label',text);label.append(input);return label;
    };
    const preset=el('select',undefined,{'aria-label':side+' preset'});
    preset.append(option('','Custom'),...['100','60','200'].map(n=>option(n,'0 to '+n)));
    const apply=el('button','Apply',{'aria-label':'Apply '+side+' scale'});
    const syncApply=()=>{
      const isApplied=axis.manual&&type.value==='manual'&&min.valueAsNumber===axis.min&&max.valueAsNumber===axis.max;
      apply.textContent=isApplied?'Applied':axis.manual?'Changed / Apply':'Apply';
      if(isApplied)apply.dataset.applied='true';else delete apply.dataset.applied;
    };
    const enable=()=>{
      const manual=type.value==='manual';
      min.disabled=max.disabled=preset.disabled=apply.disabled=!manual;
      min.value=manual?axis.min:'';max.value=manual?axis.max:'';preset.value='';syncApply();
    };
    type.onchange=()=>{
      if(type.value==='auto'){axis.manual=false;updateTrend();scheduleSave();}
      enable();status('');
    };
    enable();
    min.oninput=max.oninput=syncApply;
    preset.onchange=()=>{if(preset.value){min.value=0;max.value=preset.value;syncApply();}};
    apply.onclick=()=>{
      if(!(min.valueAsNumber<max.valueAsNumber)){status('Enter a finite '+side.toLowerCase()+' minimum below its maximum.',true);return;}
      axis.manual=true;axis.min=min.valueAsNumber;axis.max=max.valueAsNumber;
      status('');syncApply();
      updateTrend();scheduleSave();
    };
    const effective=el('output');effective.dataset.group=i;
    panel.append(field('Mode',type),field('Minimum',min),field('Maximum',max),field('Range preset',preset),apply);
    if(mode()!=='stack'){
      const ink=el('input',undefined,{type:'color','aria-label':side+' axis text color'});
      ink.value=axis.color??(preferences.theme==='light'?'#314f65':'#a8bbc9');
      ink.oninput=()=>{axis.color=ink.value;updateTrend();scheduleSave();};
      const reset=el('button','Theme color',{'aria-label':'Reset '+side+' axis text color'});
      reset.onclick=()=>{axis.color=null;renderPens();updateTrend();scheduleSave();};
      const colorSettings=el('div',undefined,{class:'axis-colors'});
      const choices=el('div',undefined,{class:'axis-color-choices'});
      choices.append(namedPalette(side+' axis palette',value=>{ink.value=value;ink.oninput();}),ink);
      colorSettings.append(el('span','Axis text color'),choices,reset);
      panel.append(colorSettings);
    }
    panel.append(effective);
    settings.append(panel);
  });
}

function renderMarkers() {
  const list=by('markers'), choose=by('marker-align');
  list.replaceChildren();choose.replaceChildren();
  const c=selected;
  by('marker-count').textContent=c?.markers.length??0;
  for(const [id,visible] of [['markers-show-all',true],['markers-hide-all',false]]){
    by(id).disabled=!c?.markers.length;
    by(id).onclick=()=>{
      if(!c)return;
      for(const marker of c.markers)marker.hidden=!visible;
      renderMarkers();updateTrend(true);
    };
  }
  for (const [i,marker] of (c?.markers??[]).entries()) {
    const title = String(marker.id || i+1) + ' · ' + String(marker.note || 'Event');
    choose.append(option(marker.index,title));
    const button=el('button',title,{class:'marker',title});
    button.onclick=()=>{
      const location=pointAt(c,marker.index);
      if(!Number.isFinite(location))return status('This marker has no coordinate in this time mode. Use Sample Number.',true);
      cursor=location;
      if (cursor<view[0] || cursor>view[1]) {
        const half=(view[1]-view[0])/2;view=[cursor-half,cursor+half];
      }
      updateTrend(true);
    };
    const wrap=el('div',undefined,{class:'marker-row'});
    const edit=el('button','Edit',{'aria-label':'Edit marker '+marker.id,title:marker.source});
    edit.onclick=()=>openMarker(c,marker.index,marker);
    const visible=toggle(!marker.hidden,'Show marker '+marker.id);
    visible.onchange=()=>{marker.hidden=!visible.checked;updateTrend(true);};
    wrap.append(visible,button,edit);list.append(wrap);
  }
  const comparison=captures.filter(c=>c.visible).length>=2;
  for(const id of ['alignment','marker-align','manual-align','align'])by(id).disabled=!c||!comparison;
  by('marker-align').disabled||=!c?.markers.length;
  by('align').disabled||=(by('alignment').value==='marker'&&!c?.markers.length);
  by('add-marker').disabled=!c;
  by('reference').textContent=(!comparison?'Show at least two captures to compare. ': '')+
    (c?.reference>=0?'Reference at sample '+(c.reference+1):'Reference at recording start');
  by('open-export').disabled=!captures.length;
  by('open-raw').disabled=!selected;
  by('edit-table').disabled=!selected;
  by('edit-table').textContent=selected?.editable?'Edit selected table':'Make editable copy';
}
function renderPanels() {
  for(const [id,title] of [['pen-heading','Pen configuration'],['quality-heading','Data quality'],['pid-heading','PID configuration'],['general-heading','General information']])
    {by(id).textContent=title+(selected?': '+selected.data.name:'');by(id).title=selected?.data.name??'';}
  by('mapping').disabled=!selected;
  qualityPointer=null;
  renderCaptures();renderPens();renderMarkers();renderQuality();renderPID();updateTrend(true);
}
function openMapping() {
  if (!selected) return;
  const c=selected, panel=by('map-fields');
  by('mapping-title').textContent='Column mapping: '+c.data.name;
  panel.replaceChildren();
  const fields = {};
  for (const [key,text] of [['time','Timestamp'],['sp','Setpoint'],['pv','Process value'],['cv','Controller output'],['marker','Marker number'],['note','Marker description']]) {
    const input=columns(c.data,c.mapping[key],text);
    const field=el('label',text);field.append(input,el('small',mappingHelp[key]+' Detected: '+(defaultMapping(c.data)[key]>=0?columnName(c.data,defaultMapping(c.data)[key]):'none')+'.'));panel.append(field);fields[key]=input;
  }
  const mode=el('select',undefined,{'aria-label':'Timestamp format'});
  for (const [value,text] of [['auto','ISO / US dates or Unix time'],['seconds','Numeric seconds'],['milliseconds','Numeric milliseconds'],['1900','Excel 1900 serial'],['1904','Excel 1904 serial']]) mode.append(option(value,text));
  const preview=el('div',undefined,{class:'mapping-preview'});
  const updatePreview=()=>{
    const table=el('table'), head=table.createTHead().insertRow();
    for(const title of ['Analysis role','Source column','First recorded values'])head.append(el('th',title));
    const body=table.createTBody();
    for(const [role,input] of Object.entries(fields)){
      const col=Number(input.value);
      if(col<0)continue;
      const th=el('th',input.getAttribute('aria-label'),{scope:'row'});
      body.insertRow().append(th,el('td',columnName(c.data,col)),
        el('td',c.data.rows.slice(0,3).map(sample=>String(sample[col]??'Unavailable').slice(0,65)).join(' / ')));
    }
    preview.replaceChildren(el('p','Preview of the selected source columns from the first three recorded rows.',{class:'meta'}),table);
  };
  for(const [role,input] of Object.entries(fields))input.onchange=()=>{
    if(['sp','pv','cv'].includes(role))by('confirm-pid').checked=false;
    updatePreview();by('mapping-error').textContent='';
  };
  by('confirm-pid').checked=!!c.pidConfirmed;
  by('mapping-error').textContent='';
  by('mapping-defaults').onclick=()=>{
    const defaults=defaultMapping(c.data);
    for(const [key,input] of Object.entries(fields))input.value=defaults[key];
    mode.value=defaults.mode;by('confirm-pid').checked=false;updatePreview();
  };
  mode.value=c.mapping.mode;const field=el('label','Timestamp format');field.append(mode);panel.append(field,preview);
  updatePreview();
  by('apply-map').onclick=()=>{
    const mapping={...Object.fromEntries(Object.entries(fields).map(([key,input])=>[key,+input.value])),mode:mode.value};
    const confirmed=by('confirm-pid').checked;
    const roles=[mapping.sp,mapping.pv,mapping.cv].filter(col=>col>=0);
    if(confirmed&&new Set(roles).size!==roles.length){by('mapping-error').textContent='Assign distinct source columns to the PID roles.';return;}
    if(c===playing?.c)pausePlayback();
    c.pidConfirmed=confirmed;
    rebuild(c,mapping);
    if(!activeCaptures(unit).length){unit=activeCaptures('elapsed').length?'elapsed':'sample';by('unit').value=unit;fit();}
    by('mapping-dialog').close();renderPanels();
    status(c.mapping.time<0?'Sample Number is available without timestamps.':
      label(c.quality.recorded.length,0)+' of '+label(c.data.rows.length,0)+' rows have valid timestamps.');
  };
  if (!by('mapping-dialog').open) by('mapping-dialog').showModal();
}
async function importFiles(files) {
  let success=0;
  const errors=[];
  for (const file of files) try {
    if(/\.pidprofile$/i.test(file.name))throw Error('Excel portable profiles hold acquisition settings. Open them in Excel. Import a capture CSV here.');
    if(/\.json$/i.test(file.name))throw Error('For Workspace JSON, use Open Workspace or Import JSON Capture.');
    if(!/\.(csv|tsv|txt)$/i.test(file.name))throw Error('Choose a capture CSV or delimited text file.');
    const text=new TextDecoder('utf-8',{ignoreBOM:true,fatal:true}).decode(await file.arrayBuffer());
    importText(text,file.name.replace(/\.[^.]+$/, ''));success++;
  }
    catch(error){errors.push(file.name+' · '+error.message);}
  if (errors.length) status(success+' imported. '+errors.join(' '),true);
}
const demoGroups={
  'demo-pid':['pid-before','pid-after'],
  'demo-production':['production-normal','production-restricted'],
  'demo-wastewater':['wastewater'],
  'demo-simulation-1hz':['simulation-1hz'],
  'demo-original':['quick-baseline','quick-adjusted'],
  'demo-quality':['recording-quality'],
  'demo-quality-recorded':['recording-quality-recorded'],
};
demoGroups['demo-all']=[...new Set(Object.values(demoGroups).flat())];
by('demo').onclick=()=>{
  by('demo-error').textContent='';
  by('demo-dialog').showModal();
};
for(const [button,ids] of Object.entries(demoGroups))by(button).onclick=async()=>{
  const dialog=by('demo-dialog'),buttons=dialog.querySelectorAll('button[type="button"]');
  for(const button of buttons)button.disabled=true;
  try{
    const demos=await Promise.all(ids.map(async id=>(await import('./demos/'+id+'.mjs')).default));
    const restored=restoreCaptures({format:'PID-WORKSPACE',version:1,captures:demos.map(readCaptureCSV)});
    if(!dialog.open)return;
    appendCaptures(restored);
    selected=restored[0];unit=selected.quality.recorded.length?'elapsed':'sample';by('unit').value=unit;
    fit();renderPanels();
    dialog.close();closeWorkspace();
    status('Demo captures added. Existing captures were kept.');
  }catch(error){by('demo-error').textContent='The demo could not be loaded: '+error.message;}
  finally{for(const button of buttons)button.disabled=false;}
};
by('import').onclick=()=>by('files').click();
by('files').onchange=event=>{importFiles([...event.target.files]);event.target.value='';};
by('drop').ondragover=event=>event.preventDefault();
by('drop').ondrop=event=>{event.preventDefault();importFiles([...event.dataTransfer.files]);};
by('paste').onclick=()=>{by('paste-error').textContent='';by('paste-dialog').showModal();by('clipboard').focus();};
by('paste-example').onclick=()=>{
  if(by('clipboard').value.trim()&&!confirm('Replace the text currently entered?'))return;
  by('clipboard').value='Timestamp,SP,PV,CV\n2026-01-15 09:00:00.000Z,50,48.2,35\n2026-01-15 09:00:00.500Z,50,48.8,36';
  by('paste-error').textContent='';
};
by('paste-clear').onclick=()=>{by('clipboard').value='';by('paste-error').textContent='';by('clipboard').focus();};
by('paste-submit').onclick=()=>{
  try { const text=by('clipboard').value; by('paste-dialog').close(); importText(text,'Pasted capture '+(serial+1)); by('clipboard').value=''; }
  catch(error) { by('paste-dialog').showModal();by('paste-error').textContent=error.message; }
};
by('mapping').onclick=by('configure-pid').onclick=openMapping;
function movableDialog(dialog){
  const title=dialog.querySelector('h2');
  let grab;
  title.onpointerdown=event=>{
    if(event.button!==0)return;
    const rect=dialog.getBoundingClientRect();
    grab={x:event.clientX-rect.left,y:event.clientY-rect.top};
    title.setPointerCapture(event.pointerId);
  };
  title.onpointermove=event=>{
    if(!grab)return;
    const left=clamp(0,event.clientX-grab.x,Math.max(0,innerWidth-dialog.offsetWidth));
    const top=clamp(0,event.clientY-grab.y,Math.max(0,innerHeight-dialog.offsetHeight));
    Object.assign(dialog.style,{margin:'0',left:left+'px',top:top+'px'});
  };
  title.onlostpointercapture=()=>{grab=null;};
  dialog.addEventListener('close',()=>{
    for(const property of ['margin','left','top'])dialog.style.removeProperty(property);
  });
}
movableDialog(by('mapping-dialog'));
movableDialog(by('table-dialog'));
by('mapping-expand').onclick=event=>{
  const expanded=by('mapping-dialog').classList.toggle('mapping-expanded');
  event.target.textContent=expanded?'Restore size':'Expand';
  event.target.setAttribute('aria-pressed',String(expanded));
};
by('theme').onclick=()=>{
  const light=document.documentElement.dataset.theme!=='light';
  setTheme(light?'light':'dark');renderPens();updateTrend();
};
by('alignment').onchange=()=>{by('marker-align-label').hidden=by('alignment').value!=='marker';by('manual-align-label').hidden=by('alignment').value!=='manual';renderMarkers();};
by('align').onclick=()=>{
  if (!selected?.index.length) return;
  const mode=by('alignment').value;
  if (mode==='marker' && !selected.markers.length) return status('This capture has no recorded markers.',true);
  if (mode==='cursor' && cursor===null) return status('Inspect a point on the chart before setting the reference.',true);
  const reference=mode==='start'?-1:mode==='marker'?+by('marker-align').value:
    mode==='manual'?by('manual-align').valueAsNumber-1:captureAt(selected)?.row;
  alignTo(reference);
};
by('unit').onchange=event=>{
  const next=event.target.value;
  if(next==='estimated'&&!captures.some(c=>c.visible&&c.interval>0)){
    event.target.value=unit;status('Estimated Elapsed Time needs a detected interval or a positive manual interval on a visible capture.',true);return;
  }
  if((next==='elapsed'||next==='clock')&&!captures.some(c=>c.visible&&c.quality.recorded.length)){
    event.target.value=unit;status('No visible capture contains recorded timestamps. Use Sample Number or accept an estimated interval.',true);return;
  }
  pausePlayback();unit=next;fit();
};
by('full').onclick=fit;
const clockBase=()=>activeCaptures('clock').length?0:NaN;
let rangeDefaults=[];
const excelClock=c=>!!c&&(!!c.data.epoch||['1900','1904'].includes(c.mapping.mode));
function formatClock(seconds,zone=true){
  const whole=Math.floor(seconds);
  const micros=Math.round((seconds-whole)*1e6);
  const stamp=new Date((whole+Math.floor(micros/1e6))*1000);
  const digits=String(micros%1e6).padStart(6,'0').replace(/0+$/,'');
  return Number.isFinite(+stamp)?stamp.toISOString().slice(0,19).replace('T',' ')+(digits?'.'+digits:'')+(zone?'Z':''):'';
}
let timePickerTarget=null;
function dismissTimePicker(returnFocus=false){
  by('range-clock-picker').hidden=true;
  if(timePickerTarget){
    const button=by('range-'+timePickerTarget+'-pick');
    button.setAttribute('aria-expanded','false');
    if(returnFocus)button.focus();
  }
  timePickerTarget=null;
}
for(const [part,size] of [['hour',24],['minute',60],['second',60]])
  by('range-'+part).replaceChildren(...Array.from({length:size},(_,i)=>option(String(i).padStart(2,'0'),String(i).padStart(2,'0'))));
for(const edge of ['start','end'])by('range-'+edge+'-pick').onclick=()=>{
  dismissTimePicker();timePickerTarget=edge;
  const parts=/(?:^|T| )(\d\d):(\d\d)(?::(\d\d))?/.exec(by('range-'+edge).value);
  ['hour','minute','second'].forEach((part,i)=>{by('range-'+part).value=parts?.[i+1]??'00';});
  by('range-clock-title').textContent=edge==='start'?'Pick start time':'Pick end time';
  by('range-clock-picker').hidden=false;by('range-'+edge+'-pick').setAttribute('aria-expanded','true');by('range-hour').focus();
};
by('range-use-time').onclick=()=>{
  if(!timePickerTarget)return;
  const field=by('range-'+timePickerTarget);
  const enteredDate=/^\d{4}-\d\d-\d\d(?=[T ])/.exec(field.value.trim());
  if(enteredDate)by('range-'+timePickerTarget+'-date').value=enteredDate[0];
  const offset=/(Z|[+-]\d\d:?\d\d)$/i.exec(field.value)?.[0]??'';
  field.value=['hour','minute','second'].map(part=>by('range-'+part).value).join(':')+offset;
  dismissTimePicker(true);
};
by('range-cancel-time').onclick=()=>dismissTimePicker(true);
by('range-dialog').addEventListener('close',()=>dismissTimePicker());
function fillRange(requested){
  dismissTimePicker();
  const axis=by('range-unit').value;
  const extent=fullRange(axis);
  const [start,end]=requested??(axis===unit?view:extent)??[0,1];
  const ref=chartReference(axis),neutral=excelClock(ref);
  const display=value=>axis==='clock'?formatClock(value,!neutral):
    axis==='sample'?String(Math.round(value)+1):formatDuration(value,.1).replace('−','-');
  rangeDefaults=[];
  for(const [name,value] of [['start',start],['end',end]]){
    const field=by('range-'+name), date=by('range-'+name+'-date');
    const showDate=axis==='clock';
    by('range-'+name+'-calendar').hidden=!showDate;
    by('range-'+name+'-pick').hidden=!showDate;
    by('range-'+name+'-label').textContent=(name==='start'?'Start':'End')+(showDate?' time':'');
    field.inputMode=axis==='sample'?'numeric':'text';
    field.value=display(value);
    if(showDate){
      const [day,clock]=field.value.split(' ');
      date.value=day;date.min=formatClock(extent[0]).slice(0,10);date.max=formatClock(extent[1]).slice(0,10);
      field.value=clock;
    }
    rangeDefaults.push({value,text:field.value,date:date.value});
  }
  by('range-reference').textContent='Chart reference: '+ref.data.name;
  by('range-extent').textContent='Combined displayed extent: '+extent.map(display).join(' to ');
  const span=(c)=>{const xs=coordinates(c,axis),shift=offset(c,axis);return [xs[0]-shift,xs.at(-1)-shift].map(display).join(' to ');};
  by('range-availability').replaceChildren(...activeCaptures(axis).map(c=>el('li',c.data.name+(c===ref?' (reference)':'')+': '+span(c))));
  by('range-current').disabled=axis!==unit;
  const durations=axis==='sample'?[[100,'100 samples'],[500,'500 samples'],[1000,'1,000 samples'],[5000,'5,000 samples']]:
    [[300,'5 minutes'],[900,'15 minutes'],[1800,'30 minutes'],[3600,'hour']];
  const shortcuts=durations.map(([size,title])=>[size-(axis==='sample'?1:0),title])
    .filter(([size])=>extent[1]-extent[0]>=size).flatMap(([size,title])=>[[size,'First '+title],[-size,'Last '+title]]);
  by('range-last-label').hidden=!shortcuts.length;
  by('range-last').replaceChildren(option('','Choose duration'),...shortcuts.map(([seconds,text])=>option(seconds,text)));
  by('range-help').textContent=axis==='clock'?
    'Type or paste a time, or use Pick time to select hours, minutes and seconds. Typed fractions and explicit offsets are supported. '+(neutral?'This reference uses a timezone-neutral Excel clock.':'Unqualified times use the UTC chart clock.'):
    axis==='sample'?'Enter whole, one-based sample numbers. Fractions do not identify a sample.':
    'Enter '+(axis==='estimated'?'estimated':'recorded')+' elapsed time as HH:mm:ss.sss or seconds. Hours may exceed 24.';
  by('range-error').textContent='';
}
by('open-range').onclick=()=>{
  const modes={sample:'Sample numbers',clock:'Recorded date and time',elapsed:'Recorded elapsed seconds',estimated:'Estimated elapsed seconds'};
  const options=Object.entries(modes).filter(([axis])=>axis==='clock'?Number.isFinite(clockBase()):activeCaptures(axis).length);
  if(!options.length){status('Import or create a capture before setting a viewing range.',true);return;}
  by('range-unit').replaceChildren(...options.map(([axis,title])=>option(axis,title)));
  by('range-unit').value=options.some(([axis])=>axis===unit)?unit:options[0][0];
  fillRange();by('range-dialog').showModal();
};
by('range-unit').onchange=()=>fillRange();
by('range-current').onclick=()=>fillRange(view);
by('range-full').onclick=()=>fillRange(fullRange(by('range-unit').value));
by('range-last').onchange=event=>{
  if(event.target.value){
    const [start,end]=fullRange(by('range-unit').value),size=Number(event.target.value);
    fillRange(size>0?[start,start+size]:[end+size,end]);
  }
};
by('apply-range').onclick=()=>{
  const axis=by('range-unit').value;
  const values=['start','end'].map(name=>{
    const text=by('range-'+name).value.trim();
    return axis==='clock'&&!/^\d{4}-\d\d-\d\d/.test(text)?by('range-'+name+'-date').value+' '+text:text;
  });
  const [start,end]=values.map((value,i)=>{
    const name=i===0?'start':'end',original=rangeDefaults[i];
    if(original&&axis!=='sample'&&by('range-'+name).value===original.text&&
        (axis!=='clock'||by('range-'+name+'-date').value===original.date))return original.value;
    return chartRangeValue(value,axis,clockBase());
  });
  const error=by('range-error');
  if(start===null||end===null||!Number.isFinite(end-start)){
    error.textContent=axis==='clock'?'Enter a valid date and time at both ends.':axis==='sample'?
      'Enter whole sample numbers. Fractional sample numbers are invalid.':'Enter valid elapsed times at both ends.';return;
  }
  if(end<=start){error.textContent='Enter a valid start and a later end.';return;}
  const extent=fullRange(axis);
  if(start<extent[0]-.00051||end>extent[1]+.00051){error.textContent='The requested range is outside the available data extent.';return;}
  if(!activeCaptures(axis).some(c=>{
    const xs=coordinates(c,axis), shift=offset(c,axis);
    return xs[lowerBound(xs,start+shift-1e-7)]<=end+shift+1e-7;
  })){error.textContent='No visible samples fall inside that interval.';return;}
  pausePlayback();unit=axis;by('unit').value=axis;
  view=[start,end];cursor=null;by('range-dialog').close();
  updateTrend(true);
};
function clearMeasurement(){
  measurement=[null,null];measurementUnit=unit;measuringCursor=null;
  measurementFractions=null;
}
function saveMeasurementAnchor(){
  measurementFractions=measurement&&by('measurement-anchor').value==='view'?
    measurement.map(value=>value===null?null:(value-view[0])/(view[1]-view[0])):null;
}
by('measurement-anchor').onchange=()=>{saveMeasurementAnchor();updateTrend();};
function moveMeasurement(handle,value){
  const other=1-handle;
  if(by('measurement-lock').checked&&measurement[other]!==null&&measurement[handle]!==null){
    shiftMeasurement(value-measurement[handle]);
    return;
  }
  measurement[handle]=value;
  saveMeasurementAnchor();
}
function shiftMeasurement(step){
  const extent=fullRange(unit);
  if(!extent)return;
  const [first,last]=[...measurement].sort((a,b)=>a-b);
  const low=extent[0]-first,high=extent[1]-last;
  if(low>high){status('The measurement window is wider than the displayed data extent.',true);return;}
  const shift=clamp(low,step,high);
  measurement=measurement.map(value=>value+shift);saveMeasurementAnchor();updateTrend();
}
for(const [id,direction] of [['measurement-back',-1],['measurement-next',1]])by(id).onclick=()=>{
  if(!measurement?.every(Number.isFinite))return;
  const size=Math.abs(measurement[1]-measurement[0])||(view[1]-view[0])*.1;
  shiftMeasurement(direction*size);
};
by('measure').onclick=()=>{
  if(measurement)measurement=null;
  else{
    measurementUnit=unit;
    measurement=[.28,.7].map(fraction=>view[0]+(view[1]-view[0])*fraction);
  }
  measuringCursor=null;
  canvas.classList.remove('placing-measurement');
  saveMeasurementAnchor();
  by('measurement').hidden=true;
  by('measurement-details').hidden=!measurement;
  by('measurement-details').setAttribute('aria-expanded','false');
  by('measure').setAttribute('aria-pressed',String(!!measurement));
  updateTrend();
};
function setMeasurementDetails(open){
  const panel=by('measurement');
  panel.hidden=!open;
  if(panel.hidden){measuringCursor=null;canvas.classList.remove('placing-measurement');}
  by('measurement-details').setAttribute('aria-expanded',String(!panel.hidden));
  updateTrend();
}
by('measurement-details').onclick=()=>setMeasurementDetails(by('measurement').hidden);
by('measurement-close').onclick=()=>{setMeasurementDetails(false);by('measurement-details').focus();};
for(const [i,id] of ['place-a','place-b'].entries())by(id).onclick=()=>{
  measuringCursor=measuringCursor===i?null:i;renderMeasurement();
};
by('clear-measurement').onclick=()=>{clearMeasurement();updateTrend();};
function measurementPens(c){
  return c.pens.flatMap((pen,i)=>pen.visible&&pen.column>=0?[[pen,c.id+':'+i]]:[]);
}
function renderMeasurementPens(){
  const entries=activeCaptures().flatMap(c=>measurementPens(c).map(([p,key])=>[c,p,key]));
  const panel=by('measurement-pens');
  const signature=JSON.stringify(entries.map(([c,p,key])=>[c.data.name,key,p.name,p.color,hiddenMeasurements.has(key),hiddenMeasurements.has('capture:'+c.id)]));
  if(panel.dataset.signature===signature)return;
  panel.dataset.signature=signature;
  const rows=[];
  for(const c of new Set(entries.map(([capture])=>capture))){
    const key='capture:'+c.id,labelNode=el('label',undefined,{class:'inline'});
    const input=toggle(!hiddenMeasurements.has(key),'Show results for '+c.data.name);
    input.onchange=()=>{if(input.checked)hiddenMeasurements.delete(key);else hiddenMeasurements.add(key);updateTrend();};
    labelNode.append(input,el('strong',c.data.name));rows.push(labelNode);
  }
  panel.replaceChildren(...rows,...entries.map(([c,pen,key])=>{
    const title=c.data.name+' · '+pen.name, labelNode=el('label',undefined,{class:'inline'});
    const input=toggle(!hiddenMeasurements.has(key),title);
    input.onchange=()=>{if(input.checked)hiddenMeasurements.delete(key);else hiddenMeasurements.add(key);updateTrend();};
    labelNode.append(input,penSwatch(c,pen),document.createTextNode(title));
    return labelNode;
  }));
}
function measuredStatistics(){
  const target=by('measurement-stat-values');
  target.replaceChildren();
  if(!measurement?.every(Number.isFinite))return;
  const [lo,hi]=[...measurement].sort((a,b)=>a-b);
  const band=by('band').valueAsNumber;
  for(const c of activeCaptures().filter(item=>!hiddenMeasurements.has('capture:'+item.id))){
    const xs=coordinates(c,unit),shift=offset(c,unit);
    const first=lowerBound(xs,lo+shift),last=lowerBound(xs,hi+shift+1e-8);
    const indexed=timeline(c,unit).slice(first,last);
    target.append(el('h3',c.data.name),el('p',indexed.length+' rows · sample-weighted statistics',{class:'meta'}));
    const table=el('table'),header=table.createTHead().insertRow(),body=table.createTBody();
    for(const title of ['Signal','Min','Max','Mean','Std dev','Peak-to-peak','Valid','Missing / invalid'])
      header.append(el('th',title,{scope:'col'}));
    for(const [pen,key] of measurementPens(c)){
      if(hiddenMeasurements.has(key))continue;
      const row=body.insertRow();
      row.append(el('th',pen.name+(signalUnit(c,pen.column)?' ['+signalUnit(c,pen.column)+']':''),{scope:'row'}),
        ...signalStatistics(c.data,pen.column,indexed).map(value=>el('td',label(value,6))));
    }
    target.append(table);
    const mapping=analysisMapping(c);
    if(mapping.sp<0||mapping.pv<0){
      target.append(el('p','PID statistics need confirmed SP and PV with compatible units.',{class:'meta'}));
      continue;
    }
    const time=measuredBandTime(c.data,mapping,indexed,band,c.gap);
    const pid=analyze(c.data,mapping,indexed,{band,min:by('cv-min').valueAsNumber,max:by('cv-max').valueAsNumber,maxGap:c.gap});
    const metrics=el('dl',undefined,{class:'download-facts'});
    for(const [key,value] of [...pid,['Time within error band · s',time.coverage?time.inside:null],
      ['Valid timed SP/PV coverage · s',time.coverage||null]])metrics.append(el('dt',key),el('dd',label(value,6)));
    target.append(el('p','Timed metrics omit recording gaps and missing pairs. Auto/Manual breakdown requires a verified mode convention.',{class:'meta'}),metrics);
  }
}
function queueMeasurementStatistics(){
  if(!measurement||by('measurement').hidden||!by('measurement-stats').open){
    clearTimeout(measurementStatsTimer);measurementStatsTimer=null;return;
  }
  if(!measurementStatsTimer)measurementStatsTimer=setTimeout(()=>{
    measurementStatsTimer=null;measuredStatistics();
  },110);
}
by('measurement-stats').ontoggle=queueMeasurementStatistics;
const measurementPanel=by('measurement'),measurementHandle=measurementPanel.querySelector('h2');
let measurementGrab=null;
measurementHandle.onpointerdown=event=>{
  if(event.button!==0)return;
  const box=measurementPanel.getBoundingClientRect();
  measurementGrab=[event.clientX-box.left,event.clientY-box.top];
  measurementHandle.setPointerCapture(event.pointerId);
};
measurementHandle.onpointermove=event=>{
  if(!measurementGrab)return;
  const surface=measurementPanel.parentElement.getBoundingClientRect();
  const left=clamp(0,event.clientX-surface.left-measurementGrab[0],Math.max(0,surface.width-measurementPanel.offsetWidth));
  const top=clamp(0,event.clientY-surface.top-measurementGrab[1],Math.max(0,surface.height-measurementPanel.offsetHeight));
  Object.assign(measurementPanel.style,{right:'auto',bottom:'auto',left:left+'px',top:top+'px'});
};
measurementHandle.onlostpointercapture=()=>{measurementGrab=null;};
new ResizeObserver(()=>{
  if(measurementPanel.hidden||!measurementPanel.style.left)return;
  const area=measurementPanel.parentElement;
  for(const [side,available,size] of [['left',area.clientWidth,measurementPanel.offsetWidth],['top',area.clientHeight,measurementPanel.offsetHeight]]){
    const position=Number.parseFloat(measurementPanel.style[side]);
    const clamped=clamp(0,position,Math.max(0,available-size));
    if(position!==clamped)measurementPanel.style[side]=clamped+'px';
  }
}).observe(measurementPanel.parentElement);
function renderMeasurement(){
  if(!measurement||by('measurement').hidden){queueMeasurementStatistics();return;}
  renderMeasurementPens();queueMeasurementStatistics();
  const panel=by('measurement-values');
  const [a,b]=measurement;
  const ref=chartReference();
  const sampleAt=value=>ref&&Number.isFinite(value)?captureInspection(ref,value,false).sample:null;
  const axisLabel=value=>!Number.isFinite(value)?'Unavailable':unit==='sample'?
    (sampleAt(value)?'Sample '+(sampleAt(value).row+1):'Unavailable sample'):
    unit==='clock'&&Number.isFinite(clockBase())?formatClock(clockBase()+value,!excelClock(ref)):
    label(value,6)+(unit==='estimated'?' s estimated':' s recorded elapsed');
  panel.replaceChildren(el('p','A '+axisLabel(a)+' · B '+axisLabel(b)+
    (a!==null&&b!==null?(unit==='sample'?(sampleAt(a)&&sampleAt(b)?' · Δ '+(sampleAt(b).row-sampleAt(a).row)+' samples':''):' · Δ '+label(b-a,6)+' s'):''),{class:'meta'}));
  if(measurementFractions&&by('measurement-lock').checked)
    panel.append(el('p','View anchor locks screen-relative spacing. Zoom changes the measured interval.',{class:'meta'}));
  if(measuringCursor!==null)panel.prepend(el('p','Click the chart to place cursor '+(measuringCursor===0?'A':'B')+'.',{class:'meta',role:'status'}));
  canvas.classList.toggle('placing-measurement',measuringCursor!==null);
  for(const [i,id] of ['place-a','place-b'].entries())by(id).setAttribute('aria-pressed',String(measuringCursor===i));
  if(measurement.every(value=>value===null)||!activeCaptures().length)return;
  const table=el('table'),heading=el('tr');
  for(const name of ['Capture / pen','A','B','Δ B − A'])heading.append(el('th',name,{scope:'col'}));
  const head=el('thead'), body=el('tbody');head.append(heading);table.append(head,body);
  for(const c of activeCaptures().filter(item=>!hiddenMeasurements.has('capture:'+item.id))){
    const [left,right]=measurement.map(value=>captureInspection(c,value,false));
    const sampleLabel=({sample,inGap})=>sample?(Number.isFinite(sample.time)?recordedLabel(c,sample):
      '#'+(sample.row+1)+(unit==='estimated'?' · estimated time':'')):inGap?'Recording gap':'Unavailable';
    const stamp=el('tr');
    const delta=Number.isFinite(left.sample?.time)&&Number.isFinite(right.sample?.time)?
      label(right.sample.time-left.sample.time,6)+' s recorded':'Unavailable';
    const sampleDelta=left.sample&&right.sample?' · '+(right.sample.row-left.sample.row)+' samples':'';
    stamp.append(el('th',c.data.name,{scope:'row'}),el('td',sampleLabel(left)),el('td',sampleLabel(right)),el('td',delta+sampleDelta));
    body.append(stamp);
    for(const [pen,key] of measurementPens(c)){
      if(hiddenMeasurements.has(key))continue;
      const x=left.sample?number(c.data.rows[left.sample.row][pen.column]):null;
      const y=right.sample?number(c.data.rows[right.sample.row][pen.column]):null;
      const row=el('tr');
      row.append(el('th',pen.name+(signalUnit(c,pen.column)?' ['+signalUnit(c,pen.column)+']':''),{scope:'row'}),el('td',label(x,8)),el('td',label(y,8)),
        el('td',x===null||y===null?'Unavailable':label(y-x,8)));
      body.append(row);
    }
  }
  panel.append(table);
}
function zoom(factor, anchor = (view[0]+view[1])/2) {
  const next=view.map(edge=>anchor+(edge-anchor)*factor);
  if (next[1]-next[0] >= (unit==='sample'?1:.001)) {view=next;updateTrend(true);}
}
by('zoom-in').onclick=()=>zoom(.6);
by('zoom-out').onclick=()=>zoom(1.65);
const pointer = event => view[0]+(event.clientX-canvas.getBoundingClientRect().left-bounds.left)/bounds.width*(view[1]-view[0]);
canvas.addEventListener('wheel',event=>{event.preventDefault();zoom(event.deltaY>0?1.18:.85,pointer(event));},{passive:false});
canvas.onpointerdown=event=>{
  if(event.button!==0)return;
  pausePlayback();canvas.setPointerCapture(event.pointerId);
  const value=pointer(event), tolerance=10*(view[1]-view[0])/bounds.width;
  const index=measurement?.findIndex(position=>Number.isFinite(position)&&Math.abs(value-position)<=tolerance)??-1;
  const handle=measurement?(measuringCursor??index):-1;
  if(handle>=0){
    drag={handle};moveMeasurement(handle,clamp(view[0],value,view[1]));measuringCursor=null;updateTrend();
  }else drag={x:event.clientX,view:[...view]};
};
canvas.onpointermove=event=>{
  if(drag?.handle!==undefined&&measurement){
    moveMeasurement(drag.handle,clamp(view[0],pointer(event),view[1]));updateTrend();return;
  }
  if(drag){const delta=(event.clientX-drag.x)/bounds.width*(drag.view[1]-drag.view[0]);view=drag.view.map(v=>v-delta);}
  if(playing)return;playbackPoint=null;if(qualityPointer){qualityPointer=null;updateQualityNav();}hoverPoint={x:event.clientX,y:event.clientY};cursor=pointer(event);updateTrend();
};
canvas.onpointerup=canvas.onpointercancel=()=>{drag=null;updateTrend(true);};
for (const id of ['scope','band','cv-min','cv-max']) by(id).onchange=()=>{renderMetrics();scheduleSave();};
new ResizeObserver(()=>updateTrend()).observe(canvas);
const mappingHelp={
  time:'Recorded date/time or elapsed timestamp.',sp:'Setpoint for the mapped PV.',pv:'Measured process value.',
  cv:'Controller output.',marker:'Recorded event identifier.',note:'Recorded event description.'
};
const metricHelp={
  'Mean error':'Average setpoint minus process value. A negative value means PV is above SP on average.',
  'Peak |error|':'Largest absolute difference between PV and SP.',
  'Within error band · %':'Percentage of valid SP/PV pairs within the allowed error band.',
  'CV total movement':'Sum of absolute controller output changes between consecutive valid samples.',
  'PV standard deviation':'How spread out the recorded process values are.',
  'Integrated |error|':'Area under absolute error over valid consecutive recorded intervals.'
};
const standardColors=[
  ['Red','#ff0000'],['Green','#00b050'],['Blue','#0070c0'],['Orange','#ff7900'],
  ['Yellow','#ffd600'],['Purple','#a020f0'],['Cyan','#00d5e8'],['Cyan accent','#00b0f0'],
  ['Amber','#c78a00'],['White','#f5f5f5'],['Black','#202020'],['Gray','#808080'],
  ['Brown','#8b5a2b'],['Magenta','#ff00cc'],['Pink','#ff69b4'],
  ['Light blue','#79bdf5'],['Dark blue','#285597'],['Light green','#8ed492'],['Dark green','#18724f'],
  ['Light brown','#d5a879'],['Dark brown','#633c29'],['Light purple','#c6a4fa'],['Dark purple','#6940a3'],
  ['Light red','#f68d8e'],['Dark red','#a62d49'],['Light orange','#ffb877'],['Dark orange','#ac571b'],
  ['Light gray','#bcc8d3'],['Dark gray','#566574']
];

const qualityTypes=[
  ['missing','Missing timestamps','A recorded row has no timestamp. Its signal values are still recorded.'],
  ['invalid','Invalid timestamps','A timestamp is present but cannot be read using the selected format.'],
  ['gaps','Timestamp gaps','An adjacent positive interval exceeds four times the median of adjacent positive intervals.'],
  ['duplicates','Duplicate timestamps','Two adjacent valid timestamps are equal.'],
  ['reversed','Reversed timestamps','A valid timestamp is earlier than the preceding valid timestamp on the adjacent row.'],
  ['blank','Blank signal values','At least one configured source value is empty.'],
  ['bad','Invalid signal values','A configured source value is nonnumeric or an Excel error.']
];
let qualityPointer=null,qualityRows={};
function renderQuality(){
  const overview=by('quality-overview'),stats=by('quality-statistics'),summary=by('quality-summary');
  const picker=by('quality-issue'),prior=picker.value;
  overview.replaceChildren();stats.replaceChildren();picker.replaceChildren();qualityRows={};
  summary.className='';
  summary.textContent='Select a capture to inspect recording quality.';
  by('quality-details').hidden=!selected;
  renderInterval();
  if(selected){
    const c=selected,q=c.quality, counts=valueQuality(c,undefined,true);
    qualityRows={...q.issues,blank:counts.blankRows,bad:counts.badRows};
    overview.append(el('dt','Recorded rows'),el('dd',label(c.index.length,0)));
    const issues=qualityTypes.filter(([key])=>qualityRows[key].length);
    const significant=issues.filter(([key])=>qualityEmphasis(qualityRows[key].length,c.index.length).level==='substantial');
    const timingIssue=significant.some(([key])=>['gaps','duplicates','reversed','missing','invalid'].includes(key));
    const details=significant.map(([key,title])=>{
      const count=qualityRows[key].length;
      const share=label(qualityEmphasis(count,c.index.length).percent,1);
      return key==='duplicates'
        ? label(count,0)+' of '+label(c.index.length,0)+' rows ('+share+'%) repeat the preceding timestamp.'
        : title+': '+label(count,0)+' affected rows ('+share+'%).';
    });
    summary.className=significant.length?'quality-warning':'';
    summary.textContent=significant.length
      ? ['Significant recording issues.',...details,timingIssue?'Time-based analysis may be affected.':'Signal analysis may be affected.'].join(' ')
      : issues.length?'Issues detected in '+issues.length+(issues.length===1?' category.':' categories.'):'No detected issues.';
    for(const [key,title,description] of qualityTypes){
      const rows=qualityRows[key],count=rows.length;
      const severity=qualityEmphasis(count,c.index.length);
      const attrs={title:description+' Affected rows: '+count+' of '+c.index.length+' ('+label(severity.percent,1)+'%).'};
      const value=String(key==='blank'?counts.blanks:key==='bad'?counts.invalid:count);
      (count?overview:stats).append(el('dt',title,attrs),el('dd',value,attrs));
      const entry=option(key,title+' ('+count+')');entry.disabled=!count;picker.append(entry);
    }
    const explanation='Median of positive intervals between adjacent valid timestamps. At least two intervals are required.';
    overview.append(el('dt','Observed interval',{title:explanation}),el('dd',q.nominal===null?'Unknown':label(q.nominal,6)+' s median',{title:explanation}));
    const rate=number(metadataValue(c,'rate'));
    const seconds=value=>value===null?'Unknown':label(value,6)+' s';
    const frequency=value=>value===null?'Unknown':label(value,4)+' Hz';
    const expected=rate>0?1/rate:q.nominal;
    const excess=expected===null?null:q.issues.gaps.reduce((total,row)=>total+Math.max(0,q.rows[row].time-q.rows[row-1].time-expected),0);
    const missed=rate>0?q.issues.gaps.reduce((total,row)=>total+Math.max(0,Math.round((q.rows[row].time-q.rows[row-1].time)*rate)-1),0):null;
    for(const [title,value] of [
      ['Nominal recording rate',frequency(rate>0?rate:null)],
      ['Effective recorded frequency',frequency(q.effectiveRate)],
      ['Recorded time span',seconds(q.duration)],
      ['Gap threshold',seconds(Number.isFinite(q.gap)?q.gap:null)],
      ['Longest detected gap',seconds(q.gaps?q.longestGap:null)],
      ['Estimated missing time in detected gaps',seconds(excess)],
      ['Estimated missed samples in detected gaps',missed??'Unknown'],
    ])stats.append(el('dt',title),el('dd',String(value)));
  }
  picker.value=qualityRows[prior]?.length?prior:[...picker.options].find(o=>!o.disabled)?.value??'';
  updateQualityNav();
}
function updateQualityNav(){
  const type=by('quality-issue').value, count=qualityRows[type]?.length??0;
  const current=qualityPointer?.type===type?qualityPointer.index:-1;
  by('quality-issue').disabled=!count;
  by('quality-locate').disabled=!count;
  by('quality-prev').disabled=current<=0;
  by('quality-next').disabled=current<0||current+1>=count;
  by('quality-position').textContent=current<0?(count?'Choose Locate to inspect the first occurrence.':'No navigable issues.'):
    'Occurrence '+(current+1)+' of '+count+' · sample '+(qualityRows[type][current]+1)+(unit==='sample'?' · Sample Number':'');
}
function locateQuality(index){
  const c=selected,type=by('quality-issue').value,row=qualityRows[type]?.[index];
  if(!c||row===undefined)return;
  pausePlayback();
  if(!c.visible){c.visible=true;renderCaptures();renderMarkers();renderPIDComparison();}
  const points=['gaps','duplicates','reversed'].includes(type)?[row-1,row]:[row];
  if(points.some(p=>!Number.isFinite(pointAt(c,p)))){unit='sample';by('unit').value=unit;}
  const position=pointAt(c,row),other=pointAt(c,points[0]);
  if(!Number.isFinite(position))return;
  const extent=Math.max(Math.abs(position-other)*.75,unit==='sample'?5:(c.quality.nominal??1)*5);
  view=[Math.min(position,other)-extent,Math.max(position,other)+extent];cursor=position;
  qualityPointer={c,type,index,points,row};updateQualityNav();updateTrend(true);status('');
}
by('quality-issue').onchange=()=>locateQuality(0);
by('quality-locate').onclick=()=>locateQuality(0);
by('quality-prev').onclick=()=>locateQuality(qualityPointer.index-1);
by('quality-next').onclick=()=>locateQuality(qualityPointer.index+1);
function valueQuality(c,sourceColumns=[...new Set(c.pens.filter(p=>p.column>=0).map(p=>p.column))], locate=false){
  let blanks=0,invalid=0;const blankRows=[],badRows=[];
  for(const [index,row] of c.data.rows.entries())for(const column of sourceColumns){
    const value=row[column],token=c.data.typedRows?.[index]?.[column];
    if(value==null||String(value).trim()===''){
      if(token?.startsWith('E:')){invalid++;if(locate&&badRows.at(-1)!==index)badRows.push(index);}
      else {blanks++;if(locate&&blankRows.at(-1)!==index)blankRows.push(index);}
    }else if(number(value)===null){invalid++;if(locate&&badRows.at(-1)!==index)badRows.push(index);}
  }
  return locate?{blanks,invalid,blankRows,badRows}:[blanks,invalid];
}
function configurationTable(list) {
  const table=el('table'),head=table.createTHead().insertRow();
  head.append(el('th','Configuration'));
  for(const c of list)head.append(el('th',c.data.name,{title:c.data.name}));
  const body=table.createTBody();
  for(const [key,title] of pidFields){
    if(!list.some(c=>metadataValue(c,key)!==''))continue;
    const row=body.insertRow();row.append(el('th',title,{scope:'row'}));
    for(const c of list){
      const value=metadataValue(c,key);
      const text=value===''?'Unavailable':value;
      const origin=Object.hasOwn(c.pid,key)?c.pidOrigins[key]==='Web'?'Entered on web':'From workspace':'Imported from Excel INFO';
      row.append(el('td',text,{title:value===''?'Unavailable':origin}));
    }
  }
  const units=list.map(c=>[...new Set(c.pens.filter(p=>p.column>=0).map(p=>p.column))]
    .map(col=>signalUnit(c,col)?c.data.header[col]+': '+signalUnit(c,col):'').filter(Boolean));
  if(units.some(u=>u.length)){
    const row=body.insertRow();row.append(el('th','Signal units',{scope:'row'}));
    for(const labels of units)row.append(el('td',labels.join('; ')||'Unavailable'));
  }
  if(!body.rows.length){const row=body.insertRow(),cell=el('td','No documented configuration.');cell.colSpan=list.length+1;row.append(cell);}
  return table;
}
function renderPIDComparison(){
  const target=by('pid-comparison'),visible=captures.filter(c=>c.visible);
  target.replaceChildren(visible.length>=2?configurationTable(visible):el('p','Show two or more captures to compare their configuration.',{class:'meta'}));
}
function renderPID(){
  const container=by('pid-fields');container.replaceChildren();
  const general=by('general-fields'),units=by('general-units');
  general.replaceChildren();units.replaceChildren();
  renderPIDComparison();
  if(!selected){container.append(el('p','Select a capture to view its configuration.',{class:'meta'}));return;}
  const c=selected;
  const controller=el('div',undefined,{class:'pid-field-group'});
  const testFields=el('div',undefined,{class:'pid-field-group'});
  const testKeys=new Set(['tune','rate','system','testDate','engineer','company','conditions','engineerNotes']);
  for(const [key,title,description] of pidFields){
    const field=el('label',title,{title:description});
    const input=key==='engineerNotes'?el('textarea',undefined,{rows:2,maxlength:4000,title:description})
      :el('input',undefined,{type:'text',maxlength:120,title:description});
    input.value=metadataValue(c,key);input.placeholder='Unknown';input.setAttribute('aria-description',description);
    const origin=el('small',Object.hasOwn(c.pid,key)?c.pidOrigins[key]==='Web'?'Entered on web':'From workspace':c.importedPID[key]!==undefined?'Imported from Excel INFO':'Optional · enter if known');
    input.onchange=()=>{c.pid[key]=input.value.trim();c.pidOrigins[key]='Web';origin.textContent='Entered on web';renderPIDComparison();scheduleSave();};
    field.append(input,origin);(testKeys.has(key)?testFields:controller).append(field);
  }
  container.append(controller);general.append(testFields);
  for(const [col,name] of c.data.header.entries()){
    if(!name||!signalUnit(c,col)&&!c.pens.some(p=>p.column===col)&&!Object.hasOwn(c.signalUnits,col))continue;
    const field=el('label',name),input=el('input',undefined,{type:'text',maxlength:80,title:'Engineering units for this recorded source column. Documentation only.'});
    input.value=signalUnit(c,col);input.placeholder='Unknown';
    const origin=el('small',Object.hasOwn(c.signalUnits,col)?'Entered on web':input.value?'Imported from Excel UNIT / PEN':'Optional');
    input.onchange=()=>{c.signalUnits[col]=input.value.trim();origin.textContent='Entered on web';renderPIDComparison();updateTrend();scheduleSave();};
    field.append(input,origin);units.append(field);
  }
}
by('pid-info').onclick=event=>{
  event.preventDefault();
  const info=by('pid-description');info.hidden=!info.hidden;event.currentTarget.setAttribute('aria-expanded',String(!info.hidden));
};
function renderInterval(){
  const c=selected;
  by('interval-mode').disabled=!c;
  by('interval-mode').value=c?.intervalMode??'auto';
  by('interval').value=c?.manualInterval??'';
  by('interval').disabled=by('accept-interval').disabled=!c||c.intervalMode!=='manual';
  const detected=c?.quality.nominal;
  const note=detected>0?'Detected: '+label(detected,6)+' s. ':'No reliable detected interval. ';
  by('interval-state').textContent=!c?'':note+(c.interval>0?(c.intervalMode==='manual'?'Manual: ':'Auto: ')+label(c.interval,6)+' s active.':'Estimated interval unavailable.');
}
by('interval-mode').onchange=event=>{
  if(!selected)return;
  const c=selected;
  if(c===playing?.c)pausePlayback();
  c.intervalMode=event.target.value;timeCoordinates(c);renderInterval();status('');
  if(unit==='estimated'&&c.visible){
    if(!captures.some(item=>item.visible&&item.interval>0)){unit='sample';by('unit').value=unit;}
    fit();
  }else updateTrend(true);
};
by('accept-interval').onclick=()=>{
  if(!selected)return;
  const n=by('interval').valueAsNumber;
  if(!(n>0&&Number.isFinite(n)&&Number.isFinite(n*selected.index.length)))return status('Enter a finite positive interval in seconds.',true);
  if(selected===playing?.c)pausePlayback();
  selected.intervalMode='manual';selected.manualInterval=n;timeCoordinates(selected);renderInterval();
  if(!selected.visible){updateTrend(true);status('Manual interval saved for the selected capture.');return;}
  unit='estimated';by('unit').value=unit;
  fit();status('Manual estimated interval applied.');
};
function alignTo(row){
  if(!selected || captures.filter(c=>c.visible).length<2)return status('Show at least two captures before aligning.',true);
  if(!Number.isInteger(row)||row< -1||row>=selected.index.length)return status('Choose a sample recorded in the selected capture.',true);
  if(row>=0&&['elapsed','clock'].includes(unit)&&!Number.isFinite(selected.index[row].time))
    return status('This reference has no recorded timestamp. Use Sample Number or Estimated Time.',true);
  pausePlayback();selected.reference=row;fit();renderMarkers();status('Alignment applied to '+captureName(selected)+'.');
}

let hoverPoint=null, playing=null, timer=null, playStart=null, markerEdit=null;
canvas.onpointerleave=()=>{hoverPoint=null;by('floating-inspector').hidden=true;};
by('floating').onchange=()=>{savePreferences();updateTrend();};
canvas.onkeydown=event=>{
  if(!['ArrowRight','ArrowLeft','ContextMenu'].includes(event.key)&&!(event.shiftKey&&event.key==='F10'))return;
  event.preventDefault();
  if(event.key==='ContextMenu'||event.key==='F10'){by('chart-menu').showModal();return;}
  const c=chartReference();
  if(!c||!coordinates(c,unit).length)return;
  const coords=coordinates(c,unit);
  const prior=cursor===null?-1:closest(coords,cursor+offset(c,unit));
  const i=Math.max(0,Math.min(coords.length-1,prior+(event.key==='ArrowRight'?1:-1)));
  placeCursor(coords[i]-offset(c,unit));
};
function placeCursor(location,c=null,row=null){
  playbackPoint=c?{location,c,row}:null;qualityPointer=null;updateQualityNav();cursor=location;
  if(cursor<view[0]||cursor>view[1]){
    const half=(view[1]-view[0])/2;view=[cursor-half,cursor+half];updateTrend(true);
  } else updateTrend();
}
function pausePlayback(message){
  if(timer!==null)clearTimeout(timer);
  timer=null;
  if(playing)by('play-status').textContent=message??'Paused';
  playing=null;by('play').textContent='Play';
}
function nextSample(){
  const session=playing;
  if(!session)return;
  const {c,rows,timing}=session;
  if(session.i+1>=rows.length){
    if(by('loop').checked){session.i=0;placeCursor(pointAt(c,rows[0].row),c,rows[0].row);}
    else{pausePlayback('End of range');renderPlayback();return;}
  }
  const dt=timing==='recorded'?rows[session.i+1].time-rows[session.i].time:timing==='estimated'?c.interval:1;
  timer=setTimeout(()=>{
    if(playing!==session)return;
    session.i++;placeCursor(pointAt(c,rows[session.i].row),c,rows[session.i].row);nextSample();
  },Math.max(8,Math.min(2147483647,dt*1000/Number(by('speed').value))));
}
function playbackRows(c,timing){
  const rows=timing==='recorded'?c.quality.recorded:c.index;
  const [start,end]=c.playRange;
  return start===null&&end===null?rows:rows.filter(s=>s.row>=(start??0)&&s.row<=(end??c.index.length-1));
}
function renderPlayback(){
  const c=chartReference(),usable=!!c&&c.index.length>0;
  const point=usable?captureAt(c):null;
  const [start,end]=c?.playRange??[null,null];
  for(const id of ['timing','speed','loop','play-origin'])by(id).disabled=!usable;
  by('timing').options[0].disabled=!usable||c.quality.recorded.length<2;
  by('timing').options[2].disabled=!usable||!c.interval;
  if(usable&&by('timing').selectedOptions[0]?.disabled)by('timing').value='samples';
  by('play').disabled=!usable;
  by('stop').disabled=!playing&&!playStart;
  by('play-set-start').disabled=by('play-set-end').disabled=!point;
  const selectedPoint=selected?.visible&&captureAt(selected);
  by('add-marker').disabled=by('menu-marker').disabled=!selectedPoint;
  by('menu-align').disabled=!selectedPoint||captures.filter(c=>c.visible).length<2;
  if(by('alignment').value==='cursor')by('align').disabled=!selectedPoint||captures.filter(c=>c.visible).length<2;
  by('play-reset').disabled=start===null&&end===null;
  by('play-fit').disabled=!usable||start===null||end===null||
    ![start,end].every(row=>Number.isFinite(pointAt(c,row)));
  const next=usable?'Samples '+(start===null?'1':start+1)+' to '+(end===null?c.index.length:end+1):'Select a visible capture';
  if(by('play-range').textContent!==next)by('play-range').textContent=next;
}
for(const [key,index] of [['play-set-start',0],['play-set-end',1]])by(key).onclick=()=>{
  const c=chartReference(),sample=c?captureAt(c):null;
  if(!sample)return;
  const range=[...c.playRange];range[index]=sample.row;
  if(range[0]!=null&&range[1]!=null&&range[0]>range[1]){
    status('Playback start must precede or equal playback end.',true);return;
  }
  pausePlayback();c.playRange=range;status('');updateTrend(true);
};
by('play-reset').onclick=()=>{const c=chartReference();if(c)c.playRange=[null,null];pausePlayback();status('');updateTrend(true);};
by('play-fit').onclick=()=>{
  const c=chartReference();
  if(!c||c.playRange.some(row=>row===null))return;
  const points=c.playRange.map(row=>pointAt(c,row)).filter(Number.isFinite).sort((a,b)=>a-b);
  if(points.length!==2)return;
  const padding=Math.max((points[1]-points[0])*.05,unit==='sample'?.5:.001);
  view=[points[0]-padding,points[1]+padding];updateTrend(true);
};
by('timing').onchange=()=>{pausePlayback();status('');updateTrend();};
by('play').onclick=()=>{
  if(playing){pausePlayback();renderPlayback();return;}
  const c=chartReference(),timing=by('timing').value;
  if(!c?.visible)return status('Select a visible capture to play.',true);
  if(timing==='estimated'&&!c.interval)return status('Fixed-interval playback requires a detected or manual recording interval.',true);
  const rows=playbackRows(c,timing);
  if(rows.length<2)return status(timing==='recorded'?'This range needs two recorded timestamps. Widen it or use sample-based playback.':'Playback needs at least two samples in the selected range.',true);
  status('');
  const old=captureAt(c)?.row;
  if(rows.some(sample=>!Number.isFinite(pointAt(c,sample.row)))){
    unit='sample';by('unit').value=unit;fit();
    status('Sample Number shows the playback samples that lack a coordinate on the previous axis.');
  }
  let i=by('play-origin').value==='cursor'?Math.max(0,rows.findIndex(s=>s.row===old)):0;
  if(i===rows.length-1&&!by('loop').checked)i=0;
  const point=pointAt(c,rows[i].row);
  if(!Number.isFinite(point))return;
  playStart={capture:c,row:rows[i].row};playing={c,rows,i,timing};
  by('play').textContent='Pause';
  const omitted=c.quality.missing+c.quality.invalid;
  by('play-status').textContent=timing==='recorded'?'Playing · recorded timing'+(omitted?' ('+omitted+' untimed rows skipped)':''):
    timing==='estimated'?'Playing · fixed recording interval':'Playing · sample-based';
  placeCursor(point,c,rows[i].row);renderPlayback();nextSample();
};
by('stop').onclick=()=>{
  pausePlayback('Stopped');status('');by('play-status').textContent='Stopped';renderPlayback();
  if(playStart&&captures.includes(playStart.capture)){const point=pointAt(playStart.capture,playStart.row);if(Number.isFinite(point))placeCursor(point,playStart.capture,playStart.row);}
};
function openMarker(c,index,marker=null){
  if(!c)return;
  if(!Number.isInteger(index))return status('Inspect a sample first to place a marker.',true);
  markerEdit={c,marker};
  by('marker-error').textContent='';by('marker-sample').max=c.data.rows.length;
  by('marker-sample').value=index+1;
  const next=nextMarkerId(c.markers);
  by('marker-id').value=marker?.id??next;by('marker-note').value=marker?.note??'';
  by('marker-delete').hidden=!marker;by('marker-dialog').showModal();
}
by('add-marker').onclick=()=>openMarker(selected,selected?captureAt(selected)?.row:null);
by('marker-save').onclick=()=>{
  const {c,marker}=markerEdit,index=by('marker-sample').valueAsNumber-1,id=by('marker-id').value.trim();
  if(!Number.isInteger(index)||index<0||index>=c.index.length||!id){by('marker-error').textContent='Choose a recorded sample number and enter a label.';return;}
  if((!marker||markerIdentifier(marker.id)!==markerIdentifier(id))&&c.markers.some(other=>other!==marker&&markerIdentifier(other.id)===markerIdentifier(id))){by('marker-error').textContent='Use a unique marker ID within this capture.';return;}
  const value={index,id,note:by('marker-note').value,source:'Website'};
  if(marker)Object.assign(marker,value);else c.markers.push(value);
  by('marker-dialog').close();renderMarkers();updateTrend(true);
};
by('marker-delete').onclick=()=>{
  const {c,marker}=markerEdit;
  c.markers.splice(c.markers.indexOf(marker),1);by('marker-dialog').close();renderMarkers();updateTrend(true);
};
canvas.oncontextmenu=event=>{event.preventDefault();cursor=pointer(event);updateTrend();by('chart-menu').showModal();};
by('menu-marker').onclick=()=>{by('chart-menu').close();by('add-marker').click();};
by('menu-align').onclick=()=>{by('chart-menu').close();alignTo(selected?captureAt(selected)?.row:null);};
by('save-chart').onclick=()=>{
  canvas.toBlob(blob=>{if(blob)downloadBlob(blob,'pid-trend.png');});
  by('chart-menu').close();
};
function chartFullscreen(open) {
  by('trend-panel').classList.toggle('chart-fullscreen',open);
  document.body.classList.toggle('chart-fullscreen-open',open);
  by('fullscreen').textContent=open?'Exit fullscreen':'Fullscreen';
  by('fullscreen').setAttribute('aria-pressed',String(open));
  updateTrend();
}
let nativeFullscreen=false;
by('fullscreen').onclick=async()=>{
  if(by('trend-panel').classList.contains('chart-fullscreen')){
    if(document.fullscreenElement)await document.exitFullscreen();
    chartFullscreen(false);return;
  }
  chartFullscreen(true);
  try{await by('trend-panel').requestFullscreen();}catch{
    // The dedicated viewport still works in embedded or headless browsers.
  }
};
document.addEventListener('fullscreenchange',()=>{
  if(document.fullscreenElement){nativeFullscreen=true;return;}
  if(nativeFullscreen){nativeFullscreen=false;chartFullscreen(false);}
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&by('trend-panel').classList.contains('chart-fullscreen')&&!document.querySelector('dialog[open]')){
    if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
    chartFullscreen(false);by('fullscreen').focus();
  }
});
by('chart-mode').onchange=()=>{renderPens();savePreferences();updateTrend(true);};
const previewVersion=document.documentElement.dataset.preview;
const storageSuffix=previewVersion?'-preview-'+previewVersion:'';
const PREF_KEY='pid-workstation-preferences-v1'+storageSuffix;
const sectionIds=['section-captures','section-alignment','section-markers','section-quality','section-analysis','pid-settings','pid-compare','section-general','section-signal-units','section-pid-tools','section-inspector','section-pens'];
const gridDefaults={majorV:{show:true,count:0},minorV:{show:false,count:2},majorH:{show:true,count:0},minorH:{show:false,count:2}};
const gridLabels={majorV:'Major vertical',minorV:'Minor vertical',majorH:'Major horizontal',minorH:'Minor horizontal'};
const defaults={theme:'dark',left:222,right:265,hideLeft:false,hideRight:false,hidePlayback:false,floating:false,mode:'overlay',palette:'adaptive',sections:{},grid:structuredClone(gridDefaults)};
function readPreferences(){
  try{return cleanPreferences(JSON.parse(localStorage.getItem(PREF_KEY)));}catch{return cleanPreferences(null);}
}
function cleanPreferences(raw){
  const p=raw&&typeof raw==='object'?raw:{};
  const width=(x,fallback)=>typeof x==='number'&&Number.isFinite(x)?Math.max(166,Math.min(500,x)):fallback;
  return {theme:p.theme==='light'?'light':'dark',left:width(p.left,222),right:width(p.right,265),
    hideLeft:p.hideLeft===true,hideRight:p.hideRight===true,floating:p.floating===true,
    mode:p.mode==='stack'?'stack':'overlay',palette:p.palette==='excel'?'excel':'adaptive',hidePlayback:p.hidePlayback===true,
    hideInspector:p.hideInspector===true,hidePens:p.hidePens===true,
    sections:Object.fromEntries(sectionIds.filter(id=>typeof p.sections?.[id]==='boolean').map(id=>[id,p.sections[id]])),
    grid:Object.fromEntries(Object.entries(gridDefaults).map(([key,d])=>{
      const g=p.grid?.[key];
      return [key,{show:typeof g?.show==='boolean'?g.show:d.show,
        count:Number.isInteger(g?.count)&&g.count>=0&&g.count<=(key.startsWith('minor')?4:10)?g.count:d.count}];
    }))};
}
let preferences=readPreferences(),saveTimer,database,sessionReady=false;
let sessionRevision=null,saveConflict=false;
let lastSessionSave=null;
function indicateSession(text){
  const indicator=by('session-indicator');
  const last=lastSessionSave===null?'':' Last successful save: '+new Date(lastSessionSave).toLocaleTimeString()+'.';
  indicator.hidden=false;indicator.textContent=text;indicator.title=text+'.'+last;
}
const revisionOf=state=>state?state.revision??'legacy':null;
function announceSaveConflict(){
  saveConflict=true;
  by('session-indicator').hidden=false;
  by('session-indicator').classList.add('session-conflict');
  by('session-indicator').textContent='Autosave paused';
  by('session-indicator').title='Another tab changed the active workspace. Save this tab as a file before refreshing.';
  status('Another tab changed the active workspace. Autosave is paused here. Save Workspace before refreshing.',true);
}
let notes='';
const clamp=(min,value,max)=>Math.max(min,Math.min(max,value));
function preferredPalette(){
  if(preferences.palette==='excel')return standardColors.slice(0,5).map(([,color])=>color);
  return preferences.theme==='light'?lightPalette:palette;
}
function setTheme(theme){
  preferences.theme=theme;document.documentElement.dataset.theme=theme;
  by('theme').textContent=theme==='light'?'Dark mode':'Light mode';
  const colors=preferredPalette(),known=new Map();
  for(const c of captures)for(const [i,p] of c.pens.entries()){
    const key=signalKey(c,p);
    if(p.defaultColor)p.color=(key&&known.get(key))||colors[i];
    if(key&&!known.has(key))known.set(key,p.color);
  }
  savePreferences();
}
function applyLayout(){
  const node=by('drop');
  node.style.setProperty('--left-width',preferences.left+'px');
  node.style.setProperty('--right-width',preferences.right+'px');
  for(const [side,key,heading] of [['left','hideLeft','captures'],['right','hideRight','analysis']]){
    node.classList.toggle(side+'-closed',preferences[key]);
    by('toggle-'+side).textContent=(preferences[key]?'Show ':'Hide ')+heading;
    by('toggle-'+side).setAttribute('aria-expanded',String(!preferences[key]));
    by('resize-'+side).setAttribute('aria-valuenow',String(preferences[side]));
  }
  by('playback').hidden=preferences.hidePlayback;
  by('toggle-playback').textContent=preferences.hidePlayback?'Show playback':'Hide playback';
  by('toggle-playback').setAttribute('aria-expanded',String(!preferences.hidePlayback));
  for(const [button,id,key,caption] of detailPanels){
    by(id).hidden=preferences[key]===true;
    by(button).textContent=(by(id).hidden?'Show ':'Hide ')+caption;
    by(button).setAttribute('aria-pressed',String(!by(id).hidden));
  }
  updateTrend();
}
by('toggle-playback').onclick=()=>{preferences.hidePlayback=!preferences.hidePlayback;applyLayout();savePreferences();};
const detailPanels=[
  ['toggle-inspector','section-inspector','hideInspector','stationary inspector'],
  ['toggle-pens','section-pens','hidePens','pen configuration']
];
for(const [button,,key] of detailPanels)by(button).onclick=()=>{
  preferences[key]=!preferences[key];applyLayout();savePreferences();
};
const panelMenu=by('panel-visibility');
for(const action of ['collapse','expand','hide','show'])by('panels-'+action).onclick=()=>{
  panelMenu.open=false;panelMenu.querySelector('summary').focus();
  if(action==='collapse'||action==='expand'){
    for(const id of sectionIds)if(id!=='section-captures'&&by(id).getClientRects().length)by(id).open=action==='expand';
    return;
  }
  if(action==='hide'||action==='show'){
    const hide=action==='hide';
    preferences.hideLeft=preferences.hideRight=preferences.hidePlayback=hide;
    preferences.hidePens=preferences.hideInspector=hide;
    showChartDetails(!hide);applyLayout();savePreferences();
  }
};
const initialOpen=id=>id==='section-captures';
for(const id of sectionIds)by(id).ontoggle=()=>{
  const open=by(id).open;
  if(open===(preferences.sections[id]??initialOpen(id)))return;
  preferences.sections[id]=open;savePreferences();
};
function drawGridSettings(){
  const node=by('grid-controls');node.replaceChildren();
  for(const [key,title] of Object.entries(gridLabels)){
    const settings=preferences.grid[key],row=el('div',undefined,{class:'compact-actions'});
    const field=el('label',title,{class:'inline'}),check=toggle(settings.show,title);
    const density=el('select',undefined,{'aria-label':title+' density'});
    const minor=key.startsWith('minor');
    const values=minor?[0,1,2,3,4]:[0,2,3,4,5,6,8,10];
    for(const n of values)density.append(option(n,n===0?'Auto':String(n)));
    density.value=settings.count;density.disabled=!settings.show;
    check.onchange=()=>{settings.show=check.checked;density.disabled=!check.checked;savePreferences();updateTrend();};
    density.onchange=()=>{settings.count=+density.value;savePreferences();updateTrend();};
    field.prepend(check);row.append(field,density);node.append(row);
  }
}
by('chart-settings').onclick=()=>{
  // Keep the dialog inside the fullscreen subtree while preserving its top-layer modality.
  by('trend-panel').append(by('grid-dialog'));drawGridSettings();by('grid-dialog').showModal();
};
by('grid-reset').onclick=()=>{preferences.grid=structuredClone(gridDefaults);drawGridSettings();savePreferences();updateTrend();};
function savePreferences(){
  preferences.floating=by('floating').checked;
  preferences.mode=mode();
  try{localStorage.setItem(PREF_KEY,JSON.stringify(preferences));}catch{}
  scheduleSave();
}
for(const [side,key,sign] of [['left','hideLeft',1],['right','hideRight',-1]]){
  by('toggle-'+side).onclick=()=>{preferences[key]=!preferences[key];applyLayout();savePreferences();};
  const divider=by('resize-'+side);
  divider.setAttribute('aria-valuemin','166');divider.setAttribute('aria-valuemax','500');
  let start;
  divider.onpointerdown=event=>{start={x:event.clientX,width:preferences[side]};divider.setPointerCapture(event.pointerId);};
  divider.onpointermove=event=>{
    if(!start)return;
    preferences[side]=clamp(166,start.width+(event.clientX-start.x)*sign,500);applyLayout();
  };
  divider.onpointerup=divider.onpointercancel=()=>{start=null;savePreferences();};
  divider.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight'].includes(event.key))return;
    event.preventDefault();preferences[side]=clamp(166,preferences[side]+sign*(event.key==='ArrowLeft'?-16:16),500);
    applyLayout();savePreferences();
  };
}
function saveCapture(c){
  return {
      text:c.data.originalText,name:c.data.name,id:c.id,visible:c.visible,mapping:c.mapping,editable:c.editable===true,
      interval:c.interval,intervalMode:c.intervalMode,manualInterval:c.manualInterval,pidConfirmed:c.pidConfirmed,reference:c.reference,pens:c.pens,axes:c.axes,lanes:c.lanes,pid:c.pid,pidOrigins:c.pidOrigins,signalUnits:c.signalUnits,playRange:c.playRange,markers:c.markers
  };
}
function workspace(){
  return {format:'PID-WORKSPACE',version:1, layout:{...preferences},unit,view,cursor,selected:captures.indexOf(selected),notes,chartReferenceId,clockCoordinates:'absolute',name:workspaceName,
    analysis:Object.fromEntries(['scope','band','cv-min','cv-max'].map(id=>[id,by(id).value])), captures:captures.map(saveCapture)};
}
function restoreCaptures(record){
  if(record?.format!=='PID-WORKSPACE'||record.version!==1||!Array.isArray(record.captures))
    throw Error('Choose a supported PID workspace file.');
  const num=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
  const integer=(n,min,max)=>Number.isInteger(n)&&num(n,min,max);
  const ids=new Set();
  return record.captures.map(saved=>{
    if(!saved||typeof saved.text!=='string'||typeof saved.name!=='string'||!integer(saved.id,1,Number.MAX_SAFE_INTEGER)||ids.has(saved.id))
      throw Error('Workspace capture is invalid.');
    ids.add(saved.id);
    const data=importCSV(saved.text,saved.name);
    const column=n=>integer(n,-1,data.header.length-1);
    const mapping=saved.mapping;
    if(!mapping||!['auto','seconds','milliseconds','1900','1904'].includes(mapping.mode)||
        !['time','sp','pv','cv','marker','note'].every(key=>column(mapping[key])))
      throw Error('Workspace column mapping is invalid.');
    const scale=a=>a&&typeof a.manual==='boolean'&&Number.isFinite(a.min)&&Number.isFinite(a.max)&&a.min<a.max;
    if(saved.axes?.length!==2||!saved.axes.every(a=>scale(a)&&(a.color==null||/^#[\da-f]{6}$/i.test(a.color)))||saved.lanes?.length!==5||!saved.lanes.every(scale))
      throw Error('Workspace scales are invalid.');
    if(saved.pens?.length!==5||!saved.pens.every(p=>p&&typeof p.name==='string'&&column(p.column)&&
        /^#[\da-f]{6}$/i.test(p.color)&&num(p.width,.01,20)&&integer(p.axis,0,1)&&
        ['inherit',...Object.keys(styles)].includes(p.style)&&(p.lane==null||integer(p.lane,-1,4))))
      throw Error('Workspace pens are invalid.');
    if(!Array.isArray(saved.markers)||!saved.markers.every(m=>m&&integer(m.index,0,data.rows.length-1)&&
        ['string','number','boolean'].includes(typeof m.id)&&['string','number','boolean'].includes(typeof m.note)))
      throw Error('Workspace annotations are invalid.');
    const c={data,id:saved.id,editable:saved.editable===true&&!data.epoch,color:palette[(saved.id-1)%palette.length],
      visible:saved.visible!==false,reference:integer(saved.reference,-1,data.rows.length-1)?saved.reference:-1,
      interval:null,intervalMode:saved.intervalMode==='manual'||saved.intervalMode===undefined&&saved.interval>0?'manual':'auto',
      manualInterval:num(saved.manualInterval??saved.interval,0.000001,Number.MAX_VALUE/Math.max(1,data.rows.length))?saved.manualInterval??saved.interval:null,
      pidConfirmed:saved.pidConfirmed===true,
      pidOrigins:Object.fromEntries(pidFields.filter(([key])=>saved.pidOrigins?.[key]==='Web').map(([key])=>[key,'Web'])),
      pens:saved.pens,axes:saved.axes,lanes:saved.lanes,
      importedPID:importedMetadata(data),
      signalUnits:Object.fromEntries(Object.entries(saved.signalUnits??{}).filter(([col,value])=>/^\d+$/.test(col)&&column(Number(col))&&typeof value==='string').map(([col,value])=>[col,value.slice(0,80)])),
      playRange:[0,1].map(i=>integer(saved.playRange?.[i],0,data.rows.length-1)?saved.playRange[i]:null),
      pid:Object.fromEntries(pidFields.filter(([key])=>typeof saved.pid?.[key]==='string').map(([key])=>[key,saved.pid[key].slice(0,key==='engineerNotes'?4000:120)]))}
    rebuild(c,mapping);c.markers=saved.markers;return c;
  });
}
function appendCaptures(restored){
  for(const c of restored){
    const base=c.data.name;
    let suffix=2;
    while(captures.some(existing=>existing.data.name===c.data.name)) {
      c.data.name=base+' ('+suffix+')';
      suffix++;
    }
    c.id=++serial;
    c.color=palette[(serial-1)%palette.length];
    captures.push(c);
  }
  selected=restored.at(-1)??selected;
}
function applyWorkspace(record, restored=restoreCaptures(record)){
  pausePlayback();captures.splice(0,captures.length,...restored);
  hiddenMeasurements.clear();
  if(measurement)clearMeasurement();
  serial=captures.reduce((id,c)=>Math.max(id,c.id),0);
  selected=captures[record.selected]??captures.at(-1)??null;
  workspaceName=typeof record.name==='string'?record.name.slice(0,120):'';
  chartReferenceId=captures.some(c=>c.id===record.chartReferenceId)?record.chartReferenceId:null;
  const next=['elapsed','sample','clock','estimated'].includes(record.unit)?record.unit:'sample';
  unit=next==='sample'||captures.some(c=>c.visible&&coordinates(c,next).length)?next:'sample';
  by('unit').value=unit;
  preferences=cleanPreferences(record.layout);
  applyPreferences();
  notes=typeof record.notes==='string'?record.notes.slice(0,10000):'';
  by('engineer-notes').value=notes;
  for(const id of ['scope','band','cv-min','cv-max'])if(typeof record.analysis?.[id]==='string')by(id).value=record.analysis[id];
  const extent=fullRange(unit),candidate=record.view;
  const span=candidate?.[1]-candidate?.[0];
  if((unit!=='clock'||record.clockCoordinates==='absolute')&&candidate?.length===2&&candidate.every(Number.isFinite)&&
    span>0&&Number.isFinite(span)&&(!extent||candidate[0]<=extent[1]&&candidate[1]>=extent[0]&&span<=Math.max(1,extent[1]-extent[0])*100)){
    view=[...record.view];cursor=Number.isFinite(record.cursor)?record.cursor:null;
  }else fit();
  renderPanels();
}
function storage(){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('pid-workstation-session'+storageSuffix,1);
    request.onupgradeneeded=()=>request.result.createObjectStore('state');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
function sessionOperation(mode,action){
  if(!database)return Promise.resolve(undefined);
  return new Promise((resolve,reject)=>{
    const tx=database.transaction('state',mode);
    const request=action(tx.objectStore('state'));
    tx.oncomplete=()=>resolve(request.result);
    tx.onabort=tx.onerror=()=>reject(tx.error);
  });
}
function scheduleSave(){
  if(!sessionReady||!database||saveConflict)return;
  clearTimeout(saveTimer);
  indicateSession('Unsaved changes');
  saveTimer=setTimeout(storeSession,360);
}
function storeSession(){
  if(!sessionReady||!database||saveConflict)return;
  clearTimeout(saveTimer);saveTimer=null;
  const changes=workspace();
  const revision=crypto.randomUUID();
  const savedAt=Date.now();
  indicateSession('Saving workspace');
  const tx=database.transaction('state','readwrite');
  const active=tx.objectStore('state');
  const lookup=active.get('active');
  let conflict=false, wrote=false;
  lookup.onsuccess=()=>{
    if(saveConflict||revisionOf(lookup.result)!==sessionRevision){conflict=true;return;}
    active.put({...changes,revision,savedAt},'active');wrote=true;
  };
  tx.oncomplete=()=>{
    if(conflict)announceSaveConflict();
    else if(wrote){
      sessionRevision=revision;lastSessionSave=savedAt;
      indicateSession(saveTimer?'Unsaved changes':'Workspace saved');
    }
  };
  tx.onabort=tx.onerror=()=>{
    indicateSession('Autosave failed');
    status('Browser session storage is full or unavailable. Save Workspace to keep a copy.',true);
  };
}
function applyPreferences(){
  for(const id of sectionIds)by(id).open=preferences.sections[id]??initialOpen(id);
  by('chart-mode').value=preferences.mode;by('floating').checked=preferences.floating;
  by('palette-default').value=preferences.palette;
  setTheme(preferences.theme);applyLayout();
}
function downloadBlob(blob,name){
  const href=URL.createObjectURL(blob),link=el('a',undefined,{href,download:name});
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(href),5000);
}
function download(text,name,type){downloadBlob(new Blob([text],{type}),name);}
function closeWorkspace(){by('workspace-dialog').close();}
by('workspace-menu').onclick=()=>{by('workspace-error').textContent='';by('workspace-dialog').showModal();};
by('downloads').onclick=()=>by('download-dialog').showModal();
by('import-capture').onclick=()=>{closeWorkspace();by('files').click();};
by('palette-default').onchange=event=>{preferences.palette=event.target.value;setTheme(preferences.theme);renderPens();updateTrend();};
let replacement=null, saveBeforeReplace=false;
const replacementDialog=by('workspace-replace-dialog'), filenameDialog=by('workspace-name-dialog');
function requestReplacement(title,verb,action,always=false){
  if(!always&&!hasWorkspaceContent()){action();return;}
  replacement=action;
  by('workspace-replace-title').textContent=title;
  by('workspace-replace-details').textContent=verb+' This affects '+captures.length+
    ' current captures and their markers, annotations, configurations, comparison settings and workspace notes. Previously exported files will not be deleted.';
  replacementDialog.showModal();
}
function continueReplacement(){
  const action=replacement;replacement=null;
  replacementDialog.close();
  return action?.();
}
replacementDialog.oncancel=()=>{replacement=null;};
by('workspace-continue-cancel').onclick=()=>{replacement=null;};
by('workspace-continue-discard').onclick=continueReplacement;
function openWorkspaceSave(beforeReplace){
  saveBeforeReplace=beforeReplace;
  by('workspace-name').value=workspaceName||'pid-workspace';
  by('workspace-save-error').textContent='';
  by('workspace-save-file').textContent=beforeReplace?'Save workspace file':'Download Workspace JSON';
  filenameDialog.showModal();by('workspace-name').select();
}
by('save-workspace').onclick=()=>openWorkspaceSave(false);
by('workspace-continue-save').onclick=()=>openWorkspaceSave(true);
by('workspace-save-file').onclick=async()=>{
  const name=by('workspace-name').value.trim().replace(/\.json$/i,'')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'');
  const safeName=!name||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)?'pid-workspace':name;
  const text=JSON.stringify({...workspace(),name:safeName});
  if(!saveBeforeReplace){
    download(text,safeName+'.json','application/json');workspaceName=safeName;filenameDialog.close();scheduleSave();return;
  }
  if(typeof window.showSaveFilePicker!=='function'){
    by('workspace-save-error').textContent='This browser cannot confirm a file write. Cancel, download the workspace separately, then reopen this action.';
    return;
  }
  const submit=by('workspace-save-file');
  submit.disabled=true;
  let writer;
  try{
    const handle=await window.showSaveFilePicker({suggestedName:safeName+'.json',types:[{description:'Workspace JSON',accept:{'application/json':['.json']}}]});
    writer=await handle.createWritable();await writer.write(text);await writer.close();
  }catch(error){
    if(writer)try{await writer.abort();}catch{}
    by('workspace-save-error').textContent=error.name==='AbortError'?'Save cancelled. The workspace was kept.':'The file could not be saved. The workspace was kept.';
    return;
  }finally{submit.disabled=false;}
  if(!filenameDialog.open||!replacementDialog.open)return;
  filenameDialog.close();await continueReplacement();
};
by('open-workspace').onclick=()=>by('workspace-file').click();
by('append-workspace').onclick=()=>by('workspace-append-file').click();
const hasWorkspaceContent=()=>captures.length>0||notes.trim().length>0;
by('workspace-file').onchange=async event=>{
  const [file]=event.target.files;event.target.value='';
  if(!file)return;
  try{
    const record=JSON.parse(await file.text());
    const restored=restoreCaptures(record);
    requestReplacement('Open another workspace','The file will replace the active workspace.',()=>{
      applyWorkspace(record,restored);
      if(!workspaceName)workspaceName=file.name.replace(/\.json$/i,'').slice(0,120);
      closeWorkspace();storeSession();status('Workspace restored.');
    });
  }catch(error){by('workspace-error').textContent=error.message;}
};
by('workspace-append-file').onchange=async event=>{
  const [file]=event.target.files;event.target.value='';
  if(!file)return;
  try{
    const restored=restoreCaptures(JSON.parse(await file.text()));
    if(restored.length!==1)throw Error('Import JSON Capture needs a file containing exactly one capture. Use Open Workspace for a complete session.');
    appendCaptures(restored);fit();renderPanels();closeWorkspace();storeSession();status('Independent capture imported.');
  }catch(error){by('workspace-error').textContent=error.message;}
};
function wipe(clearPreferences){
  clearTimeout(saveTimer);saveTimer=null;sessionReady=false;pausePlayback();
  captures.length=0;selected=null;serial=0;chartReferenceId=null;workspaceName='';notes='';by('engineer-notes').value='';by('clipboard').value='';
  cursor=null;unit='elapsed';by('unit').value=unit;playStart=null;markerEdit=null;hoverPoint=null;
  if(measurement)clearMeasurement();
  hiddenMeasurements.clear();
  by('scope').selectedIndex=0;
  for(const id of ['band','cv-min','cv-max'])by(id).value=by(id).defaultValue;
  for(const id of ['marker-id','marker-note','marker-sample'])by(id).value='';
  for(const id of ['map-fields','print-details','floating-inspector'])by(id).replaceChildren();
  by('marker-error').textContent=by('paste-error').textContent=by('workspace-error').textContent='';
  if(clearPreferences){
    preferences=cleanPreferences(null);applyPreferences();
    try{localStorage.removeItem(PREF_KEY);}catch{}
  }
  else{
    preferences.sections={};
    for(const id of sectionIds)by(id).open=initialOpen(id);
    savePreferences();
  }
  fit();renderPanels();closeWorkspace();
}
by('new-workspace').onclick=()=>{
  requestReplacement('Start a new workspace','This will start an empty workspace.',()=>{
    wipe(false);sessionReady=true;storeSession();status('New workspace.');
  });
};
by('clear-local').onclick=()=>requestReplacement('Clear local browser data','This will clear browser-stored workspace data and this workstation’s preferences.',async()=>{
  if(saveConflict){announceSaveConflict();return;}
  try{
    if(database){
      const cleared=await new Promise((resolve,reject)=>{
        const tx=database.transaction('state','readwrite'),store=tx.objectStore('state');
        const current=store.get('active');
        let match=false;
        current.onsuccess=()=>{
          match=revisionOf(current.result)===sessionRevision;
          if(match)store.delete('active');
        };
        tx.oncomplete=()=>resolve(match);
        tx.onabort=tx.onerror=()=>reject(tx.error);
      });
      if(!cleared){announceSaveConflict();return;}
    }
    wipe(true);
    sessionRevision=null;saveConflict=false;
    lastSessionSave=null;
    by('session-indicator').textContent='';by('session-indicator').hidden=true;by('session-indicator').classList.remove('session-conflict');
    by('session-indicator').removeAttribute('title');
    status('Local workspace and preferences cleared.');}
  catch{status('Browser session storage could not be cleared.',true);}
  finally{sessionReady=true;}
},true);
by('open-export').onclick=()=>{
  const picker=by('export-capture-choice');
  picker.replaceChildren(...captures.map(c=>option(c.id,c.data.name)));
  picker.value=selected?.id??captures[0].id;
  by('export-error').textContent='';
  renderExportPreview();
  by('export-dialog').showModal();
};
function renderExportPreview(){
  const c=captures.find(item=>String(item.id)===by('export-capture-choice').value);
  if(!c)return;
  const excel=exportReadiness(c,true),generic=exportReadiness(c,false);
  by('export-excel').disabled=!!excel;by('export-generic').disabled=!!generic;
  by('export-preview').replaceChildren(...[
    ['PID Capture CSV','Workstation. Keeps original source fields, supported capture settings and every marker.'],
    ['Excel-compatible CSV',excel||'Excel PID Tool and Workstation. Keeps Excel sample fields and supported annotations, pens and axes. Omits Web-only metadata, editing state, stacked lanes, alignment, pen opacity and marker visibility.'],
    ['Generic annotated CSV',generic||'Spreadsheet and Workstation. Keeps table cells and annotations. Omits capture configuration, roles and units stored outside the source headings.'],
  ].flatMap(([heading,text])=>[el('dt',heading),el('dd',text)]));
}
by('export-capture-choice').onchange=()=>{by('export-error').textContent='';renderExportPreview();};
let rawCapture=null;
function rawPage(first){
  const {data}=rawCapture;
  const start=Number.isFinite(first)?clamp(0,Math.trunc(first),data.rows.length-1):0;
  const end=Math.min(start+200,data.rows.length);
  const csv=rows=>rows.map(row=>row.map(cell=>'"'+String(cell??'').replaceAll('"','""')+'"').join(',')).join('\n');
  by('raw-first').value=start+1;
  by('raw-first').max=data.rows.length;
  by('raw-count').textContent='Samples '+(start+1)+' to '+end+' of '+data.rows.length;
  by('raw-data').value=csv([data.header,...(data.typedRows??data.rows).slice(start,end)]);
  by('raw-data').scrollTop=0;
  by('raw-back').disabled=!start;
  by('raw-next').disabled=end===data.rows.length;
}
by('open-raw').onclick=()=>{
  rawCapture=selected;
  by('raw-title').textContent='Raw data · '+selected.data.name;
  rawPage(0);
  by('raw-dialog').showModal();
};
by('raw-first').onchange=()=>rawPage(by('raw-first').valueAsNumber-1);
by('raw-back').onclick=()=>rawPage(by('raw-first').valueAsNumber-201);
by('raw-next').onclick=()=>rawPage(by('raw-first').valueAsNumber+199);
by('raw-dialog').onclose=()=>{rawCapture=null;by('raw-data').value='';};
const editorHeadings=['Timestamp','SP','PV','CV'];
const editorExample=[
  ['2026-01-15 09:00:00.000Z','50','48.2','35'],
  ['2026-01-15 09:00:00.250Z','50','48.8','36'],
  ['2026-01-15 09:00:00.750Z','50','50.1','38']
];
const editorLimit={rows:20000,columns:64,page:25};
let tableDraft=null;
const tableExamples=[
  ['PID CSV','Timestamp,SP,PV,CV\n2026-01-15 09:00:00.000Z,50,48.2,35\n2026-01-15 09:00:00.250Z,50,48.8,36'],
  ['Process TSV','Timestamp\tPressure\tMotor current\n2026-01-15 09:00:00Z\t92.4\t18.3\n2026-01-15 09:00:01Z\t91.8\t18.6'],
  ['Without timestamps','Tank level,Valve position\n71.2,32\n72.1,34'],
];
for(const [dialog,field] of [['paste-dialog','clipboard'],['table-dialog','table-paste']]){
  const details=el('details');details.append(el('summary','CSV and TSV examples'));
  for(const [title,text] of tableExamples){
    const button=el('button','Load '+title,{type:'button'});
    button.onclick=()=>{
      const input=by(field);
      if(input.value.trim()&&input.value!==text&&!confirm('Replace the text currently entered?'))return;
      input.value=text;input.focus();
    };
    details.append(el('h3',title),el('pre',text),button);
  }
  details.append(el('p','CSV uses commas. A spreadsheet copy usually uses tabs. Put column names on the first line. Timestamps are optional. At least one signal column must contain numbers.',{class:'meta'}));
  by(dialog).querySelector('form').append(details);
}
function editorSnapshot(){
  const {columns,rows,page,column}=tableDraft;
  return structuredClone({columns,rows,page,column});
}
function syncEditorHistory(){
  by('table-undo').disabled=!tableDraft.undo.length;
  by('table-redo').disabled=!tableDraft.redo.length;
}
function rememberEditor(){
  const limit=Math.max(1,Math.min(20,Math.floor(500000/(tableDraft.rows.length*tableDraft.columns.length))));
  tableDraft.undo.push(editorSnapshot());tableDraft.undo.splice(0,Math.max(0,tableDraft.undo.length-limit));
  tableDraft.redo.length=0;syncEditorHistory();
}
for(const [action,opposite] of [['undo','redo'],['redo','undo']])by('table-'+action).onclick=()=>{
  const state=tableDraft[action].pop();
  if(!state)return;
  tableDraft[opposite].push(editorSnapshot());Object.assign(tableDraft,state);renderTable();
};
by('table-dialog').addEventListener('keydown',event=>{
  if(event.target.matches('input,textarea')||!(event.ctrlKey||event.metaKey))return;
  const key=event.key.toLowerCase();
  if(key!=='z'&&key!=='y')return;
  event.preventDefault();by(key==='y'||event.shiftKey?'table-redo':'table-undo').click();
});
function editorReorder(handle,target,kind,index){
  handle.draggable=true;
  handle.ondragstart=event=>event.dataTransfer.setData('application/x-pid-table-'+kind,String(index));
  target.ondragover=event=>{if(event.dataTransfer.types.includes('application/x-pid-table-'+kind))event.preventDefault();};
  target.ondrop=event=>{
    const text=event.dataTransfer.getData('application/x-pid-table-'+kind);
    if(text==='')return;
    event.preventDefault();
    const from=Number(text);
    const {rows,columns}=tableDraft;
    if(!Number.isInteger(from)||from<0||from>=(kind==='column'?columns:rows).length||from===index)return;
    const move=list=>list.splice(index,0,list.splice(from,1)[0]);
    rememberEditor();
    if(kind==='column'){move(columns);for(const row of rows)move(row.cells);tableDraft.column=index;}
    else move(rows);
    renderTable();
  };
}
function editorShape(rows,columns){
  if(rows>editorLimit.rows||columns>editorLimit.columns)
    throw Error('The table editor supports up to 20,000 samples and 64 columns.');
}
function setEditorData(headings, rows, retain=false){
  editorShape(rows.length,headings.length);
  Object.assign(tableDraft,{
    columns:headings.map((text,index)=>({text,original:retain?index:-1})),
    rows:rows.map((cells,index)=>({cells:cells.map(value=>String(value??'')),original:retain?index:-1})),
    page:0,column:0
  });
  if(!rows.length)tableDraft.rows.push({cells:headings.map(()=>''),original:-1});
  renderTable();
}
function renderTable(){
  const {columns,rows,page,column}=tableDraft;
  const grid=by('table-grid'), header=el('thead'), labels=el('tr'), body=el('tbody');
  const input=(text,title,change)=>{
    const cell=el('input',undefined,{type:'text','aria-label':title,autocomplete:'off'});
    let remembered=false;
    cell.value=text;cell.oninput=()=>{if(!remembered){remembered=true;rememberEditor();}change(cell.value);};
    cell.onblur=()=>{remembered=false;};
    return cell;
  };
  labels.append(el('th','Sample',{scope:'col'}));
  for(const [index,entry] of columns.entries()){
    const cell=input(entry.text,'Heading '+(index+1),value=>{entry.text=value;});
    cell.onfocus=()=>{tableDraft.column=index;};
    const heading=el('th',undefined,{scope:'col'}),handle=el('span','↔',{title:'Drag column heading to reorder',class:'table-grip'});
    editorReorder(handle,heading,'column',index);
    heading.append(handle,cell);labels.append(heading);
  }
  const start=page*editorLimit.page,end=Math.min(start+editorLimit.page,rows.length);
  for(let index=start;index<end;index++){
    const record=rows[index], row=el('tr');
    const heading=el('th',undefined,{scope:'row'}), remove=el('button','×',{type:'button','aria-label':'Remove sample '+(index+1)});
    remove.disabled=rows.length===1;
    remove.onclick=()=>{
      rememberEditor();rows.splice(index,1);
      tableDraft.page=Math.min(page,Math.ceil(rows.length/editorLimit.page)-1);renderTable();
    };
    const grip=el('span','↕ '+String(index+1),{title:'Drag sample to reorder',class:'table-grip'});
    editorReorder(grip,row,'row',index);
    heading.append(grip,remove);row.append(heading);
    for(const [col,entry] of columns.entries()){
      const cell=input(record.cells[col],(entry.text||'Column '+(col+1))+', sample '+(index+1),value=>{record.cells[col]=value;});
      cell.dataset.row=index;cell.dataset.column=col;
      cell.onfocus=()=>{tableDraft.column=col;};
      const item=el('td');item.append(cell);row.append(item);
    }
    body.append(row);
  }
  header.append(labels);grid.replaceChildren(header,body);
  by('table-page').textContent='Samples '+(start+1)+' to '+end+' of '+rows.length;
  by('table-prev').disabled=!page;
  by('table-next').disabled=end===rows.length;
  by('table-column-remove').disabled=columns.length===1;
  syncEditorHistory();
}
function openTable(source=null){
  try{
    const updating=source?.editable===true;
    tableDraft={source,updating,undo:[],redo:[]};
    setEditorData(source?.data.header??editorHeadings,source?.data.rows??editorExample,!!source);
    by('table-title').textContent=updating?'Edit Table: '+source.data.name:source?'Make Editable Copy: '+source.data.name:'Create Table';
    by('table-name').value=updating?source.data.name:source?source.data.name.slice(0,114)+' copy':'New capture';
    by('table-commit').textContent=updating?'Update Capture':'Create Capture';
    by('table-error').textContent='';
    by('table-paste').value='';
    by('table-paste-headings').checked=true;
    by('table-dialog').showModal();
  }catch(error){tableDraft=null;by('workspace-error').textContent=error.message;}
}
by('create-table').onclick=()=>openTable();
by('edit-table').onclick=()=>openTable(selected);
by('table-dialog').addEventListener('close',()=>{tableDraft=null;by('table-grid').replaceChildren();});
for(const [id,step] of [['table-prev',-1],['table-next',1]])by(id).onclick=()=>{tableDraft.page+=step;renderTable();};
function tableAction(action){
  by('table-error').textContent='';
  try{action();}catch(error){by('table-error').textContent=error.message;}
}
function confirmEditorReplace(){
  return !tableDraft.rows.some(row=>row.cells.some(value=>value.trim()))||
    confirm('Replace the current table? You can undo this action.');
}
by('table-example').onclick=()=>tableAction(()=>{
  if(confirmEditorReplace()){rememberEditor();setEditorData(editorHeadings,editorExample);}
});
by('table-blank').onclick=()=>tableAction(()=>{
  if(confirmEditorReplace()){rememberEditor();setEditorData(editorHeadings,[['','','','']]);}
});
function addEditorColumn(){
  const {columns,rows}=tableDraft;
  let suffix=columns.length+1;
  while(columns.some(column=>column.text==='Signal '+suffix))suffix++;
  columns.push({text:'Signal '+suffix,original:-1});
  for(const row of rows)row.cells.push('');
}
by('table-column-add').onclick=()=>tableAction(()=>{
  editorShape(tableDraft.rows.length,tableDraft.columns.length+1);rememberEditor();addEditorColumn();renderTable();
});
by('table-column-remove').onclick=()=>{
  const {columns,rows,column}=tableDraft;
  rememberEditor();
  columns.splice(column,1);
  for(const row of rows)row.cells.splice(column,1);
  tableDraft.column=Math.min(column,columns.length-1);renderTable();
};
function addEditorRow(){tableDraft.rows.push({cells:tableDraft.columns.map(()=>''),original:-1});}
by('table-row-add').onclick=()=>tableAction(()=>{
  editorShape(tableDraft.rows.length+1,tableDraft.columns.length);rememberEditor();addEditorRow();
  tableDraft.page=Math.floor((tableDraft.rows.length-1)/editorLimit.page);renderTable();
});
by('table-grid').onpaste=event=>{
  const target=event.target,text=event.clipboardData.getData('text/plain');
  if(target.dataset.row===undefined||!/[\t\r\n,]/.test(text))return;
  event.preventDefault();
  tableAction(()=>{
    const pasted=readDelimited(text), row=Number(target.dataset.row), col=Number(target.dataset.column);
    if(!pasted.length)throw Error('The clipboard contains no rows.');
    const width=pasted.reduce((max,values)=>Math.max(max,values.length),0);
    editorShape(row+pasted.length,col+width);
    rememberEditor();
    while(tableDraft.columns.length<col+width)addEditorColumn();
    while(tableDraft.rows.length<row+pasted.length)addEditorRow();
    pasted.forEach((cells,i)=>cells.forEach((value,j)=>{tableDraft.rows[row+i].cells[col+j]=value;}));
    renderTable();
    by('table-grid').querySelector('[data-row="'+row+'"][data-column="'+col+'"]')?.focus();
  });
};
by('table-paste-apply').onclick=()=>tableAction(()=>{
  const rows=readDelimited(by('table-paste').value);
  if(!rows.length||rows.some(row=>row.length!==rows[0].length))throw Error('Paste a rectangular CSV or spreadsheet range.');
  const headings=by('table-paste-headings').checked?rows.shift():
    Array.from({length:rows[0].length},(_,index)=>editorHeadings[index]??'Signal '+(index+1));
  if(confirmEditorReplace()){editorShape(rows.length,headings.length);rememberEditor();setEditorData(headings,rows);}
});
function editedCapture(data,draft,rows){
  const {source,columns}=draft;
  const originals=columns.some(column=>column.original>=0);
  const remap=old=>old<0?-1:columns.findIndex(column=>originals?
    column.original===old:column.text.trim()===source.data.header[old]);
  const rowMap=new Map(rows.filter(row=>row.original>=0).map((row,index)=>[row.original,index]));
  const next=defaultMapping(data);
  const saved={...saveCapture(source),text:data.originalText,name:data.name,editable:true};
  for(const key of ['time','sp','pv','cv','marker','note']){
    const column=remap(source.mapping[key]);
    if(column>=0)next[key]=column;
  }
  if(next.time>=0&&next.time===remap(source.mapping.time))next.mode=source.mapping.mode;
  saved.mapping=next;
  saved.pidConfirmed=source.pidConfirmed&&['sp','pv','cv'].every(key=>next[key]===remap(source.mapping[key]));
  saved.pens=source.pens.map(pen=>{
    const column=remap(pen.column);
    return {...pen,column,visible:column>=0&&pen.visible};
  });
  saved.signalUnits=Object.fromEntries(columns.flatMap((column,index)=>{
    const old=originals?column.original:source.data.header.indexOf(column.text.trim());
    const name=old<0?'':signalUnit(source,old);
    return name?[[index,name]]:[];
  }));
  saved.pid={...source.importedPID,...source.pid};
  saved.markers=source.markers.filter(marker=>rowMap.has(marker.index)&&
    (['Website','Excel'].includes(marker.source)||remap(source.mapping.marker)<0&&remap(source.mapping.note)<0))
    .map(marker=>({...marker,index:rowMap.get(marker.index),source:'Website'}));
  saved.reference=rowMap.get(source.reference)??-1;
  saved.playRange=source.playRange.map(index=>rowMap.get(index)??null);
  const [result]=restoreCaptures({format:'PID-WORKSPACE',version:1,captures:[saved]});
  const retained=result.markers;
  delete result.markers;
  rebuild(result,next);
  const keys=new Set(result.markers.map(marker=>JSON.stringify([marker.index,String(marker.id),String(marker.note)])));
  result.markers.push(...retained.filter(marker=>!keys.has(JSON.stringify([marker.index,String(marker.id),String(marker.note)]))));
  return result;
}
by('table-commit').onclick=()=>tableAction(()=>{
  const draft=tableDraft;
  const name=by('table-name').value.trim();
  if(!name)throw Error('Enter a capture name.');
  if(draft.updating&&captures.some(c=>c!==draft.source&&c.data.name===name))
    throw Error('That capture name is already in use.');
  const rows=draft.rows.filter(row=>row.cells.some(value=>value.trim()));
  const data=tableCSV(draft.columns.map(column=>column.text),rows.map(row=>row.cells));
  data.name=name;
  pausePlayback();
  if(!draft.source){
    selected=add(data);selected.editable=true;
  }else{
    const result=editedCapture(data,draft,rows);
    if(draft.updating){
      const index=captures.indexOf(draft.source);
      if(index<0)throw Error('The original table is no longer in this workspace.');
      captures[index]=result;selected=result;
    }else appendCaptures([result]);
  }
  if(!coordinates(selected,unit).length){unit='sample';by('unit').value=unit;}
  fit();renderPanels();
  by('table-dialog').close();closeWorkspace();
  status(draft.updating?'Capture updated.':'Capture created.');
});
for(const [id,type] of [['export-capture','capture'],['export-excel','excel'],['export-generic','annotations']])by(id).onclick=()=>{
  const c=captures.find(item=>String(item.id)===by('export-capture-choice').value);
  if(!c)return;
  try{
    const text=type==='capture'?writeCaptureCSV(saveCapture(c)):exportAnnotated(c,type==='excel');
    download(text,c.data.name.replace(/[^\p{L}\p{N}._ -]/gu,'_')+'-'+type+'.csv','text/csv');
    by('export-error').textContent='';
  }catch(error){by('export-error').textContent=error.message;}
};
by('engineer-notes').oninput=event=>{notes=event.target.value;scheduleSave();};
function printReport(){
  const report=by('print-details');report.replaceChildren();
  for(const c of activeCaptures()){
    report.append(el('h2',c.data.name));
    const q=c.quality,[blanks,invalid]=valueQuality(c);
    report.append(el('p','Data quality · '+c.index.length+' samples, '+q.missing+' missing timestamps, '+q.invalid+
      ' invalid timestamps, '+q.gaps+' gaps, '+q.duplicates+' duplicates, '+q.reversed+' reversals. '+
      blanks+' blank and '+invalid+' invalid signal values.'+ (q.nominal===null?' Sample interval unknown.':'')));
    const list=el('ul');for(const marker of c.markers)list.append(el('li','Sample '+(marker.index+1)+' · '+marker.id+' · '+marker.note));
    if(c.markers.length)report.append(list);
  }
  if(activeCaptures().length){report.append(el('h2','PID configuration and test information'),configurationTable(activeCaptures()));}
  report.append(el('p','Metric scope · '+by('scope').selectedOptions[0].textContent));
  if(notes)report.append(el('h2','Engineer notes'),el('p',notes));
  const original=preferences.theme,details=by('analysis-panel').querySelector('details'),open=details.open;
  details.open=true;
  const previousCollapsed=by('drop').classList.contains('right-closed');
  by('drop').classList.remove('right-closed');
  document.documentElement.classList.add('print-preview');
  setTheme('light');updateTrend();
  requestAnimationFrame(()=>{
    window.print();
    document.documentElement.classList.remove('print-preview');
    details.open=open;
    by('drop').classList.toggle('right-closed',previousCollapsed);
    setTheme(original);updateTrend();
  });
}
by('print').onclick=printReport;
by('menu-print').onclick=()=>{by('chart-menu').close();printReport();};
window.addEventListener('pagehide',()=>{if(saveTimer)storeSession();});
async function initialize(){
  applyPreferences();
  try{
    database=await storage();
    const saved=await sessionOperation('readonly',store=>store.get('active'));
    sessionRevision=revisionOf(saved);
    if(saved){
      lastSessionSave=Number.isFinite(saved.savedAt)?saved.savedAt:null;
      applyWorkspace(saved);indicateSession('Workspace saved');status('Local workspace restored.');
    }
    else {renderPanels();status('Import data or choose Load Demo Data in Workspace.');}
  }catch(error){if(!captures.length)renderPanels();status('Session restore unavailable: '+error.message,true);}
  sessionReady=true;
}
initialize();
