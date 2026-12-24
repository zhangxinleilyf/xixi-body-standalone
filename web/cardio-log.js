import definitions from '../data/cardio-metrics.json';

export function cardioSegments(ex) {
  const segments=(ex.sets || []).map(set => {
    const metrics={...(set.cardio_metrics || {})};
    if(metrics.incline_percent==null && set.incline_percent!=null)metrics.incline_percent=set.incline_percent;
    if(metrics.speed_kmh==null && set.speed_kmh!=null)metrics.speed_kmh=set.speed_kmh;
    if(metrics.rpe==null && set.rpe!=null)metrics.rpe=set.rpe;
    const values=Object.entries(definitions.fields).filter(([key])=>Number.isFinite(metrics[key]))
      .map(([key,[label,unit]])=>({key,label,value:metrics[key],unit}));
    if(metrics.effort_level==='moderate'||metrics.effort_level==='vigorous')values.push({
      key:'effort_level',label:'运动强度',value:metrics.effort_level==='vigorous'?'高强度':'中等强度',unit:''});
    return {set,values,minutes:Number.isFinite(set.duration_minutes)&&set.duration_minutes>0?set.duration_minutes:null};
  });
  const known=segments.filter(s=>s.minutes!=null);
  return {segments,minutes:known.length?known.reduce((sum,s)=>sum+s.minutes,0):null,
    incomplete:known.length<segments.length};
}
