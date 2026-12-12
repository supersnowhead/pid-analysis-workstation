import { number, timestamp } from './csv.mjs';
import {signalUnit} from './metadata.mjs';
import { assignedLane, styles as lineStyles } from './workstation.mjs';

export function lowerBound(values, target) {
  let low = 0, high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle] < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function decimate(xs, ys, start, end, left, span, pixels, draw, times = xs, gap = Infinity, rowIds = null) {
  let bucket = -1, first = -1, low = -1, high = -1, last = -1;
  function flush() {
    if (first < 0) return;
    for (const i of [...new Set([first, low, high, last])].sort((a, b) => a - b)) draw(i);
    first = -1;
  }
  for (let i = start; i < end; i++) {
    if (i > start && (times[i] - times[i - 1] > gap || (rowIds && (rowIds[i] !== rowIds[i-1] + 1 || times[i] <= times[i-1])))) { flush(); draw(-1); }
    if (!Number.isFinite(ys[i])) { flush(); draw(-1); continue; }
    const group = Math.floor((xs[i] - left) / span * pixels);
    if (group !== bucket) { flush(); bucket = group; }
    if (first < 0) first = low = high = i;
    if (ys[i] < ys[low]) low = i;
    if (ys[i] > ys[high]) high = i;
    last = i;
  }
  flush();
}

export const timeline = (capture, unit) => unit === 'sample' || unit === 'estimated' ? capture.quality.rows : capture.quality.recorded;
const noCoordinates=new Float64Array();
export const coordinates = (capture, unit) => unit==='clock'&&!capture.hasClock?noCoordinates:capture.coordinates[unit === 'clock' ? 'elapsed' : unit];
export const offset = (capture, unit) => {
  if (unit === 'clock') return -capture.origin;
  const index = capture.reference;
  if (index < 0) return 0;
  if (unit === 'sample') return index;
  if (unit === 'estimated') return index * capture.interval;
  const time = capture.quality.rows[index]?.time;
  return Number.isFinite(time) ? time - capture.origin : 0;
};
const formatters = new Map();
export const label = (value, digits = 3) => {
  if (!Number.isFinite(value)) return 'Unavailable';
  if (!formatters.has(digits)) formatters.set(digits,new Intl.NumberFormat('en',{maximumFractionDigits:digits}));
  return formatters.get(digits).format(value);
};

export function formatDuration(seconds, tickInterval=1) {
  if (!Number.isFinite(seconds)) return 'Unavailable';
  const digits=tickInterval>=5?0:Number.isInteger(tickInterval)&&tickInterval>=1?0:Math.min(6,Math.max(3,Math.ceil(-Math.log10(tickInterval))+1));
  const resolution=10**digits;
  const rounded=Math.round((Math.abs(seconds)+Number.EPSILON)*resolution);
  const total=Math.floor(rounded/resolution);
  const pair=n=>String(n).padStart(2,'0');
  return (seconds<0&&rounded>0?'−':'')+pair(Math.floor(total/3600))+':'+pair(Math.floor(total/60)%60)+':'+pair(total%60)+
    (digits?'.'+String(rounded%resolution).padStart(digits,'0'):'');
}

export function quickDuration(a,b,kind){
  if(!Number.isFinite(a)||!Number.isFinite(b))return '';
  const span=Math.abs(b-a);
  if(kind==='sample')return label(Math.round(span),0)+(Math.round(span)===1?' sample':' samples');
  const precision=span>0&&span<.01?.00001:.01;
  return formatDuration(span,Number.isInteger(span)?1:precision)+' · '+kind;
}

export function inspectIndex(xs, rows, target, gap, recorded) {
  if (!xs.length || !Number.isFinite(target) || target<xs[0]-1e-7 || target>xs.at(-1)+1e-7)
    return {index:-1, inGap:false};
  const next=lowerBound(xs,target);
  if(next<xs.length&&Math.abs(xs[next]-target)<=1e-7)return {index:next,inGap:false};
  if(next>0&&Math.abs(xs[next-1]-target)<=1e-7)return {index:next-1,inGap:false};
  if(recorded&&next>0&&next<xs.length&&(xs[next]-xs[next-1]>gap||rows[next].row!==rows[next-1].row+1))
    return {index:-1,inGap:true};
  return {index:next===xs.length||(next>0&&target-xs[next-1]<=xs[next]-target)?next-1:next,inGap:false};
}

