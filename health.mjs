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
      Object.keys(args).some(k => !['days','metric','includeToday'].includes(k)))
    throw new BridgeError('Invalid arguments.')
  if (group!==undefined && (typeof group!=='string' || !Object.hasOwn(groups,group) || Object.hasOwn(args,'metric')))
    throw new BridgeError('Invalid report arguments.')
  const {days = 7, metric = 'both', includeToday = true} = args
  if (!Number.isInteger(days) || days < 1 || days > 14 ||
      !['steps','sleep','both'].includes(metric) || typeof includeToday !== 'boolean')
    throw new BridgeError('Choose steps, sleep or both, and 1 to 14 days.')
  // Anchor today to the local calendar. Date-only arithmetic must survive DST.
  // Workers run on UTC even when the owner lives in a different time zone.
  const today = timeZone ? new Intl.DateTimeFormat('sv-SE',{timeZone}).format(now)
    : iso(new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())))
  const end = shift(today, includeToday ? 1 : 0)
  const dates = Array.from({length:days}, (_,i) => shift(end, i-days))
  if (group) {
    const scopes=[]
    if (['activity','workouts','fitness','heart'].includes(group)) scopes.push(allScopes[0])
    if (group==='sleep') scopes.push(allScopes[1])
    if (['heart','recovery','workouts'].includes(group)) scopes.push(measurementScope)
    if (group==='rhythm') scopes.push(rhythmScope)
    return {dates,start:dates[0],end,group,scopes,includeToday}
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

function localTime(time,offset) {
  const stamp = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(time)
  valid(stamp)
  civilDate({year:+stamp[1],month:+stamp[2],day:+stamp[3]})
  const end = Date.parse(time)
  // Google protobuf Duration. Never guess a local day using the computer's timezone.
  valid(Number.isFinite(end) && typeof offset === 'string' && /^-?\d+(\.0+)?s$/.test(offset))
  const seconds = Number(offset.slice(0,-1))
  valid(Math.abs(seconds) <= 18*3600)
  return new Date(end + seconds*1000).toISOString().slice(0,19)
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
    if (sampleTypes.has(kind)) fields.pageSize=10000
    return {url,rollup,query:{...fields,filter:field+' >= "'+p.start+'" AND '+field+' < "'+p.end+'"'}}
  }
}

async function* pages(p, token, kind, request, signal) {
  let pageToken
  for (let page = 0; page < 20; page++) {
    const spec=pageSpec(p,kind,pageToken)
    const url=new URL(spec.url)
    const options = {headers:{Authorization:'Bearer '+token, Accept:'application/json'},
      signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]), redirect:'error'}
    if (spec.rollup) {
      options.method='POST'
      options.headers['Content-Type']='application/json'
      options.body=JSON.stringify(spec.body)
    } else url.search=new URLSearchParams(spec.query)
    const res = await request(url, options)
    if (!res.ok) throw new BridgeError('Google Health '+kind+' request failed (HTTP '+Number(res.status)+'). Check the API, profile and read permissions.')
    const data = await res.json()
    const items = data[spec.rollup ? 'rollupDataPoints' : 'dataPoints'] ?? []
    valid(Array.isArray(items))
    yield* items
    pageToken = data.nextPageToken
    if (!pageToken) return
    valid(typeof pageToken === 'string')
  }
  throw new BridgeError('Too many pages. Try fewer days.')
}

async function detail(p,kind,token,request,signal,archive) {
  const parser=detailParser(p,kind,archive)
  for await (const point of pages(p,token,kind,request,signal)) parser.add(point)
  return parser.finish()
}

function detailParser(p,kind,archive) {
  const key=kind.replace(/-([a-z0-9])/g,(_,c)=>c.toUpperCase())
  const seen=new Set(), records=[], totals=new Map()
  const rollup=operation(kind)==='dailyRollUp'
  function add(point) {
    valid(point && typeof point==='object' && !Array.isArray(point))
    if (rollup) {
      valid(Object.keys(point).every(k=>k===key || k==='civilStartTime' || k==='civilEndTime'))
      if (!Object.hasOwn(point,key)) {
        valid(p.dates.includes(civilDate(point.civilStartTime?.date)))
        return
      }
    }
    const v=point[key]
    valid(v && typeof v==='object' && !Array.isArray(v))
    let date, start, end
    if (rollup) date=civilDate(point.civilStartTime?.date)
    else if (kind.startsWith('daily-')) date=civilDate(v.date)
    else if (sampleTypes.has(kind)) date=localTime(v.sampleTime?.physicalTime,v.sampleTime?.utcOffset).slice(0,10)
    else {
      const i=v.interval
      start=localTime(i?.startTime,i?.startUtcOffset)
      end=localTime(i?.endTime,i?.endUtcOffset)
      date=(kind==='sleep'?end:start).slice(0,10)
    }
    valid(p.dates.includes(date))
    if (rollup || kind.startsWith('daily-')) {
      valid(!seen.has(date))
      seen.add(date)
    } else if (!sampleTypes.has(kind)) {
      const id=point.dataPointName||point.name||v.interval.startTime+'/'+v.interval.endTime
      if (seen.has(id)) return
      seen.add(id)
    }
    if (archive && sampleTypes.has(kind)) {
      archive.push({kind,time:v.sampleTime.physicalTime,offset:v.sampleTime.utcOffset,...project(kind,v)})
    }
    if (archive && kind==='irregular-rhythm-notification') archive.push({kind,start,end})
    if (['oxygen-saturation','heart-rate-variability','irregular-rhythm-notification'].includes(kind)) {
      if (!totals.has(date)) totals.set(date,{})
      const day=totals.get(date)
      if (kind==='irregular-rhythm-notification') day.notifications=(day.notifications??0)+1
      else addSample(day,project(kind,v))
    } else {
      const values=project(kind,v)
      if (JSON.stringify(values)!=='{}') records.push({date,...(start && {start,end}),...values})
    }
  }
  function finish() {
    for (const [date,stats] of totals) {
      if (Object.keys(stats).length) records.push({date,...stats})
    }
    return {kind,records:records.sort((a,b)=>a.date.localeCompare(b.date))}
  }
  return {add,finish}
}

export async function readDetails(p,token,request,signal,archive) {
  const kinds=groups[p.group], results=[]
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
      const key = point.dataPointName || JSON.stringify([interval.startTime,interval.endTime])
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
    if (p.group==='sleep') lines.push('Sessions by local wake date. Stage minutes come from Google.')
    if (p.group==='fitness') lines.push('VO2 max in mL/kg/min.')
    if (p.group==='rhythm') lines.push('Notification records only. Absence of records cannot rule out a condition.')
    for (const {kind,records,error} of rows) {
      lines.push(kind+(error?' • unavailable ('+error+')':!records.length?' • no wearable records':''))
      if (!error) for (const row of records) lines.push(JSON.stringify(row,(_,v)=>typeof v==='number'?Number(v.toFixed(4)):v))
    }
    return lines.join('\n')
  }
  if (p.sleep) lines.push('Sleep in minutes by wake date, including naps.')
  lines.push(['Date',p.steps && 'Steps',p.sleep && 'Sleep min'].filter(Boolean).join('  |  '))
  for (const row of rows) lines.push(Object.values(row).map(v=>v ?? '—').join('  |  '))
  return lines.join('\n')
}

export function demoReport(p) {
  if (p.group) return report(p,groups[p.group].map(kind=>({kind,records:[]})),true)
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
