import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {unlink} from 'node:fs/promises'
import {loadOffline,savedReport,syncOffline} from './offline.mjs'

const root=dirname(fileURLToPath(import.meta.url))
const client=join(root,'client.json')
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

async function phone(data) {
  const out=join(root,'Fitbit Air.pdf')
  await new Promise((resolve,reject)=>{
    const child=execFile('/usr/bin/python3',['-B',join(root,'phone.py'),out],{timeout:30000},err=>err?reject(err):resolve())
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify({...dashboard(data),code:data.code}))
  })
  return {code:data.code}
}
async function run(action) {
  if (action==='forget') {
    for (const name of ['wearables.sealed','Fitbit Air.pdf'])
      await unlink(join(root,name)).catch(e=>{if(e.code!=='ENOENT') throw e})
    return {}
  }
  const data=action==='sync'?await syncOffline(client):await loadOffline(client)
  if (action==='phone') return phone(data)
  const reports=Object.fromEntries(Object.keys(data.groups).map(g=>[g,savedReport(data,g,14)]))
  return {...dashboard(data),reports}
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if (process.stdout.isTTY || !['view','sync','phone','forget'].includes(process.argv[2])) process.exitCode=2
  else try {process.stdout.write(JSON.stringify(await run(process.argv[2])))} catch {process.exitCode=1}
}
