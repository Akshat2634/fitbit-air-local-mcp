import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,readFile,stat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {allScopes} from './health.mjs'
import {dispatch} from './mcp.mjs'
import {syncOffline,loadOffline,savedReport} from './offline.mjs'

test('offline copy is encrypted, connection-bound and replaced only after a complete sync',async t=>{
  const dir=await mkdtemp(tmpdir()+'/air-test-')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=dir+'/client.json',cache=dir+'/wearables.sealed'
  await writeFile(file,JSON.stringify({installed:{client_id:'fake.apps.googleusercontent.com',client_secret:'fake'}}))
  const store=async()=> 'example-token'
  const now=new Date(2026,0,16,12)
  const request=async(url,options)=>{
    if (url==='https://oauth2.googleapis.com/token') return Response.json({access_token:'fake',scope:allScopes.join(' ')})
    if (url.pathname.includes('/steps/')) {
      assert.equal(JSON.parse(options.body).dataSourceFamily,'users/me/dataSourceFamilies/google-wearables')
      return Response.json({rollupDataPoints:[2,15].map(day=>({civilStartTime:{date:{year:2026,month:1,day}},steps:{countSum:day*111}}))})
    }
    if (url.pathname.includes('/oxygen-saturation/')) return Response.json({dataPoints:[{oxygenSaturation:{
      percentage:97,sampleTime:{physicalTime:'2026-01-15T12:00:00Z',utcOffset:'0s'}}}]})
    return Response.json({})
  }
  await assert.rejects(loadOffline(file,store),/No usable/)
  const snapshot=await syncOffline(file,{store,request,now})
  assert.equal(snapshot.samples[0].percentage,97)
  const bytes=await readFile(cache)
  assert.equal((await stat(cache)).mode&0o777,0o600)
  assert.ok(!bytes.includes('2026-01') && !bytes.includes(snapshot.code))
  assert.deepEqual(await loadOffline(file,store),JSON.parse(JSON.stringify(snapshot)))
  const report=savedReport(snapshot,'activity',1)
  assert.match(report,/OFFLINE COPY/)
  assert.match(report,/1665/)
  assert.doesNotMatch(report,/2026-01-02|percentage|example-token/)
  await assert.rejects(loadOffline(file,async()=>'other-user'),/No usable/)
  await assert.rejects(syncOffline(file,{store,now,request:(u,o)=>u.pathname?.includes('/distance/')?
    new Response(null,{status:503}):request(u,o)}),/Incomplete/)
  assert.deepEqual(await readFile(cache),bytes)
  bytes[65]^=1
  await writeFile(cache,bytes)
  await assert.rejects(loadOffline(file,store),/No usable/)
})

test('only paired local MCP hosts expose a bounded offline reader',async()=>{
  const rpc=(method,params,paired,read=assert.fail)=>dispatch({jsonrpc:'2.0',id:1,method,params},read,new AbortController().signal,false,paired)
  const name='google_wearable_offline'
  assert.equal((await rpc('tools/list',{},true)).result.tools.at(-1).name,name)
  assert.equal((await rpc('tools/call',{name},false)).error.code,-32602)
  for (const args of [{},{report:'rhythm',days:15},{report:'sync'},{report:'heart',path:'other'}])
    assert.equal((await rpc('tools/call',{name,arguments:args},true)).result.isError,true)
  const out=await rpc('tools/call',{name,arguments:{report:'heart'}},true,q=>q.saved+' '+q.days)
  assert.equal(out.result.content[0].text,'heart 7')
})

import {dashboard} from './desk.mjs'

test('daily summaries retain zero, require complete totals and omit sensitive fields',()=>{
  const date='2026-01-02',other='2026-01-03'
  const {rows}=dashboard({dates:[date,other],code:'private',groups:{test:[
    {kind:'steps',records:[{date,count:0}]},
    {kind:'distance',records:[{date,millimeters:1250000}]},
    {kind:'sleep',records:[{date,minutesAsleep:351,stages:[{type:'DEEP',minutes:80}]},{date,minutesAsleep:20}]},
    {kind:'exercise',records:[{date,activeSeconds:150},{date,activeSeconds:60}]},
    {kind:'daily-sleep-temperature-derivations',records:[{date,changeFromBaselineCelsius:-0.2}]}
  ]}})
  assert.deepEqual(rows,[{date,values:{Steps:0,Distance:1.25,Sleep:371,'Workout minutes':3.5,
    'Skin temperature change':-0.2}},{date:other,values:{}}])
})
