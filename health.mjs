import {groups,operation,sampleTypes,project,addSample} from './metrics.mjs'

// Never retry against all-sources.
export const family = 'users/me/dataSourceFamilies/google-wearables'
const base = 'https://health.googleapis.com/v4/users/me/dataTypes/'
const prefix = 'https://www.googleapis.com/auth/googlehealth.'
export const measurementScope = prefix+'health_metrics_and_measurements.readonly'
export const rhythmScope = prefix+'irn.readonly'
export const allScopes = [prefix+'activity_and_fitness.readonly',prefix+'sleep.readonly',measurementScope,rhythmScope]
export class BridgeError extends Error {}
const valid = ok => { if (!ok) throw new BridgeError('Unexpected Google Health response. Nothing shared.') }
const iso = date => date.toISOString().slice(0, 10)
const shift = (date, days) => iso(new Date(Date.parse(date) + days * 86400000))
function midnight(date) {
  const [year, month, day] = date.split('-').map(Number)
  return {date:{year,month,day},time:{hours:0,minutes:0,seconds:0,nanos:0}}
}

export function plan(args = {}, now = new Date(), group, timeZone) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(k => !['days','metric','includeToday','endDate','timeZone'].includes(k) &&
        !(group==='sleep' && k==='detail') && !(group==='recovery' && k==='includeSampleTimes')))
    throw new BridgeError('Invalid arguments.')
  if (group!==undefined && (typeof group!=='string' || (!Object.hasOwn(groups,group) && group!=='data_quality') || Object.hasOwn(args,'metric')))
    throw new BridgeError('Invalid report arguments.')
  const {detail='summary',includeSampleTimes=false}=args
  const heart=detail==='timelineAndHeartRate'
  const {days = 7, metric = 'both', endDate} = args
  let {includeToday = true} = args
  if (!['summary','timeline','timelineAndHeartRate'].includes(detail) ||
      (heart && days!==1) || (detail==='timeline' && days>7) || typeof includeSampleTimes!=='boolean')
    throw new BridgeError('Use up to seven dates for timelines or one date for overnight heart rate.')
  if (!Number.isInteger(days) || days < 1 || days > 14 ||
      !['steps','sleep','both'].includes(metric) || typeof includeToday !== 'boolean')
    throw new BridgeError('Choose steps, sleep or both, and 1 to 14 days.')
  // Anchor today to the local calendar. Date-only arithmetic must survive DST.
  // Workers run on UTC even when the owner lives in a different time zone.
  // A caller in another zone (owner travelling) may override the configured
  // calendar. It only shifts which local dates are queried, never the source.
  if (args.timeZone!==undefined) {
    if (typeof args.timeZone!=='string' || !args.timeZone) throw new BridgeError('Choose a valid IANA timeZone.')
    try { new Intl.DateTimeFormat('en',{timeZone:args.timeZone}) }
    catch { throw new BridgeError('Choose a valid IANA timeZone.') }
    timeZone=args.timeZone
  }
  const today = timeZone ? new Intl.DateTimeFormat('sv-SE',{timeZone}).format(now)
    : iso(new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())))
  if (endDate!==undefined) {
    if (typeof endDate!=='string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(endDate) ||
        !Number.isFinite(Date.parse(endDate)) || shift(endDate,0)!==endDate ||
        endDate>today || (endDate===today && !includeToday))
      throw new BridgeError('Choose a valid inclusive endDate (YYYY-MM-DD) no later than the allowed last day.')
    includeToday=endDate===today
  }
  const end = endDate ? shift(endDate,1) : shift(today, includeToday ? 1 : 0)
  const dates = Array.from({length:days}, (_,i) => shift(end, i-days))
  if (group) {
    const scopes=[]
    if (group==='data_quality') scopes.push(...allScopes)
    if (['activity','workouts','fitness','heart'].includes(group)) scopes.push(allScopes[0])
    if (group==='sleep') scopes.push(allScopes[1])
    if (heart || ['heart','recovery','workouts'].includes(group)) scopes.push(measurementScope)
    if (group==='rhythm') scopes.push(rhythmScope)
    return {dates,start:dates[0],end,group,scopes,includeToday,
      ...(group==='sleep' && {detail}),...(includeSampleTimes && {includeSampleTimes})}
  }
  const steps = metric !== 'sleep', sleep = metric !== 'steps'
  const scopes = []
  if (steps) scopes.push(prefix+'activity_and_fitness.readonly')
  if (sleep) scopes.push(prefix+'sleep.readonly')
  return {dates,start:dates[0],end,steps,sleep,scopes,includeToday}
}

