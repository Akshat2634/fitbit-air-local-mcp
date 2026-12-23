import test from 'node:test'
import assert from 'node:assert/strict'
import {plan,readHealth,readDetails,report,allScopes,family} from './health.mjs'
import {dispatch} from './mcp.mjs'

const now=new Date('2026-11-01T12:00:00Z')
const query=(args={},group='sleep')=>plan({days:1,...args},now,group,'UTC')
const interval={startTime:'2026-11-01T05:55:00Z',endTime:'2026-11-01T06:05:00Z',
  startUtcOffset:'-14400s',endUtcOffset:'-18000s'}
const session={interval,metadata:{mainSleep:true,device:'private'},
  summary:{minutesAsleep:8,minutesInSleepPeriod:10,minutesToFallAsleep:0,minutesAfterWakeUp:2},
  stages:[{...interval,type:'LIGHT',notes:'private'}],
  shortAwakenings:[{...interval,endTime:'2026-11-01T05:55:10Z',endUtcOffset:'-14400s'}]}
const sleepPage=(...sessions)=>Response.json({dataPoints:sessions.map(sleep=>({sleep}))})
const signal=new AbortController().signal
const heart={detail:'timelineAndHeartRate'}

test('sleep details are scoped to explicit live requests',async()=>{
  const {result}=await dispatch({jsonrpc:'2.0',id:1,method:'tools/list'})
  const props=name=>result.tools.find(t=>t.name==='google_wearable_'+name).inputSchema.properties
  assert.equal(props('sleep').detail.default,'summary')
  assert.equal(props('recovery').includeSampleTimes.default,false)
  assert.equal(props('heart').detail,undefined)
  assert.deepEqual(query().scopes,[allScopes[1]])
  assert.deepEqual(query(heart).scopes,[allScopes[1],allScopes[2]])
  for (const opts of [{detail:'timeline',days:8},{...heart,days:2},{detail:'other'},{includeSampleTimes:true}])
    assert.throws(()=>query(opts))
  assert.throws(()=>query(heart,'recovery'))
  assert.throws(()=>query({includeSampleTimes:'true'},'recovery'))
  assert.throws(()=>query(heart,'heart'))
  const p=query()
  const rows=await readHealth(p,'fake',async()=>sleepPage(session))
  const [r]=rows[0].records
  assert.equal(r.minutesToFallAsleep,0)
  assert.equal(r.minutesAfterWakeUp,2)
  assert.equal(r.sleepEfficiencyPercent,80)
  assert.equal(r.start,'2026-11-01T01:55:00')
  assert.doesNotMatch(report(p,rows),/timeline|overnightHeartRate|private/)
  assert.match(report(p,rows),/zeros for latency/)
})

test('sparse records are distinguishable from missing dates and failed reads',async()=>{
  const p=query({days:2})
  const rows=await readHealth(p,'fake',async()=>sleepPage({interval}))
  assert.equal(rows[0].records.length,1)
  assert.match(report(p,rows),/No sleep record for 2026-10-31\. Cause unknown/)
  const q=query({},'recovery')
  const fetchOxygen=response=>readHealth(q,'fake',async url=>url.pathname.includes('/daily-oxygen-saturation/')?response:Response.json({}))
  const sparse=await fetchOxygen(Response.json({dataPoints:[{dailyOxygenSaturation:{date:{year:2026,month:11,day:1}}}]}))
  assert.doesNotMatch(report(q,sparse),/No daily-oxygen-saturation record/)
  assert.match(report(q,await fetchOxygen(Response.json({}))),/No daily-oxygen-saturation record/)
  const failed=report(q,await fetchOxygen(new Response(null,{status:403})))
  assert.match(failed,/unavailable \(HTTP 403\)/)
  assert.doesNotMatch(failed,/No daily-oxygen-saturation record/)
})

test('distinct respiratory observations survive repeated IDs and submillisecond precision, empty stats do not',async()=>{
  const observation=(fraction,value)=>({dataPointName:'reused',respiratoryRateSleepSummary:{
    sampleTime:{physicalTime:'2026-11-01T00:00:00.'+fraction+'Z',utcOffset:'19800s'},
    fullSleepStats:{breathsPerMinute:value}}})
  const points=[observation('000100',13),observation('000200',13),observation('00010',13),
    observation('000200',14),observation('100',undefined),observation('200',0)]
  const fetcher=async url=>Response.json({dataPoints:url.pathname.includes('respiratory-rate-sleep-summary')?points:[]})
  for (const includeSampleTimes of [true,false]) {
    const archive=[]
    const rows=await readDetails(query({includeSampleTimes},'recovery'),'fake',fetcher,signal,archive)
    const records=rows.find(r=>r.kind==='respiratory-rate-sleep-summary').records
    assert.deepEqual(records.map(r=>r.full.breathsPerMinute),[13,13,14,0])
    assert.equal(archive.length,4)
    assert.equal(records[0].sampleTime,includeSampleTimes?'2026-11-01T05:30:00.0001+05:30':undefined)
    assert.doesNotMatch(JSON.stringify(records),/reused/)
  }
})

