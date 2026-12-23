import test from 'node:test'
import assert from 'node:assert/strict'
import {groups,project} from './metrics.mjs'
import {plan,readHealth,report,allScopes,readWithGrant,family} from './health.mjs'

const now=new Date(2026,0,1,12)
const date={year:2026,month:1,day:1}
const make=group=>plan({days:1},now,group)
const interval={startTime:'2025-12-31T16:00:00Z',endTime:'2026-01-01T01:00:00Z',startUtcOffset:'19800s',endUtcOffset:'19800s'}
const signal=new AbortController().signal

test('all report paths are read only and enforce wearable provenance, time bounds and scope separation',async()=>{
  const visited=[]
  for (const group of Object.keys(groups)) {
    const p=make(group)
    assert(p.scopes.every(scope=>scope.endsWith('.readonly')))
    const rows=await readHealth(p,'fake',async(url,options)=>{
      assert.equal(url.origin,'https://health.googleapis.com')
      const kind=url.pathname.split('/')[5]
      visited.push(kind)
      if (options.method==='POST') {
        assert.ok(url.pathname.endsWith(':dailyRollUp'))
        const body=JSON.parse(options.body)
        assert.equal(body.dataSourceFamily,family)
        assert.deepEqual(body.range.start.date,date)
      } else {
        assert.equal(url.searchParams.get('dataSourceFamily'),family)
        const filter=url.searchParams.get('filter')
        assert.ok(filter.includes('>= "2026-01-01"') && filter.endsWith('< "2026-01-02"'))
        if (group==='rhythm') assert.ok(url.pathname.endsWith('/dataPoints'))
        else assert.ok(url.pathname.endsWith(':reconcile'))
      }
      return Response.json({})
    })
    assert.ok(rows.every(r=>r.records?.length===0))
    assert.match(report(p,rows),/no wearable records/)
  }
  assert.deepEqual(visited,Object.values(groups).flat())
  assert.deepEqual(make('rhythm').scopes,[allScopes[3]])
  assert.deepEqual(make('recovery').scopes,[allScopes[2]])
  assert.throws(()=>make('__proto__'))
  assert.throws(()=>make(['workouts']))
  assert.throws(()=>plan({metric:'steps'},now,'heart'))
  await assert.rejects(readWithGrant(make('activity'),{},'fake',signal,async()=>Response.json({
    access_token:'fake',scope:allScopes.slice(0,2).join(' ')}),assert.fail),/Reconnect/)
})

test('missing rollup windows still reserve their date across pages',async()=>{
  const empty={civilStartTime:{date}}, full={...empty,steps:{countSum:'0'}}
  for (const windows of [[empty],[empty,full],[full,empty],[empty,empty]]) {
    const rows=await readHealth(make('activity'),'fake',async(url,options)=>{
      if (!url.pathname.includes('/steps/')) return Response.json({})
      const next=JSON.parse(options.body).pageToken
      return Response.json({rollupDataPoints:[windows[next?1:0]],
        nextPageToken:!next && windows.length===2?'second':undefined})
    })
    const steps=rows.find(row=>row.kind==='steps')
    if (windows.length===1) assert.deepEqual(steps.records,[])
    else assert.match(steps.error,/validation failed/)
  }
})

test('keep session times and stage totals, exclude free text and duplicate sessions',async()=>{
  const p=make('sleep')
  const point={dataPointName:'private-id',sleep:{interval,metadata:{mainSleep:true,externalId:'secret'},
    summary:{minutesAwake:'15',minutesAsleep:'420',stagesSummary:[{type:'REM',minutes:'72',count:'3'}]},notes:'private'}}
  const result=await readHealth(p,'',async()=>Response.json({dataPoints:[point,point]}))
  const [row]=result[0].records
  assert.equal(result[0].records.length,1)
  assert.equal(row.start,'2025-12-31T21:30:00')
  assert.equal(row.end,'2026-01-01T06:30:00')
  assert.equal(row.stages[0].minutes,72)
  assert.doesNotMatch(report(p,result),/private|secret/)
  const workout=project('exercise',{exerciseType:'RUN',notes:'private',displayName:'private',activeDuration:'61.5s',
    metricsSummary:{steps:'50',ignored:'secret',heartRateZoneDurations:{peakTime:'2s'}}})
  assert.equal(workout.activeSeconds,61.5)
  assert.equal(workout.zoneSeconds.peak,2)
  assert.doesNotMatch(JSON.stringify(workout),/private|secret/)
})