function integer(value) {
  valid((typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
        Number.isSafeInteger(Number(value)) && Number(value) >= 0)
  return Number(value)
}

function civilDate({year,month,day} = {}) {
  valid([year,month,day].every(Number.isInteger))
  const date = new Date(Date.UTC(year,month-1,day))
  valid(date.getUTCFullYear() === year && date.getUTCMonth()+1 === month && date.getUTCDate() === day)
  return iso(date)
}

function localTime(time,offset,withOffset=false) {
  valid(typeof time==='string')
  const stamp = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d+))?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(time)
  valid(stamp)
  civilDate({year:+stamp[1],month:+stamp[2],day:+stamp[3]})
  const end = Date.parse(time)
  // Google protobuf Duration. Never guess a local day using the computer's timezone.
  valid(Number.isFinite(end) && typeof offset === 'string' && /^-?\d+(\.0+)?s$/.test(offset))
  const seconds = Number(offset.slice(0,-1))
  valid(Math.abs(seconds) <= 18*3600)
  const local=new Date(end + seconds*1000).toISOString()
  if (!withOffset) return local.slice(0,19)
  valid(seconds%60===0)
  const zone=new Date(Math.abs(seconds)*1000).toISOString().slice(11,16)
  const fraction=stamp[4]?.replace(/0+$/,'')
  return local.slice(0,19)+(fraction?'.'+fraction:'')+(seconds<0?'-':'+')+zone
}

// A Google Timestamp can contain nanoseconds. Date.parse alone truncates them.
function nanos(stamp) {
  const fraction=stamp.match(/\.(\d+)/)?.[1]??''
  valid(fraction.length<=9)
  return BigInt(Date.parse(stamp.replace(/\.\d+/,'')))*1000000n+BigInt(fraction.padEnd(9,'0'))
}

function sleepTimeline(v) {
  const from=nanos(v.interval.startTime), to=nanos(v.interval.endTime)
  valid(from<to && to-from<=86400000000000n)
  function segments(list,stage=false) {
    if (list==null) return []
    valid(Array.isArray(list))
    const rows=list.map(x=>{
      const start=localTime(x.startTime,x.startUtcOffset,true)
      const end=localTime(x.endTime,x.endUtcOffset,true)
      valid(from<=nanos(start) && nanos(start)<nanos(end) && nanos(end)<=to)
      if (!stage) return {start,end}
      valid(['ASLEEP','AWAKE','RESTLESS','DEEP','LIGHT','REM','SLEEP_STAGE_TYPE_UNSPECIFIED'].includes(x.type))
      return {start,end,type:x.type}
    }).sort((a,b)=>Number(nanos(a.start)-nanos(b.start)))
    if (stage) valid(rows.every((x,i)=>!i || nanos(rows[i-1].end)<=nanos(x.start)))
    return rows
  }
  return {stages:segments(v.stages,true),shortAwakenings:segments(v.shortAwakenings),
    outOfBed:segments(v.outOfBedSegments)}
}

// Also used by the iOS transport via Apple's JavaScriptCore.
function pageSpec(p,kind,pageToken) {
  const method=operation(kind)
  const rollup=method==='dailyRollUp'
  const suffix=method==='list'?'':':'+method
  const url=base+kind+'/dataPoints'+suffix
  const fields = {dataSourceFamily:family,...(pageToken ? {pageToken} : {})}
  if (rollup) {
    return {url,rollup,body:{...fields, range:{start:midnight(p.start),end:midnight(p.end)},windowSizeDays:1}}
  } else {
    const filterKey=kind.startsWith('daily-')?'date':sampleTypes.has(kind)?'sample_time.civil_time':
      kind==='sleep'?'interval.civil_end_time':'interval.civil_start_time'
    const field=kind.replaceAll('-','_')+'.'+filterKey
    // Google's default swim page can repeat the first intervals and omit later days.
    if (sampleTypes.has(kind) || kind==='swim-lengths-data') fields.pageSize=10000
    return {url,rollup,query:{...fields,filter:field+' >= "'+p.start+'" AND '+field+' < "'+p.end+'"'}}
  }
}

