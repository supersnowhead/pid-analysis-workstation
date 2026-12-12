const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
export const number = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return +value;
  const text = typeof value === 'string' ? value.trim() : '';
  return decimal.test(text) && Number.isFinite(+text) ? +text : null;
};

export function readCSV(input, delimiter = ',') {
  const text = input.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], value = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') value += char;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (char === delimiter || char === '\n' || char === '\r') {
      row.push(value);
      value = '';
      closed = false;
      if (char !== delimiter) {
        if (row.length > 1 || row.some(field => field !== '')) rows.push(row);
        row = [];
        if (char === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (closed) throw Error('Unexpected text after a quoted CSV field.');
    else if (char === '"') {
      if (value) throw Error('Unexpected quote in a CSV field.');
      quoted = true;
    } else value += char;
  }
  if (quoted) throw Error('Unclosed quoted CSV field.');
  if (value || row.length || closed) rows.push([...row, value]);
  return rows;
}

export function decode(token) {
  if (token === '') return null;
  if (token.startsWith('T:')) return token.slice(2);
  if (/^B:[01]$/.test(token)) return token === 'B:1';
  if (/^E:\d+$/.test(token)) return null;
  if (/^N:[0-9a-f]{16}$/i.test(token)) {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setBigUint64(0, BigInt('0x' + token.slice(2)));
    const value = bits.getFloat64(0);
    if (Number.isFinite(value)) return value;
  } else if (number(token) !== null) return number(token);
  throw Error('Invalid typed Excel CSV value: ' + token.slice(0, 40));
}

const tags = { HEAD: 17, TAG: 17, UNIT: 17, INFO: 7, AXIS: 8, ROW: 17 };
export function readDelimited(text) {
  const firstLine=text.trimStart().split(/\r?\n/,1)[0];
  const separators=firstLine.replace(/"(?:[^"]|"")*"/g,'');
  return readCSV(text,separators.split('\t').length>separators.split(',').length?'\t':',');
}
export function readCaptureCSV(text) {
  if (!/^\uFEFF?PIDCAPTURE,/.test(text)) return null;
  const rows = readCSV(text);
  if (rows.length !== 3 || rows[0].join(',') !== 'PIDCAPTURE,1' ||
      rows[1][0] !== 'SOURCE' || rows[1].length !== 2 ||
      rows[2][0] !== 'SETTINGS' || rows[2].length !== 2)
    throw Error('Invalid or unsupported PID Capture CSV.');
  let saved;
  try { saved = JSON.parse(rows[2][1]); } catch { throw Error('Invalid PID Capture settings.'); }
  if (!saved || typeof saved.name !== 'string') throw Error('Invalid PID Capture settings.');
  return {...saved, text: rows[1][1]};
}

export function writeCaptureCSV(saved) {
  const {text, ...settings} = saved;
  const quote = value => '"' + value.replaceAll('"', '""') + '"';
  return 'PIDCAPTURE,1\r\nSOURCE,' + quote(text) + '\r\nSETTINGS,' + quote(JSON.stringify(settings)) + '\r\n';
}

