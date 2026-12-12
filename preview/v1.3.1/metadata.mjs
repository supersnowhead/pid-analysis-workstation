export const infoKeys = ['company','engineer','system','loop','testDate','tune'];
export const fields = [
  ['loop','Loop / PID control','Loop identifier, controller name or tag.'],
  ['tune','Capture Name','Engineering capture name from the file, separate from the workspace display name.'],
  ['kp','Proportional setting','Enter the gain or proportional band as configured.'],
  ['pUnits','P units / convention','For example gain or percent proportional band.'],
  ['ki','Integral setting','Enter the configured integral number without conversion.'],
  ['iUnits','I units / convention','For example seconds per repeat, repeats/min or gain per second.'],
  ['kd','Derivative setting','Enter the configured derivative number without conversion.'],
  ['dUnits','D units / convention','For example seconds, minutes or a derivative gain.'],
  ['equation','Controller equation','For example parallel, ideal or series, as named by the controller.'],
  ['action','Control action','Direct or reverse action as configured by the controller manufacturer.'],
  ['execution','Controller execution rate','How often the controller runs; include Hz or the execution period and units.'],
  ['rate','Nominal recording rate','Configured recorder rate in Hz, independent of execution rate and measured timestamp spacing.'],
  ['system','System / process','Process or equipment identification.'],
  ['testDate','Test date','Date associated with this test.'],
  ['engineer','Engineer','Person identified on the capture.'],
  ['company','Company','Organization identified on the capture.'],
  ['conditions','Process conditions','Operating point, disturbance or other relevant test conditions.'],
  ['engineerNotes','Engineer notes','Comments specific to this capture.']
];

export function importedMetadata(data) {
  // INFO contains six fixed positional fields. Worksheet configuration and
  // historical P/I/D signal samples are not controller settings in this wire format.
  return Object.fromEntries(infoKeys.flatMap((key,index)=>{
    const raw=data.info?.[index];
    if(raw==null||raw==='')return [];
    if(key==='testDate'&&data.epoch&&/^\d+(?:\.\d+)?$/.test(String(raw).trim())){
      const serial=Number(raw);
      const date=new Date((serial-(data.epoch==='1904'?24107:25569))*86400000);
      if(serial>0&&serial<=2958465&&Number.isFinite(+date))return [[key,date.toISOString().slice(0,10)]];
      return [];
    }
    return [[key,String(raw)]];
  }));
}

export function metadataValue(c,key) {
  return c.pid?.[key] ?? c.importedPID?.[key] ?? '';
}

export function signalUnit(c,column) {
  return c.signalUnits?.[column] ?? (c.data.units[column] || c.data.pens.find(p=>p?.column===column&&p.units)?.units || '');
}