// Only read requests are retried. Never replay a token exchange or a consumed page.
async function fetchPage(url,options,request,signal,kind) {
  for (let attempt=0; ; attempt++) {
    signal.throwIfAborted()
    let wait=300
    try {
      const res=await request(url,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])})
      if (res.ok) return await res.json()
      const delay=res.headers?.get('retry-after')
      if (delay) wait=Math.max(wait,Number(delay)*1000)
      if (attempt || ![408,429,500,502,503,504].includes(res.status) || !(wait<=2000))
        throw new BridgeError('Google Health '+kind+' request failed (HTTP '+Number(res.status)+'). Check the API, profile and read permissions.')
      await res.body?.cancel()
    } catch (error) {
      signal.throwIfAborted()
      if (attempt || !(error instanceof TypeError || error.name==='TimeoutError')) throw error
    }
    await new Promise(resolve=>setTimeout(resolve,wait))
  }
}

async function* pages(p, token, kind, request, signal, window) {
  let pageToken
  for (let page = 0; page < 20; page++) {
    const spec=window ? {url:base+'heart-rate/dataPoints:reconcile',query:{
      dataSourceFamily:family,pageSize:5000,...(pageToken && {pageToken}),
      filter:'heart_rate.sample_time.physical_time >= "'+isoTime(window.start)+'" AND heart_rate.sample_time.physical_time < "'+isoTime(window.end)+'"'
    }} : pageSpec(p,kind,pageToken)
    const url=new URL(spec.url)
    const options = {headers:{Authorization:'Bearer '+token, Accept:'application/json'},
      redirect:'error'}
    if (spec.rollup) {
      options.method='POST'
      options.headers['Content-Type']='application/json'
      options.body=JSON.stringify(spec.body)
    } else url.search=new URLSearchParams(spec.query)
    const data=await fetchPage(url,options,request,signal,kind)
    const field=spec.rollup?'rollupDataPoints':'dataPoints'
    valid(data && typeof data==='object' && !Array.isArray(data) &&
      Object.keys(data).every(k=>k===field || k==='nextPageToken'))
    const items=Object.hasOwn(data,field)?data[field]:[]
    valid(Array.isArray(items))
    if (Object.hasOwn(data,'nextPageToken')) valid(typeof data.nextPageToken==='string')
    yield* items
    pageToken = data.nextPageToken
    if (!pageToken) return
  }
  throw new BridgeError('Too many pages. Try fewer days.')
}

const isoTime=time=>new Date(time).toISOString()

// Keep the HR query and stage attribution exact at JavaScript Date precision.
function heartTime(stamp) {
  valid(typeof stamp==='string' && !/\.\d{3}\d*[1-9]/.test(stamp))
  const time=Date.parse(stamp)
  valid(Number.isFinite(time))
  return time
}