test('timelines keep recorded offsets across DST, validate intervals and separate overlapping awakenings',async()=>{
  const p=query({detail:'timeline'})
  const rows=await readHealth(p,'fake',async()=>sleepPage(session))
  const {timeline,start,end}=rows[0].records[0]
  assert.equal(start,'2026-11-01T01:55:00-04:00')
  assert.equal(end,'2026-11-01T01:05:00-05:00')
  assert.deepEqual(timeline.stages,[{type:'LIGHT',start,end}])
  assert.equal(timeline.shortAwakenings[0].end,'2026-11-01T01:55:10-04:00')
  assert.deepEqual(timeline.outOfBed,[])
  assert.doesNotMatch(report(p,rows),/private/)
  const [stage]=session.stages
  for (const stages of [[stage,stage],[{...stage,type:'UNTRUSTED'}],[{...stage,startTime:'2026-11-01T05:54:59Z'}]])
    await assert.rejects(readHealth(p,'fake',async()=>sleepPage({...session,stages})),/validation failed/)
})

test('overnight read uses only the main interval and summarizes paginated points once in time order',async()=>{
  const p=query(heart), calls=[]
  const point=(physicalTime,beatsPerMinute)=>({heartRate:{sampleTime:{physicalTime},beatsPerMinute,notes:'private'}})
  const early=point(interval.startTime,60), late=point('2026-11-01T06:00:00Z',50)
  const rows=await readHealth(p,'fake',async url=>{
    if (url.pathname.includes('/sleep/')) return sleepPage(session)
    calls.push(url)
    return url.searchParams.has('pageToken') ? Response.json({dataPoints:[early,late]}) :
      Response.json({dataPoints:[late,point('2026-11-01T05:56:00Z',80)],nextPageToken:'next'})
  })
  assert.equal(calls.length,2)
  assert.equal(calls[1].searchParams.get('pageToken'),'next')
  for (const url of calls) {
    assert.match(url.pathname,/\/heart-rate\/dataPoints:reconcile$/)
    assert.equal(url.searchParams.get('dataSourceFamily'),family)
    assert.equal(url.searchParams.get('filter'),'heart_rate.sample_time.physical_time >= "2026-11-01T05:55:00.000Z" AND heart_rate.sample_time.physical_time < "2026-11-01T06:05:00.000Z"')
  }
  const h=rows[0].records[0].overnightHeartRate
  assert.equal(h.lowestBpm,50)
  assert.equal(h.lowestAt,'2026-11-01T06:00:00.000Z')
  assert.equal(h.byStage.LIGHT.count,3)
  assert.deepEqual(h.fiveMinuteMeans.map(b=>b.meanBpm),[70,50])
  assert.doesNotMatch(report(p,rows),/physicalTime|private|beatsPerMinute/)
})

test('missing main session skips querying heart rate and sensor errors retain the sleep timeline',async()=>{
  const p=query(heart)
  let requests=0
  const [nap]=await readHealth(p,'fake',async()=>{
    requests++
    return sleepPage({...session,metadata:{nap:true}})
  })
  assert.equal(requests,1)
  assert.match(nap.heartRateStatus,/not requested/)
  const invalid=physicalTime=>Response.json({dataPoints:[{heartRate:{sampleTime:{physicalTime},beatsPerMinute:60}}]})
  for (const response of [new Response(null,{status:503}),Response.json({}),invalid(interval.endTime),invalid('Nov 01 2026 06:00 GMT')]) {
    const [row]=await readHealth(p,'fake',async url=>url.pathname.includes('/sleep/')?sleepPage(session):response)
    assert.ok(row.records[0].timeline)
    assert.equal(row.records[0].overnightHeartRate,undefined)
    assert.match(row.heartRateStatus,/unavailable|No heart-rate samples/)
  }
})

test('reused IDs cannot mask multiple main sessions or cause a heart-rate request',async()=>{
  const second={...session,stages:[],shortAwakenings:[],interval:{...interval,startTime:'2026-11-01T08:00:00Z',endTime:'2026-11-01T09:00:00Z'}}
  let calls=0
  const [r]=await readHealth(query(heart),'fake',async()=>{
    calls++
    return Response.json({dataPoints:[session,session,second].map(sleep=>({dataPointName:'same',sleep}))})
  })
  assert.equal(calls,1)
  assert.equal(r.records.length,2)
  assert.match(r.heartRateStatus,/No unique/)
})

test('invalid dates and finer-than-millisecond heart-rate bounds cannot alter the minimum',async()=>{
  for (const [start,point] of [['00','2026-02-29T01:00:00Z'],['00.000500','2026-03-01T00:00:00.000100Z'],['00','2026-03-01T00:00:00.000100Z']]) {
    const p=plan({...heart,days:1},new Date('2026-03-01T08:00:00Z'),'sleep','UTC')
    const night={metadata:{mainSleep:true},interval:{startTime:'2026-03-01T00:00:'+start+'Z',
      endTime:'2026-03-01T02:00:00Z',startUtcOffset:'0s',endUtcOffset:'0s'}}
    const [r]=await readHealth(p,'fake',async url=>url.pathname.includes('/sleep/')?sleepPage(night):
      Response.json({dataPoints:[{heartRate:{sampleTime:{physicalTime:point},beatsPerMinute:60}}]}))
    assert.equal(r.records[0].overnightHeartRate,undefined)
    assert.match(r.heartRateStatus,/unavailable/)
  }
})
