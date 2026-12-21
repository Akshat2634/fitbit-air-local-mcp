// Only these two read operations exist. Never retry against all-sources.
export const family = 'users/me/dataSourceFamilies/google-wearables'
const base = 'https://health.googleapis.com/v4/users/me/dataTypes/'
const prefix = 'https://www.googleapis.com/auth/googlehealth.'
export class BridgeError extends Error {}
const valid = ok => { if (!ok) throw new BridgeError('Unexpected Google Health response. Nothing shared.') }
const iso = date => date.toISOString().slice(0, 10)
const shift = (date, days) => iso(new Date(Date.parse(date) + days * 86400000))
function midnight(date) {
  const [year, month, day] = date.split('-').map(Number)
  return {date:{year,month,day},time:{hours:0,minutes:0,seconds:0,nanos:0}}
}

export function plan(args = {}, now = new Date()) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(k => !['days','metric','includeToday'].includes(k)))
    throw new BridgeError('Invalid arguments.')
  const {days = 7, metric = 'both', includeToday = true} = args
  if (!Number.isInteger(days) || days < 1 || days > 14 ||
      !['steps','sleep','both'].includes(metric) || typeof includeToday !== 'boolean')
    throw new BridgeError('Choose steps, sleep or both, and 1 to 14 days.')
  // Anchor today to the local calendar. Date-only arithmetic must survive DST.
  const today = iso(new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())))
  const end = shift(today, includeToday ? 1 : 0)
  const dates = Array.from({length:days}, (_,i) => shift(end, i-days))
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

function sleepDate(interval) {
  const stamp = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(interval?.endTime)
  valid(stamp)
  civilDate({year:+stamp[1],month:+stamp[2],day:+stamp[3]})
  const end = Date.parse(interval?.endTime)
  const offset = interval?.endUtcOffset
  // Google protobuf Duration. Never guess a local day using the computer's timezone.
  valid(Number.isFinite(end) && typeof offset === 'string' && /^-?\d+(\.0+)?s$/.test(offset))
  const seconds = Number(offset.slice(0,-1))
  valid(Math.abs(seconds) <= 18*3600)
  return iso(new Date(end + seconds*1000))
}

async function* pages(p, token, kind, request, signal) {
  let pageToken
  const steps = kind === 'steps'
  for (let page = 0; page < 20; page++) {
    const url = new URL(base + (steps ? 'steps/dataPoints:dailyRollUp' : 'sleep/dataPoints:reconcile'))
    const options = {headers:{Authorization:'Bearer '+token, Accept:'application/json'},
      signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]), redirect:'error'}
    const fields = {dataSourceFamily:family,...(pageToken ? {pageToken} : {})}
    if (steps) {
      options.method = 'POST'
      options.headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify({...fields, range:{start:midnight(p.start),end:midnight(p.end)},windowSizeDays:1})
    } else {
      const field = 'sleep.interval.civil_end_time'
      url.search = new URLSearchParams({...fields,filter:field+' >= "'+p.start+'" AND '+field+' < "'+p.end+'"'})
    }
    const res = await request(url, options)
    if (!res.ok) throw new BridgeError('Google Health '+kind+' request failed (HTTP '+Number(res.status)+'). Check the API, profile and read permissions.')
    const data = await res.json()
    const items = data[steps ? 'rollupDataPoints' : 'dataPoints'] ?? []
    valid(Array.isArray(items))
    yield* items
    pageToken = data.nextPageToken
    if (!pageToken) return
    valid(typeof pageToken === 'string')
  }
  throw new BridgeError('Too many pages. Try fewer days.')
}

export async function readHealth(p, token, request = fetch, signal = new AbortController().signal) {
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
      const date = sleepDate(interval)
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
  if (p.sleep) lines.push('Sleep in minutes by wake date, including naps.')
  lines.push(['Date',p.steps && 'Steps',p.sleep && 'Sleep min'].filter(Boolean).join('  |  '))
  for (const row of rows) lines.push(Object.values(row).map(v=>v ?? '—').join('  |  '))
  return lines.join('\n')
}

export function demoReport(p) {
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
  if (!data.access_token || (data.scope && !p.scopes.every(s=>data.scope.split(' ').includes(s))))
    throw new BridgeError('Missing Google Health permission. Reconnect Google Health.')
  // A read may never replace credentials, even during a token rotation.
  if (data.refresh_token && data.refresh_token!==refresh_token)
    throw new BridgeError('Google rotated the credential. Reconnect Google Health.')
  return read(p,data.access_token,request,signal)
}