// Only request the recorded main session. Never query a whole day as a fallback.
async function overnight(p,result,token,request,signal) {
  const main=result.records.filter(row=>row.mainSleep && !row.nap)
  if (main.length!==1) {
    result.heartRateStatus='No unique main sleep session. Heart rate was not requested.'
    return
  }
  const row=main[0], start=heartTime(row.start), end=heartTime(row.end)
  const stages=row.timeline.stages.map(x=>({start:heartTime(x.start),end:heartTime(x.end),type:x.type}))
  const samples=new Map()
  for await (const point of pages(p,token,'heart-rate',request,signal,row)) {
    const {sampleTime,beatsPerMinute}=point.heartRate
    const stamp=sampleTime.physicalTime, time=heartTime(stamp), bpm=integer(beatsPerMinute)
    valid(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(stamp) && isoTime(time).slice(0,19)===stamp.slice(0,19))
    valid(time>=start && time<end && bpm>=1 && bpm<=300)
    valid(!samples.has(time) || samples.get(time)===bpm)
    samples.set(time,bpm)
  }
  if (!samples.size) {
    result.heartRateStatus='No heart-rate samples in the main sleep interval.'
    return
  }
  const byStage={}, buckets=new Map()
  let index=0, lowest=Infinity, lowestAt
  for (const [time,bpm] of [...samples].sort((a,b)=>a[0]-b[0])) {
    if (bpm<lowest) { lowest=bpm; lowestAt=isoTime(time) }
    const slot=start+Math.floor((time-start)/300000)*300000
    if (!buckets.has(slot)) buckets.set(slot,{})
    addSample(buckets.get(slot),{bpm})
    while (index<stages.length && time>=stages[index].end) index++
    if (stages[index]?.start<=time) addSample(byStage,{[stages[index].type]:bpm})
  }
  row.overnightHeartRate={lowestBpm:lowest,lowestAt,byStage,
    fiveMinuteMeans:[...buckets].map(([time,{bpm}])=>({start:isoTime(time),meanBpm:bpm.mean,count:bpm.count}))}
}

async function detail(p,kind,token,request,signal,archive) {
  const parser=detailParser(p,kind,archive)
  for await (const point of pages(p,token,kind,request,signal)) parser.add(point)
  const result=parser.finish()
  if (kind==='sleep' && p.detail==='timelineAndHeartRate') {
    try { await overnight(p,result,token,request,signal) }
    catch {
      signal.throwIfAborted()
      result.heartRateStatus='Heart rate unavailable. Sleep timeline retained.'
    }
  }
  return result
}

function detailParser(p,kind,archive) {
  const key=kind.replace(/-([a-z0-9])/g,(_,c)=>c.toUpperCase())
  const seen=new Set(), records=[], totals=new Map()
  let duplicates=0
  const rollup=operation(kind)==='dailyRollUp'
  function add(point) {
    valid(point && typeof point==='object' && !Array.isArray(point))
    if (rollup) {
      valid(Object.keys(point).every(k=>k===key || k==='civilStartTime' || k==='civilEndTime'))
    }
    const v=point[key]
    const empty=rollup && !Object.hasOwn(point,key)
    valid(empty || (v && typeof v==='object' && !Array.isArray(v)))
    let date, start, end, sampleTime
    if (rollup) date=civilDate(point.civilStartTime?.date)
    else if (kind.startsWith('daily-')) date=civilDate(v.date)
    else if (sampleTypes.has(kind)) {
      sampleTime=localTime(v.sampleTime?.physicalTime,v.sampleTime?.utcOffset,true)
      date=sampleTime.slice(0,10)
    }
    else {
      const i=v.interval
      const detailed=kind==='exercise' || kind==='swim-lengths-data' || (kind==='sleep' && p.detail && p.detail!=='summary')
      start=localTime(i?.startTime,i?.startUtcOffset,detailed)
      end=localTime(i?.endTime,i?.endUtcOffset,detailed)
      if (kind==='exercise' || kind==='swim-lengths-data') valid(nanos(start)<nanos(end))
      date=(kind==='sleep'?end:start).slice(0,10)
    }
    valid(p.dates.includes(date))
    if (rollup || kind.startsWith('daily-')) {
      valid(!seen.has(date))
      seen.add(date)
      if (empty) return
    } else if (!sampleTypes.has(kind)) {
      const times=v.interval.startTime+'/'+v.interval.endTime
      const id=kind==='sleep' ? sleepKey(point) : kind==='swim-lengths-data' ? times : point.dataPointName||point.name||times
      if (seen.has(id)) { duplicates++; return }
      seen.add(id)
    }
    const values=kind==='irregular-rhythm-notification'?{}:project(kind,v)
    if (kind==='sleep' && p.detail && p.detail!=='summary') values.timeline=sleepTimeline(v)
    if (sampleTypes.has(kind)) {
      if (!Object.keys(values).length) return
      const signature=JSON.stringify([sampleTime,values])
      if (seen.has(signature)) { duplicates++; return }
      seen.add(signature)
      if (kind==='respiratory-rate-sleep-summary' && p.includeSampleTimes) values.sampleTime=sampleTime
    }
    if (archive && sampleTypes.has(kind)) {
      archive.push({kind,time:v.sampleTime.physicalTime,offset:v.sampleTime.utcOffset,...values})
    }
    if (archive && kind==='irregular-rhythm-notification') archive.push({kind,start,end})
    if (['oxygen-saturation','heart-rate-variability','irregular-rhythm-notification'].includes(kind)) {
      if (!totals.has(date)) totals.set(date,{})
      const day=totals.get(date)
      if (kind==='irregular-rhythm-notification') day.notifications=(day.notifications??0)+1
      else addSample(day,values)
    } else {
      if (kind==='sleep' || kind==='daily-oxygen-saturation' || JSON.stringify(values)!=='{}')
        records.push({date,...(start && {start,end}),...values})
    }
  }
  function finish() {
    for (const [date,stats] of totals) {
      if (Object.keys(stats).length) records.push({date,...stats})
    }
    return {kind,records:records.sort((a,b)=>a.date.localeCompare(b.date)),...(duplicates && {duplicates})}
  }
  return {add,finish}
}

