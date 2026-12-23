import test from 'node:test'
import assert from 'node:assert/strict'
import {allScopes,plan,readHealth,report,family} from './health.mjs'
import {groups} from './metrics.mjs'
import {dispatch} from './mcp.mjs'

const now=new Date('2026-03-01T12:00:00Z')
const make=(group,args={})=>plan({days:1,...args},now,group,'UTC')
const interval={startTime:'2026-03-01T00:00:00Z',endTime:'2026-03-01T00:01:00Z',startUtcOffset:'0s',endUtcOffset:'0s'}
const lap={swimLengthsData:{interval,strokeCount:11}}
const day={year:2026,month:3,day:1}
const sleep={sleep:{interval,summary:{minutesAsleep:1,minutesToFallAsleep:0,minutesAfterWakeUp:0}}}
const kind=url=>url.pathname.split('/')[5]

test('explicit swim pagination retains distinct intervals and flags uncorroborated lengths',async()=>{
  const p=make('workouts'),pages=[]
  const other={swimLengthsData:{interval:{...interval,startTime:interval.endTime,endTime:'2026-03-01T00:02:00Z'},strokeCount:9}}
  const rows=await readHealth(p,'',async url=>{
    if(kind(url)==='exercise')return Response.json({})
    pages.push([url.searchParams.get('pageSize'),url.searchParams.get('dataSourceFamily')])
    if(url.searchParams.has('pageToken'))return Response.json({dataPoints:[lap,other]})
    return Response.json({dataPoints:[lap],nextPageToken:'next'})
  })
  assert.deepEqual(pages,[['10000',family],['10000',family]])
  assert.equal(rows[1].records.length,2)
  assert.match(report(p,rows),/unmatched/i)
})

test('only transient reads retry once and preserve the page and cancellation',async()=>{
  const p=make('sleep')
  for(const problem of [503,429,'network',403,400]){
    const visits=[]
    const task=readHealth(p,'',async url=>{
      visits.push(url.href)
      if(visits.length===1){
        if(problem==='network')throw new TypeError('fetch failed')
        return new Response(null,{status:problem})
      }
      return Response.json({dataPoints:[sleep]})
    })
    if([403,400].includes(problem)){await assert.rejects(task);assert.equal(visits.length,1)}
    else{assert.equal((await task)[0].records.length,1);assert.equal(visits.length,2);assert.equal(visits[0],visits[1])}
  }
  let count=0
  await assert.rejects(readHealth(p,'',async()=>{count++;return new Response(null,{status:502})}))
  assert.equal(count,2)
  const ctrl=new AbortController()
  count=0
  await assert.rejects(readHealth(p,'',async()=>{count++;ctrl.abort();throw new TypeError()},ctrl.signal),{name:'AbortError'})
  assert.equal(count,1)
})

test('malformed pages and out-of-session submillisecond stages cannot look successful',async()=>{
  for (const response of [[],{error:{}},{dataPoints:null},{rollupDataPoints:[]},{nextPageToken:false}])
    await assert.rejects(readHealth(make('sleep'),'',async()=>Response.json(response)))
  const point={sleep:{interval,stages:[{...interval,type:'LIGHT',endTime:'2026-03-01T00:01:00.0009Z'}]}}
  await assert.rejects(readHealth(make('sleep',{detail:'timeline'}),'',async()=>Response.json({dataPoints:[point]})))
})

test('swim matches require an actual instant inside a swimming workout despite repeated local times',async()=>{
  const p=plan({days:1},new Date('2026-11-01T12:00:00Z'),'workouts','UTC')
  const span=(hour,offset)=>({startTime:'2026-11-01T'+hour+':11:00Z',endTime:'2026-11-01T'+hour+':12:00Z',startUtcOffset:offset,endUtcOffset:offset})
  const first=span('05','-14400s'), second=span('06','-18000s')
  const rows=await readHealth(p,'',async url=>Response.json({dataPoints:kind(url)==='exercise'?
    [{exercise:{interval:first,exerciseType:'SWIMMING'}}]:
    [first,second].map(interval=>({name:'repeated',swimLengthsData:{interval,strokeCount:1}}))}))
  assert.equal(rows[1].records.length,2)
  assert.match(report(p,rows),/1 unmatched/)
  const unavailable=report(p,[{kind:'exercise',error:'HTTP 403'},rows[1]])
  assert.doesNotMatch(unavailable,/unmatched/)
  assert.match(unavailable,/comparison unavailable/)
  const legacy={kind:'swim-lengths-data',records:[{start:'2026-11-01T01:11:00',end:'2026-11-01T01:12:00'}]}
  assert.doesNotMatch(report(p,[rows[0],legacy]),/unmatched/)
})