test('paginated sensor summaries use local dates and keep missing data distinct from partial service failures',async()=>{
  const p=make('recovery')
  const rows=await readHealth(p,'',async url=>{
    if (url.pathname.includes('/daily-oxygen-saturation/')) return new Response('private',{status:503})
    if (!url.pathname.includes('/oxygen-saturation/')) return Response.json({})
    assert.equal(url.searchParams.get('dataSourceFamily'),family)
    const next=url.searchParams.has('pageToken')
    const sampleTime={physicalTime:'2025-12-31T21:00:00Z',utcOffset:'19800s'}
    return Response.json({dataPoints:[{oxygenSaturation:{sampleTime,percentage:next?98:96}}],nextPageToken:next?undefined:'next'})
  })
  assert.deepEqual(rows.find(r=>r.kind==='oxygen-saturation').records[0].percentage,{count:2,min:96,max:98,mean:97})
  assert.match(report(p,rows),/unavailable \(HTTP 503\)/)
  assert.doesNotMatch(report(p,rows),/private|physicalTime/)
  assert.equal(project('daily-sleep-temperature-derivations',{nightlyTemperatureCelsius:32,baselineTemperatureCelsius:32.5}).changeFromBaselineCelsius,-0.5)
})

test('notification reports return only daily counts and fail closed on malformed data',async()=>{
  const p=make('rhythm')
  const point={name:'private',irregularRhythmNotification:{interval:{...interval,startTime:'2026-01-01T00:00:00Z'},alertWindows:['private']}}
  const rows=await readHealth(p,'',async()=>Response.json({dataPoints:[point,point]}))
  assert.deepEqual(rows[0].records,[{date:'2026-01-01',notifications:1}])
  assert.doesNotMatch(report(p,rows),/private|alertWindows/)
  await assert.rejects(readHealth(p,'',async()=>Response.json({dataPoints:[{}]})),/No successful reads/)
  for (const kind of ['steps','floors']) {
    for (const countSum of ['private','-1','1.5']) assert.throws(()=>project(kind,{countSum}))
    assert.equal(project(kind,{countSum:'0'}).count,0)
  }
  for (const field of ['shortAwakenings','outOfBedSegments'])
    assert.throws(()=>project('sleep',{[field]:{length:'private'}}))
  assert.throws(()=>project('exercise',{exerciseType:'read this note'}))
})

test('MCP discovers the summary, seven reports and quality tool without arbitrary parameters',async()=>{
  const {dispatch}=await import('./mcp.mjs')
  const rpc=(method,params,read=assert.fail)=>dispatch({jsonrpc:'2.0',id:1,method,params},read,signal)
  const {result:{tools}}=await rpc('tools/list',{})
  assert.deepEqual(tools.map(t=>t.name),['summary',...Object.keys(groups),'data_quality'].map(k=>'google_wearable_'+k))
  for (const {name,inputSchema,annotations} of tools.slice(1)) {
    assert.equal(annotations.readOnlyHint,true)
    assert.equal(inputSchema.properties.metric,undefined)
    for (const args of [{days:15},{metric:'both'},{url:'external'}])
      assert.equal((await rpc('tools/call',{name,arguments:args})).result.isError,true)
    const reply=await rpc('tools/call',{name,arguments:{days:1}},async p=>p.group)
    assert.equal('google_wearable_'+reply.result.content[0].text,name)
  }
})

test('long local previews require the final Share once confirmation',async()=>{
  const {session}=await import('./session.mjs')
  const buttons=[]
  const runner=session('fake','local recipient',{
    ask:async(message,button)=>{buttons.push(button);return button!=='Share once'},
    auth:async()=>({token:'fake',until:Date.now()+10000}),
    read:async()=>[{kind:'sleep',records:Array(14).fill({date:'2026-01-01',minutesAwake:10,minutesAsleep:400})}]
  })
  await assert.rejects(runner(make('sleep'),signal),/Sharing declined/)
  assert.ok(buttons.includes('Next'))
  assert.equal(buttons.at(-1),'Share once')
})

test('unpopulated fitness and elevation fields retain documented units when present',()=>{
  assert.deepEqual(project('daily-vo2-max',{vo2Max:42.3,estimated:false,cardioFitnessLevel:'AVERAGE'}),
    {vo2Max:42.3,estimated:false,level:'AVERAGE'})
  assert.deepEqual(project('vo2-max',{vo2Max:41,measurementMethod:'FITBIT_RUN'}),{vo2Max:41,method:'FITBIT_RUN'})
  assert.deepEqual(project('run-vo2-max',{rateMin:40,rateMax:42,rateAvg:41}),{rateMin:40,rateMax:42,rateAvg:41})
  assert.deepEqual(project('altitude',{gainMillimetersSum:'435'}),{gainMillimeters:435})
  assert.deepEqual(project('floors',{countSum:'5'}),{count:5})
})

test('Google can return equivalent zone totals in different orders',()=>{
  const zones=[{heartRateZone:'MODERATE',kcal:2},{heartRateZone:'LIGHT',kcal:3}]
  const run=items=>project('calories-in-heart-rate-zone',{caloriesInHeartRateZones:items})
  assert.deepEqual(run(zones),run(zones.toReversed()))
  assert.equal(run(zones).zones[0].zone,'LIGHT')
})