const reportKinds=group=>group==='data_quality'?Object.values(groups).flat():groups[group]

export async function readDetails(p,token,request,signal,archive) {
  const kinds=reportKinds(p.group), results=[]
  for (let i=0;i<kinds.length;i+=3) {
    signal.throwIfAborted()
    const batch=await Promise.all(kinds.slice(i,i+3).map(async kind=>{
      try { return await detail(p,kind,token,request,signal,archive) }
      catch (error) {
        signal.throwIfAborted()
        const status=error instanceof BridgeError && error.message.match(/HTTP [0-9]{3}/)?.[0]
        return {kind,error:status||'read or validation failed'}
      }
    }))
    results.push(...batch)
  }
  if (results.every(r=>r.error)) throw new BridgeError('No successful reads. Check permissions and connection. '+results[0].error)
  return results
}

function sleepKey(point) {
  const {startTime,endTime}=point.sleep.interval
  return JSON.stringify([point.dataPointName||point.name,startTime,endTime])
}

export async function readHealth(p, token, request = fetch, signal = new AbortController().signal) {
  if (p.group) return readDetails(p,token,request,signal)
  const rows = new Map(p.dates.map(date => [date,{date,...(p.steps && {steps:null}),...(p.sleep && {sleepMinutes:null})}]))
  if (p.steps) {
    const seen = new Set()
    for await (const point of pages(p,token,'steps',request,signal)) {
      const date = civilDate(point.civilStartTime?.date)
      valid(rows.has(date) && !seen.has(date))
      seen.add(date)
      if (point.steps != null) rows.get(date).steps = integer(point.steps.countSum)
    }
  }
  if (p.sleep) {
    const seen = new Set(), incomplete = new Set()
    for await (const point of pages(p,token,'sleep',request,signal)) {
      const {interval,summary} = point.sleep
      const date = localTime(interval?.endTime,interval?.endUtcOffset).slice(0,10)
      valid(rows.has(date))
      const key = sleepKey(point)
      if (seen.has(key)) continue
      seen.add(key)
      if (summary?.minutesAsleep == null) incomplete.add(date)
      else {
        const row = rows.get(date)
        row.sleepMinutes = (row.sleepMinutes ?? 0) + integer(summary.minutesAsleep)
      }
    }
    for (const date of incomplete) rows.get(date).sleepMinutes = null
  }
  return [...rows.values()]
}