test('inclusive historical boundaries are real calendar dates, bounded, and respect owner time',async()=>{
  for(const endDate of ['2026-02-29','2026-03-02','2026-03-01T00:00Z','2025-2-1','bad',[],null,0])
    assert.throws(()=>make('sleep',{endDate}))
  assert.throws(()=>make('heart',{days:15,endDate:'2024-02-29'}))
  assert.throws(()=>make('heart',{endDate:'2026-03-01',includeToday:false}))
  const old=make('sleep',{days:14,endDate:'2024-02-29'})
  assert.equal(old.start,'2024-02-16')
  assert.equal(old.end,'2024-03-01')
  assert.equal(old.includeToday,false)
  let filter
  await readHealth(old,'',async url=>{filter=url.searchParams.get('filter');return Response.json({})})
  assert.match(filter,/>= "2024-02-16".*< "2024-03-01"/)
  assert.equal(plan({days:1,endDate:'2026-03-02'},new Date('2026-03-01T20:00Z'),undefined,'Asia/Kolkata').includeToday,true)
})

test('quality report checks every type without exposing readings, timestamps or stored reports',async()=>{
  const p=make('data_quality')
  assert.deepEqual(p.scopes,allScopes)
  const request=async url=>{
    switch(kind(url)){
      case 'sleep':return Response.json({dataPoints:[sleep,sleep]})
      case 'daily-oxygen-saturation':return Response.json({})
      case 'oxygen-saturation':return Response.json({dataPoints:[{oxygenSaturation:{
        percentage:97.123,sampleTime:{physicalTime:interval.startTime,utcOffset:'0s'}}}]})
      case 'swim-lengths-data':return Response.json({dataPoints:[lap]})
      case 'exercise':return Response.json({dataPoints:[{exercise:{interval,exerciseType:'WALKING',metricsSummary:{heartRateZoneDurations:{lightTime:'120s'}}}}]})
      case 'floors':return new Response('private',{status:403})
      default:return Response.json({})
    }
  }
  const signal=new AbortController().signal
  const call=async(name,args)=>dispatch({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},
    async q=>report(q,await readHealth(q,'',request)),signal,false,true,'UTC')
  const name='google_wearable_data_quality'
  const reply=await call(name,{days:2,endDate:'2026-03-01'})
  const output=reply.result.content[0].text
  assert.equal(reply.result.isError,false)
  for(const k of Object.values(groups).flat())assert.ok(output.includes('\n'+k+' • '))
  for(const pattern of [/floors • unavailable \(HTTP 403\)/,/no record on 2026-02-28/,/repeated records suppressed/,
    /Oxygen samples without/,/transition times/,/unmatched swim/,/zone totals exceed/])assert.match(output,pattern)
  assert.doesNotMatch(output,/97\.123|WALKING|00:00:00|strokes|private|minutesAsleep|zero latency|\d+ unmatched|\{/)
  for(const args of [{days:15},{detail:'timeline'},{includeSampleTimes:true},{metric:'steps'}])
    assert.equal((await call(name,args)).result.isError,true)
  assert.equal((await call('google_wearable_offline',{report:'data_quality'})).result.isError,true)
  await assert.rejects(readHealth(p,'',async()=>new Response(null,{status:401})),/No successful reads/)
})

test('repeat sensor points across pages are counted once while distinct values remain',async()=>{
  const p=make('recovery')
  const obs=(percentage,physicalTime=interval.startTime,utcOffset='0s')=>({oxygenSaturation:{percentage,sampleTime:{physicalTime,utcOffset}}})
  const rows=await readHealth(p,'',async url=>{
    if(kind(url)!=='oxygen-saturation')return Response.json({})
    if(url.searchParams.has('pageToken'))return Response.json({dataPoints:[obs(96,'2026-03-01T00:00:00.000Z','0.000s'),obs(94)]})
    return Response.json({dataPoints:[obs(96)],nextPageToken:'more'})
  })
  const o=rows.find(x=>x.kind==='oxygen-saturation')
  assert.equal(o.duplicates,1)
  assert.equal(o.records[0].percentage.count,2)
  assert.equal(o.records[0].percentage.mean,95)
})

const outputRows=(p,rows)=>report(p,rows).split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line))