export function importCSV(text, name = 'Untitled capture') {
  const rows = readDelimited(text);
  if (!rows.length) throw Error('The file contains no samples.');
  if (rows[0][0] !== 'PIDV11DATA') {
    const width = rows[0].length;
    const numeric = row => row.some(value => number(value) !== null) && row.every(value => value === '' || number(value) !== null);
    const headerless = numeric(rows[0]) ||
      (rows.length > 1 && timestamp(rows[0][0]) !== null && rows[0].slice(1).some(value => number(value) !== null));
    const header = headerless ? Array.from({length: width}, (_, i) => 'Column ' + (i + 1))
      : rows.shift().map((value, i) => value.trim() || 'Column ' + (i + 1));
    if (!rows.length) throw Error('The file contains a header but no samples.');
    for (const [index, row] of rows.entries()) if (row.length !== width)
      throw Error('Column count differs at record ' + (index + (headerless ? 1 : 2)) + '.');
    if (!rows.some(row => row.some(value => number(value) !== null)))
      throw Error('The file contains no numeric signal values.');
    return { name, header, rows, headerless, originalText: text, epoch: null, pens: [], units: [], axes: [] };
  }
  const [, version, epoch, ...padding] = rows.shift();
  if (!['1', '2'].includes(version) || !['1900', '1904'].includes(epoch) || padding.some(Boolean))
    throw Error('Unsupported PIDV11DATA version or date system.');
  const data = { name, rows: [], originalText: text, epoch, pens: [], units: [], axes: [], records: rows, typedRows: [], warnings: [] };
  const seen = new Set();
  for (const [index, row] of rows.entries()) {
    const tag = row[0];
    const width = tag === 'PEN' ? (version === '1' && row.length === 12 ? 12 : 13) : tags[tag];
    if (!width || row.length < width || row.slice(width).some(Boolean))
      throw Error('Invalid ' + tag + ' record at record ' + (index + 2) + '.');
    const fields = row.slice(1, width);
    if (tag === 'ROW') {
      if (!data.header) throw Error('Excel CSV HEAD must precede samples.');
      const sample = fields.map((token, i) => i === 12 && token && !/^(?:T:|B:[01]$|N:[0-9a-f]{16}$|E:\d+$)/i.test(token)
        ? token : decode(token));
      data.typedRows.push(fields);
      if (typeof sample[0] !== 'number' || sample[0] <= 0) throw Error('Invalid Excel timestamp at record ' + (index + 2) + '.');
      data.rows.push(sample);
    } else if (tag === 'PEN') {
      const [slot, label, title, r, g, b, visible, stroke, dash, source, axis, units] = fields;
      const rgb = [r, g, b].map(number);
      const lineWidth = decode(stroke);
      if (!/^[1-5]$/.test(slot) || seen.has('PEN' + slot) || rgb.some(v => !Number.isInteger(v) || v < 0 || v > 255) ||
          !['Y','N'].includes(visible) || !['1','2'].includes(axis) || !/^(?:[B-KOP])?$/.test(source) ||
          typeof lineWidth !== 'number' || lineWidth <= 0 || lineWidth > 20)
        throw Error('Invalid Excel pen configuration.');
      seen.add('PEN' + slot);
      data.pens[+slot - 1] = { column: source ? source.charCodeAt(0) - 65 : -1, name: decode(title) || decode(label),
        color: '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join(''), visible: visible === 'Y', width: lineWidth, axis: +axis - 1, units: units == null ? '' : units.replace(/^T:/, ''), style: /^(Solid|Dash|Dot|DashDot)$/i.test(dash) ? dash.toLowerCase() : 'inherit' };
    } else if (tag === 'AXIS') {
      const [slot, manual, low, high, ...rgbFields] = fields;
      if (!['1','2'].includes(slot) || !['Y','N'].includes(manual) || seen.has('AXIS' + slot))
        throw Error('Invalid Excel axis configuration.');
      let min, max;
      try { min = decode(low); max = decode(high); } catch { /* fall back on this axis only */ }
      const rgb = rgbFields.map(number);
      const color = rgb.length===3 && rgb.every(v=>Number.isInteger(v)&&v>=0&&v<=255) ? '#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('') : null;
      const validRange = typeof min === 'number' && typeof max === 'number' && min < max;
      if (manual === 'Y' && !validRange) data.warnings.push('Invalid imported axis ' + slot + ' uses Auto.');
      seen.add('AXIS' + slot);
      data.axes[+slot - 1] = { manual: manual === 'Y' && validRange, min: validRange ? min : 0, max: validRange ? max : 100, color };
    } else {
      if (seen.has(tag)) throw Error('Duplicate Excel ' + tag + ' record.');
      seen.add(tag);
      const metadataText = token => token.startsWith('T:') ? token.slice(2) : token;
      if (tag === 'HEAD') data.header = fields.map(metadataText);
      else if (tag === 'UNIT') data.units = fields.map(metadataText);
      else if (tag === 'INFO') data.info = fields.map(decode);
    }
  }
  if (!data.header || !data.rows.length) throw Error('Excel CSV has no samples.');
  return data;
}

export function timestamp(value, mode = 'auto') {
  if (value == null || value === '') return null;
  const n = number(value);
  if (mode === '1900' || mode === '1904') return n === null ? null : (n - (mode === '1904' ? 24107 : 25569)) * 86400;
  if (mode === 'seconds' || mode === 'milliseconds') return n === null ? null : n / (mode === 'milliseconds' ? 1000 : 1);
  if (n !== null) return Math.abs(n) >= 1e11 ? n / 1000 : n;
  let text = String(value).trim();
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/.exec(text);
  if (us && /\s[AP]M$/i.test(text)) text += ' UTC';
  if (us && !/ UTC$/.test(text)) {
    const [, month, day, year, time] = us;
    text = `${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}${time.trim() ? 'T' + time.trim() : ''}`;
  }
  if (/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?$/.test(text))
    text = text.replace(' ', 'T') + (text.length > 10 ? 'Z' : '');
  if (!/^\d{4}-\d\d-\d\d|^\d{1,2}\/\d{1,2}\/\d{4}/.test(text)) return null;
  const fraction = /(:\d{2})\.(\d+)(?=Z$|[+-]\d\d:?\d\d$|$)/i.exec(text);
  const ms = Date.parse(fraction ? text.slice(0,fraction.index)+fraction[1]+text.slice(fraction.index+fraction[0].length) : text);
  return Number.isFinite(ms) ? ms / 1000 + (fraction ? Number('0.'+fraction[2]) : 0) : null;
}

export function tableCSV(headings, rows) {
  const names=headings.map(value=>value.trim());
  if(names.length<1||names.some(name=>!name)||new Set(names.map(name=>name.toLowerCase())).size!==names.length)
    throw Error('Give each column a unique, nonempty heading.');
  if(!rows.length||rows.some(row=>row.length!==names.length))
    throw Error('Enter at least one sample with the same number of cells as the headings.');
  const encode=row=>row.map(value=>'"'+String(value??'').replaceAll('"','""')+'"').join(',');
  const text=[encode(names),...rows.map(encode)].join('\r\n')+'\r\n';
  if(!rows.some(row=>row.some(value=>number(value)!==null)))
    throw Error('No numeric signal values were found. Enter numbers in at least one signal column to create a chart. Text columns can remain.');
  const data=importCSV(text);
  const mapping=defaultMapping(data);
  if(data.epoch||data.headerless||data.header.length!==names.length)
    throw Error('Use descriptive column headings.');
  if(!data.rows.some(row=>row.some((value,column)=>column!==mapping.time&&number(value)!==null)))
    throw Error('Enter a numeric value in at least one signal column.');
  const invalid=mapping.time<0?-1:data.rows.findIndex(row=>row[mapping.time].trim()&&timestamp(row[mapping.time])===null);
  if(invalid>=0)throw Error('Correct the invalid timestamp in sample '+(invalid+1)+' or rename the time column to treat it as an ordinary signal.');
  return data;
}

export function defaultMapping(dataset) {
  const find = pattern => dataset.header.findIndex(value => pattern.test(String(value ?? '').trim()));
  if (dataset.epoch) return { time: 0, sp: 1, pv: 2, cv: 3, marker: 11, note: 12, mode: dataset.epoch };
  return { time: find(/^(time(stamp)?|date.?time|elapsed(?:[ _]s)?)$/i),
    sp: find(/^(sp|set.?point)$/i), pv: find(/^(pv|process value|process variable)$/i),
    cv: find(/^(cv|op|output|controller output)$/i), marker: dataset.header.indexOf('Annotation ID') >= 0 ? dataset.header.indexOf('Annotation ID') : find(/^(marker(?: id)?|event)$/i),
    note: dataset.header.indexOf('Annotation note') >= 0 ? dataset.header.indexOf('Annotation note') : find(/^(notes?|marker (?:note|description)|description)$/i), mode: 'auto' };
}

export function indexCapture(dataset, mapping) {
  if (mapping.time < 0) return dataset.rows.map((_, row) => ({ row, time: row }));
  const valid = [];
  dataset.rows.forEach((record, row) => {
    const time = timestamp(record[mapping.time], mapping.mode);
    if (time !== null) valid.push({ row, time });
  });
  valid.sort((a, b) => a.time - b.time || a.row - b.row);
  return valid;
}