export function report(p,rows,demo = false) {
  const lines = [demo ? 'SYNTHETIC DEMO • No personal data' : 'Google Health • Google and Fitbit wearables',
    'Missing = —' + (p.includeToday ? ' • Today may be incomplete' : '')]
  if (p.group) {
    lines.push(p.group+' • '+p.start+' through '+p.dates.at(-1)+'. Missing days and fields are unknown.')
    rows=withContext(rows)
    if (p.group==='data_quality') return lines.concat(qualityLines(p,rows)).join('\n')
    if (p.group==='sleep') {
      lines.push('Sessions by local wake date. Treat unconfirmedZeroFields as unknown. Google zeros for latency or time after waking do not prove an immediate transition. Sleep efficiency uses the recorded sleep period only.')
      if (p.detail && p.detail!=='summary') lines.push('Timestamps include UTC offsets. Brief awakenings can overlap stages. Empty lists mean no segments supplied. Specific device unknown.')
    }
    if (p.group==='recovery') lines.push('Each observationNumber identifies a separate breathing record within that date and report. Use daily-respiratory-rate for trends. Do not average observations or infer naps. Google supplies SpO2 confidence bounds and historical standard deviation.')
    if (p.group==='workouts') {
      lines.push('Use elapsedSeconds for duration. Do not add or rescale rounded zone times. Count only lengths marked matched within this window.')
      const unmatched=unmatchedLengths(rows)
      if (!unmatched) lines.push('Swim comparison unavailable. Check workout coverage and timestamps before counting lengths.')
      else if (unmatched.length) lines.push(unmatched.length+' unmatched swim lengths. Exclude them from swim totals unless confirmed by a swimming workout.')
    }
    if (p.group==='fitness') lines.push('VO2 max in mL/kg/min.')
    if (p.group==='rhythm') lines.push('Notification records only. Absence of records cannot rule out a condition.')
    if (p.detail==='timelineAndHeartRate') lines.push('Heart rate covers the main session including awake periods. UTC five-minute bins start at bedtime. Gaps are omitted. Stage statistics use primary stages only.')
    for (const {kind,records,error,heartRateStatus} of rows) {
      lines.push(kind+(error?' • unavailable ('+error+')':!records.length?' • no wearable records':''))
      if (heartRateStatus) lines.push(heartRateStatus)
      if (kind==='oxygen-saturation') {
        const missing=oxygenGaps(rows)
        if (missing.length) lines.push('Samples without a daily SpO2 average on '+missing.join(', ')+'. Samples use local calendar dates and may span different sleep sessions. Do not substitute a sample mean for a daily value.')
      }
      if (!error) for (const row of records) lines.push(JSON.stringify(row,(_,v)=>typeof v==='number'?Number(v.toFixed(4)):v))
      if (!error && ['sleep','daily-oxygen-saturation'].includes(kind)) {
        const missing=p.dates.filter(d=>!records.some(r=>r.date===d))
        if (missing.length) lines.push('No '+kind+' record for '+missing.join(', ')+'. Cause unknown.')
      }
    }
    return lines.join('\n')
  }
  if (p.sleep) lines.push('Sleep in minutes by wake date, including naps.')
  lines.push(['Date',p.steps && 'Steps',p.sleep && 'Sleep min'].filter(Boolean).join('  |  '))
  for (const row of rows) lines.push(Object.values(row).map(v=>v ?? '—').join('  |  '))
  return lines.join('\n')
}

const timed=x=>[x.start,x.end].every(t=>/[+-]\d\d:\d\d$/.test(t))

function workoutTiming(x) {
  // Older offline copies can lack offsets. Wall time alone is ambiguous across DST.
  if (!timed(x)) return x
  const elapsedSeconds=Number(nanos(x.end)-nanos(x.start))/1e9
  const times=Object.values(x.zoneSeconds??{}).filter(n=>n!=null)
  const excess=times.reduce((a,b)=>a+b,0)-elapsedSeconds
  const zoneTimeStatus=Number(excess.toFixed(4))>0 ?
    (excess<60 && times.every(n=>n%60===0) ? 'possibleMinuteRounding':'exceedsElapsed') : undefined
  return {...x,elapsedSeconds,zoneTimeStatus}
}