test('sleep flags each uncertain zero even for an edited session or an older snapshot',async()=>{
  const p=make('sleep')
  for(const manuallyEdited of [true,false,undefined]){
    const point={sleep:{...sleep.sleep,metadata:{manuallyEdited},summary:{minutesToFallAsleep:'0',minutesAfterWakeUp:'2'}}}
    const rows=await readHealth(p,'',async()=>Response.json({dataPoints:[point]}))
    const [r]=outputRows(p,rows)
    assert.equal(r.minutesAfterWakeUp,2)
    assert.equal(r.minutesToFallAsleep,0)
    assert.deepEqual(r.unconfirmedZeroFields,['minutesToFallAsleep'])
    assert.match(report(make('data_quality'),rows),/transition times/)
  }
  const old={kind:'sleep',records:[{date:p.start,minutesAfterWakeUp:0}]}
  assert.deepEqual(outputRows(p,[old])[0].unconfirmedZeroFields,['minutesAfterWakeUp'])
})

test('recovery separates missing daily oxygen, missing average and failed reads and preserves distinct observations',()=>{
  const p=make('recovery'),date=p.start
  const samples={kind:'oxygen-saturation',records:[{date,percentage:{mean:96,count:2}}]}
  const breathing={kind:'respiratory-rate-sleep-summary',records:[{date,full:{breathsPerMinute:15}},{date,full:{breathsPerMinute:16}}]}
  for(const [daily,status] of [[{records:[]},'missingRecord'],[{records:[{date,lowerBoundPercentage:90}]},'missingAverage'],
    [{error:'HTTP 403'},'unavailable'],[{records:[{date,averagePercentage:95}]},'available']]){
    const rows=[{kind:'daily-oxygen-saturation',...daily},samples,breathing]
    const records=outputRows(p,rows)
    assert.equal(records.find(x=>x.percentage).dailyAverageStatus,status)
    assert.deepEqual(records.filter(x=>x.full).map(x=>x.observationNumber),[1,2])
    assert.doesNotMatch(report(p,rows),/sampleTime/)
    assert.equal(report(p,rows).includes('Samples without a daily SpO2 average'),status.startsWith('missing'))
    const quality=report(make('data_quality'),rows)
    assert.equal(quality.includes('Oxygen samples without'),status.startsWith('missing'))
    assert.match(quality,/Multiple breathing observations.*2026-03-01/)
    assert.doesNotMatch(quality,/breathsPerMinute|percentage|sampleTime/)
  }
})

test('workouts flag each swim length and each zone overrun, leaving source durations intact',()=>{
  const p=make('workouts'),start='2026-03-01T00:00:00+00:00',date=p.start
  const race={date,start,end:'2026-03-01T00:01:59+00:00',exercise:'SWIMMING',zoneSeconds:{light:120}}
  const lengths={kind:'swim-lengths-data',records:[{date,start,end:race.end},{date,start:race.end,end:'2026-03-01T00:02:00+00:00'}]}
  const exercises={kind:'exercise',records:[race,{...race,exercise:'WALKING',zoneSeconds:{light:240}}]}
  const [a,b,one,two]=outputRows(p,[exercises,lengths])
  assert.equal(a.elapsedSeconds,119)
  assert.equal(a.zoneSeconds.light,120)
  assert.equal(a.zoneTimeStatus,'possibleMinuteRounding')
  assert.equal(b.zoneTimeStatus,'exceedsElapsed')
  assert.equal(one.swimWorkoutMatch,'matched')
  assert.equal(two.swimWorkoutMatch,'unmatched')
  assert.equal(outputRows(p,[{kind:'exercise',error:'HTTP 403'},lengths])[0].swimWorkoutMatch,'unavailable')
  assert.doesNotMatch(report(make('data_quality'),[exercises,lengths]),/119|240|WALKING|00:00:00/)
  assert.equal(race.elapsedSeconds,undefined)
})