export function chartRangeValue(value, unit, clockBase=0) {
  if (unit!=='clock') {
    const duration=unit==='sample'?null:/^(-)?(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(value.trim());
    if(duration)return (duration[1]?-1:1)*(Number(duration[2])*3600+Number(duration[3])*60+Number(duration[4]));
    const n=number(value);
    return n===null||unit==='sample'&&!Number.isInteger(n)?null:n-(unit==='sample'?1:0);
  }
  const text=value.trim();
  const date=/^(\d{4}-\d\d-\d\d)[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/i.exec(text);
  if (!date) return null;
  const midnight=new Date(date[1]+'T00:00:00Z');
  if (!Number.isFinite(+midnight)||midnight.toISOString().slice(0,10)!==date[1]) return null;
  const seconds=timestamp(text);
  return seconds===null?null:seconds-clockBase;
}

function values(capture, column, unit) {
  const key = column + ':' + (unit === 'sample' || unit === 'estimated' ? 'rows' : 'recorded');
  if (!capture.cache.has(key)) {
    capture.cache.set(key, Float64Array.from(timeline(capture,unit), ({row}) => number(capture.data.rows[row][column]) ?? NaN));
  }
  return capture.cache.get(key);
}

const limits = (min,max) => {
  if (!Number.isFinite(min)) return [0,1];
  const pad = (max-min)*.08 || Math.max(1,Math.abs(min)*.08);
  return [min-pad,max+pad];
};
const plotEnabled = (c,unit) => c.visible && (unit !== 'estimated' || c.interval > 0) && coordinates(c,unit).length;

export function drawTrend(canvas, captures, active, viewport, unit, cursor, mode = 'overlay', options={}) {
  const {width, height} = canvas.getBoundingClientRect();
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const pixels = [Math.round(width*ratio),Math.round(height*ratio)];
  if (canvas.width !== pixels[0] || canvas.height !== pixels[1]) [canvas.width,canvas.height]=pixels;
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  const css=getComputedStyle(canvas);
  const color=key=>css.getPropertyValue('--'+key).trim();
  ctx.fillStyle=color('chart');ctx.fillRect(0,0,width,height);
  const left=65,right=mode==='stack'?24:65,pw=Math.max(1,width-left-right);
  const [start,end]=viewport, span=Math.max(end-start,1e-9);
  const x=value=>left+(value-start)/span*pw;
  const areas=captures.filter(c=>plotEnabled(c,unit)).map(c=>{
    const xs=coordinates(c,unit),shift=offset(c,unit);
    return {c,xs,shift,first:Math.max(0,lowerBound(xs,start+shift)-1),last:Math.min(xs.length,lowerBound(xs,end+shift)+1)};
  });
  const traces=[];
  for (const area of areas) for (const pen of area.c.pens) {
    if (!pen.visible || pen.column<0) continue;
    const group=mode==='stack'?assignedLane(area.c,pen,active):pen.axis;
    if (group<0) continue;
    const ys=values(area.c,pen.column,unit);
    let min=Infinity,max=-Infinity;
    for (let i=area.first;i<area.last;i++) if (Number.isFinite(ys[i])) {
      min=Math.min(min,ys[i]);max=Math.max(max,ys[i]);
    }
    traces.push({...area,pen,group,ys,min,max});
  }
  const groups=mode==='stack'?[...new Set(traces.map(t=>t.group))].sort((a,b)=>a-b):[0,1];
  const laneCount=Math.max(1,groups.length);
  const bottom=Math.max(54,height-(unit==='clock'&&active?.hasClock?59:46)), top=mode==='stack'?13:28, ph=bottom-top;
  const scale = new Map();
  for (const g of groups) {
    const subset=traces.filter(t=>t.group===g);
    const shared=mode==='stack'?active?.lanes[g]:null;
    const auto=subset.filter(t=>mode==='stack'||!t.c.axes[g].manual);
    const autoRange=limits(Math.min(...auto.map(t=>t.min)),Math.max(...auto.map(t=>t.max)));
    const display = mode==='stack'?shared:(active?.axes[g]);
    const range=display?.manual?[display.min,display.max]:autoRange;
    scale.set(g,range);
    for (const trace of subset) {
      const axis=mode==='stack'?shared:trace.c.axes[g];
      trace.range=axis?.manual?[axis.min,axis.max]:autoRange;
    }
  }
  ctx.font='11px Consolas, monospace';
  const gridLine=(x1,y1,x2,y2,stroke=color('grid'))=>{
    ctx.strokeStyle=stroke;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
  };
  const tick=(value,x,y,align='left',ink=color('muted'))=>{
    ctx.fillStyle=ink;ctx.textAlign=align;ctx.fillText(value,x,y);
  };
  const grid=options.grid??{},majorH=grid.majorH??{show:true,count:0},majorV=grid.majorV??{show:true,count:0};
  const minorH=grid.minorH??{show:false,count:0},minorV=grid.minorV??{show:false,count:0};
  const axisUnits=g=>{
    const units=new Set(traces.filter(t=>t.group===g).map(t=>signalUnit(t.c,t.pen.column)));
    return units.size>1?'Mixed units':[...units][0]??'';
  };
  const bands=new Map();
  if(mode==='stack'){
    for(const [i,g] of groups.entries()) {
      const y=top+i*ph/laneCount,h=ph/laneCount;
      bands.set(g,[y+15,Math.max(12,h-18)]);
      if(i>0)gridLine(left,y,left+pw,y);
      const t=traces.find(t=>t.group===g&&t.c===active)??traces.find(t=>t.group===g);
      const units=axisUnits(g);
      tick('Lane '+(g+1)+' · '+t.pen.name+(units?' ['+units+']':''),left+5,y+12,'left',t.pen.color);
    }
  } else {
    bands.set(0,[top,ph]);bands.set(1,[top,ph]);
    const axisColor=i=>active?.axes[i]?.color??color('muted');
    tick(axisUnits(0),left,14,'left',axisColor(0));
    tick(axisUnits(1),left+pw,14,'right',axisColor(1));
  }
  for(const g of groups){
    const [y,h]=bands.get(g),[min,max]=scale.get(g),count=Math.min(majorH.count||(mode==='stack'?2:5),Math.max(1,Math.floor(h/19)));
    const far=mode!=='stack'&&g===1;
    const subdivisions=(minorH.count||2)+1;
    if(!far&&minorH.show)for(let i=1;i<count*subdivisions;i++)if(i%subdivisions!==0)
      gridLine(left,y+h*i/(count*subdivisions),left+pw,y+h*i/(count*subdivisions),color('minor-grid'));
    const ink=mode==='stack'?color('muted'):active?.axes[g]?.color??color('muted');
    for(let i=0;i<=count;i++){
      const mark=y+h*i/count;
      if(!far&&majorH.show)gridLine(left,mark,left+pw,mark);
      tick(label(max-(max-min)*i/count,2),far?left+pw+7:left-7,mark+4,far?'left':'right',ink);
    }
  }
  const ticks=Math.max(2,Math.min(majorV.count||8,Math.floor(pw/(unit==='clock'?118:88))));
  const step=Math.max(1,Math.ceil(span/ticks));
  const labels=unit==='sample'?Array.from({length:ticks+1},(_,i)=>Math.ceil(start/step)*step+i*step).filter(t=>t>=0&&t<=end):
    Array.from({length:ticks+1},(_,i)=>start+span*i/ticks);
  const verticalParts=(minorV.count||2)+1;
  if(minorV.show)for(let i=1;i<labels.length;i++)for(let j=1;j<verticalParts;j++){
    const px=x(labels[i-1]+(labels[i]-labels[i-1])*j/verticalParts);
    gridLine(px,top,px,bottom,color('minor-grid'));
  }
  for(const t of labels){
    if(majorV.show)gridLine(x(t),top,x(t),bottom);
    const stamp=unit==='clock'?new Date(t*1000):null;
    const interval=span/ticks;
    if(stamp&&Number.isFinite(+stamp)){
      const iso=stamp.toISOString();
      tick(iso.slice(0,10),x(t),bottom+14,'center');
      tick(iso.slice(11,interval<1?23:19).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1'),x(t),bottom+28,'center');
    }else tick(unit==='sample'?label(t+1,0):formatDuration(t,interval),x(t),bottom+20,'center');
  }
  const xlabel={sample:'Sample Number',elapsed:'Recorded Elapsed Time (hh:mm:ss)',estimated:'Estimated Elapsed Time (hh:mm:ss)',
    clock:active?.hasClock?'Recorded Date & Time':'Recorded Elapsed Time (hh:mm:ss)'}[unit];
  tick(xlabel,left+pw/2,bottom+(unit==='clock'&&active?.hasClock?48:38),'center',color('text'));
  const highlight=options.highlight?.filter(Number.isFinite)??[];
  if(highlight.length){
    ctx.save();ctx.beginPath();ctx.rect(left,top,pw,ph);ctx.clip();
    const positions=highlight.map(x);ctx.fillStyle=color('diagnostic');ctx.globalAlpha=.22;
    ctx.fillRect(Math.min(...positions)-4,top,Math.max(...positions)-Math.min(...positions)+8,ph);ctx.restore();
  }
  for (const trace of traces) {
    const {c,pen,ys,xs,group,shift,first,last,range:[min,max]}=trace;
    const [y,h]=bands.get(group);
    ctx.save();ctx.beginPath();ctx.rect(left,y,pw,h);ctx.clip();
    ctx.strokeStyle=ctx.fillStyle=pen.color;ctx.lineWidth=pen.width;
    ctx.globalAlpha=Number.isFinite(pen.opacity)?Math.max(0,Math.min(100,pen.opacity))/100:1;
    ctx.setLineDash(lineStyles[pen.style]??[]);
    const rgb=/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(pen.color)?.slice(1).map(value=>parseInt(value,16));
    const outline=canvas.ownerDocument.documentElement.dataset.theme==='light'&&rgb&&
      .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]>205;
    let count=0, firstX=0, firstY=0;
    const finish=()=>{
      if(count===1){
        if(outline){ctx.fillStyle='#536472';ctx.fillRect(firstX-2,firstY-2,4,4);ctx.fillStyle=pen.color;}
        ctx.fillRect(firstX-1,firstY-1,2,2);
      }
      count=0;
    };
    ctx.beginPath();
    const recorded=unit==='elapsed'||unit==='clock';
    decimate(xs,ys,first,last,start+shift,span,pw,i=>{
      if(i<0){finish();return;}
      const vx=x(xs[i]-shift),vy=y+h*(max-ys[i])/(max-min);
      if(count)ctx.lineTo(vx,vy);
      else {ctx.moveTo(vx,vy);firstX=vx;firstY=vy;}
      count++;
    },xs,recorded?c.gap:Infinity,recorded?c.recordedRows:null);
    finish();
    if(outline){ctx.strokeStyle='#536472';ctx.lineWidth=pen.width+1.5;ctx.stroke();ctx.strokeStyle=pen.color;ctx.lineWidth=pen.width;}
    ctx.stroke();ctx.restore();
  }
  ctx.save();ctx.beginPath();ctx.rect(left,top,pw,ph);ctx.clip();
  for(const {c,shift} of areas) for(const marker of c.markers){
    if(marker.hidden)continue;
    const t=unit==='sample'?marker.index:unit==='estimated'?marker.index*c.interval:c.quality.rows[marker.index]?.time-c.origin;
    if(!Number.isFinite(t)||t-shift<start||t-shift>end)continue;
    const gx=x(t-shift);
    ctx.setLineDash([3,5]);gridLine(gx,top+13,gx,bottom,c.color);
    ctx.setLineDash([]);tick(String(marker.id),gx,top+11,'center',c.color);
  }
  for(const [i,boundary] of (options.range??[]).entries()){
    if(!Number.isFinite(boundary)||boundary<start||boundary>end)continue;
    const px=x(boundary);
    ctx.setLineDash([7,4]);gridLine(px,top,px,bottom,color('accent'));ctx.setLineDash([]);
    tick(i?'End':'Start',px+(i?-5:5),top+12,i?'right':'left',color('accent'));
  }
  for(const [i,position] of (options.measurement??[]).entries()){
    if(!Number.isFinite(position)||position<start||position>end)continue;
    const px=x(position), ink=color(i?'measuring-b':'measuring-a');
    ctx.setLineDash(i?[6,3]:[]);
    gridLine(px,top,px,bottom,ink);
    ctx.setLineDash([]);
    tick(i?'B':'A',px+(i?5:-5),top+12,i?'left':'right',ink);
  }
  function durationBadge(points,text,y,ink){
    if(!text||!points||points.length!==2||!points.every(Number.isFinite))return;
    const [a,b]=[...points].sort((p,q)=>p-q);
    if(b<start||a>end)return;
    ctx.setLineDash([]);
    const width=ctx.measureText(text).width+12;
    const mid=Math.min(left+pw-width/2,Math.max(left+width/2,(x(Math.max(a,start))+x(Math.min(b,end)))/2));
    ctx.fillStyle=color('chart');ctx.fillRect(mid-width/2,y-11,width,15);
    tick(text,mid,y,'center',ink);
  }
  durationBadge(options.measurement,options.measurementDuration,top+28,color('text'));
  durationBadge(options.range,options.playbackDuration,top+(options.measurementDuration?45:28),color('accent'));
  if(cursor!==null&&cursor>=start&&cursor<=end){
    ctx.setLineDash([4,3]);gridLine(x(cursor),top,x(cursor),bottom,color('text'));ctx.setLineDash([]);
  }
  ctx.restore();
  return {left,width:pw,scale,traces};
}