// Match only within the requested window, including when slicing an offline copy.
function withContext(rows) {
  const daily=rows.find(r=>r.kind==='daily-oxygen-saturation')?.records
  const swims=rows.find(r=>r.kind==='exercise')?.records?.filter(x=>
    ['SWIMMING','SWIMMING_POOL','SWIMMING_OPEN_WATER'].includes(x.exercise))
  const observations=new Map()
  return rows.map(section=>{
    const {kind,records}=section
    if (!records) return section
    if (kind==='sleep') return {...section,records:records.map(x=>{
      // A session edit cannot confirm which in-bed boundaries the user entered.
      const zeros=['minutesToFallAsleep','minutesAfterWakeUp'].filter(k=>x[k]===0)
      return zeros.length?{...x,unconfirmedZeroFields:zeros}:x
    })}
    if (kind==='exercise') return {...section,records:records.map(workoutTiming)}
    if (kind==='swim-lengths-data') return {...section,records:records.map(x=>{
      const match=timed(x) && swims?.some(s=>timed(s) && nanos(s.start)<=nanos(x.start) && nanos(x.end)<=nanos(s.end))
      const known=timed(x) && swims?.every(timed)
      return {...x,swimWorkoutMatch:match?'matched':known?'unmatched':'unavailable'}
    })}
    if (kind==='oxygen-saturation') return {...section,records:records.map(x=>{
      const day=daily?.find(d=>d.date===x.date)
      return {...x,dailyAverageStatus:!daily?'unavailable':!day?'missingRecord':
        day.averagePercentage==null?'missingAverage':'available'}
    })}
    if (kind==='respiratory-rate-sleep-summary') return {...section,records:records.map(x=>{
      const observationNumber=(observations.get(x.date)??0)+1
      observations.set(x.date,observationNumber)
      return {...x,observationNumber}
    })}
    return section
  })
}

function unmatchedLengths(rows) {
  const lengths=rows.find(r=>r.kind==='swim-lengths-data')?.records
  if (!lengths || lengths.some(x=>x.swimWorkoutMatch==='unavailable')) return
  return lengths.filter(x=>x.swimWorkoutMatch==='unmatched')
}

function oxygenGaps(rows) {
  const samples=rows.find(r=>r.kind==='oxygen-saturation')?.records??[]
  return samples.filter(x=>x.dailyAverageStatus.startsWith('missing')).map(x=>x.date)
}

function qualityLines(p,rows) {
  const lines=['Coverage only. No measurements. Missing records reflect the filtered Google response. Unavailable means the bridge could not read or validate a section. Events need not occur daily. An empty response does not establish device wear or rule out a condition.']
  for (const {kind,records,error,duplicates} of rows) {
    if (error) { lines.push(kind+' • unavailable ('+error+')'); continue }
    const missing=p.dates.filter(d=>!records.some(x=>x.date===d))
    lines.push(kind+' • '+(records.length ? (p.dates.length-missing.length)+'/'+p.dates.length+' dates with records' : 'no records')+
      (records.length && missing.length ? ' • no record on '+missing.join(', ') : '')+
      (duplicates?' • repeated records suppressed: '+duplicates:''))
  }
  const sessions=rows.find(r=>r.kind==='sleep')?.records??[]
  if (sessions.some(x=>x.unconfirmedZeroFields?.length))
    lines.push('Sleep transition times are uncertain. Do not assume immediate sleep onset or waking.')
  if (sessions.some(x=>x.minutesAsleep==null)) lines.push('Some sleep sessions lack minutes asleep.')
  const missing=oxygenGaps(rows)
  if (missing.length) lines.push('Oxygen samples without a daily average on '+missing.join(', ')+'. Compare by local date only. Cause unknown.')
  const respiratory=rows.find(r=>r.kind==='respiratory-rate-sleep-summary')?.records??[]
  const multiple=respiratory.filter(x=>x.observationNumber===2).map(x=>x.date)
  if (multiple.length) lines.push('Multiple breathing observations on '+multiple.join(', ')+'. Use the daily respiratory rate for comparisons.')
  const unmatched=unmatchedLengths(rows)
  if (!unmatched) lines.push('Swim comparison unavailable.')
  else if (unmatched.length) lines.push('Some unmatched swim lengths need confirmation before use in workout totals.')
  const workouts=rows.find(r=>r.kind==='exercise')?.records??[]
  if (workouts.some(x=>x.zoneTimeStatus==='possibleMinuteRounding'))
    lines.push('Workout zone totals exceed elapsed time by under a minute with whole-minute zones. Rounding is possible. Use elapsed times.')
  if (workouts.some(x=>x.zoneTimeStatus==='exceedsElapsed'))
    lines.push('Workout zone totals exceed elapsed time. Treat the zone breakdown as inconsistent.')
  return lines
}

export function demoReport(p) {
  if (p.group) return report(p,reportKinds(p.group).map(kind=>({kind,records:[]})),true)
  return report(p,p.dates.map((date,i)=>({date,
    ...(p.steps && {steps:i===2 ? null : 4800+(i*1731)%6500}),
    ...(p.sleep && {sleepMinutes:370+(i*47)%125})})),true)
}

export async function readWithGrant(p,client,refresh_token,signal,request=fetch,read=readHealth) {
  const response = await request('https://oauth2.googleapis.com/token',{
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
    body:new URLSearchParams({...client,refresh_token,grant_type:'refresh_token'})
  })
  if (!response.ok) throw new BridgeError('Google access expired or unavailable. Reconnect Google Health.')
  const data = await response.json()
  // Existing two-scope grants only authorized the original steps/sleep tool.
  if (p.group && !allScopes.every(s=>data.scope?.split(' ').includes(s)))
    throw new BridgeError('Reconnect Google Health to enable expanded reports.')
  if (!data.access_token || (data.scope && !p.scopes.every(s=>data.scope.split(' ').includes(s))))
    throw new BridgeError('Missing Google Health permission. Reconnect Google Health.')
  // A read may never replace credentials, even during a token rotation.
  if (data.refresh_token && data.refresh_token!==refresh_token)
    throw new BridgeError('Google rotated the credential. Reconnect Google Health.')
  return read(p,data.access_token,request,signal)
}

export function dashboard(data) {
  const kinds=new Map(Object.values(data.groups).flat().map(r=>[r.kind,r.records]))
  const rows=data.dates.map(date=>{
    const all=kind=>kinds.get(kind)?.filter(r=>r.date===date)??[]
    const first=kind=>all(kind)[0]??{}
    const total=(rows,field)=>rows.length && rows.every(r=>r[field]!=null) ?
      rows.reduce((n,r)=>n+r[field],0):undefined
    const sleep=all('sleep')
    const stage=type=>total(sleep.map(r=>r.stages?.find(s=>s.type===type)??{}),'minutes')
    const meters=first('distance').millimeters
    const values={
      Steps:first('steps').count,
      Sleep:total(sleep,'minutesAsleep'),
      'Resting heart rate':first('daily-resting-heart-rate').beatsPerMinute,
      HRV:first('daily-heart-rate-variability').averageHeartRateVariabilityMilliseconds,
      Distance:meters==null?undefined:meters/1e6,
      'Active energy':first('active-energy-burned').kcal,
      'Total energy':first('total-calories').kcal,
      'Active minutes':total(first('active-minutes').levels??[],'minutes'),
      'Workout minutes':total(all('exercise'),'activeSeconds')/60,
      'Deep sleep':stage('DEEP'),'REM sleep':stage('REM'),'Light sleep':stage('LIGHT'),
      Awake:total(sleep,'minutesAwake'),
      'Average heart rate':first('heart-rate').beatsPerMinuteAvg,
      'Blood oxygen':first('daily-oxygen-saturation').averagePercentage,
      'Breathing rate':first('daily-respiratory-rate').breathsPerMinute,
      'Skin temperature change':first('daily-sleep-temperature-derivations').changeFromBaselineCelsius,
      'VO2 max':first('daily-vo2-max').vo2Max
    }
    return {date,values:Object.fromEntries(Object.entries(values).filter(([,v])=>Number.isFinite(v)))}
  })
  return {saved:data.saved,rows}
}
