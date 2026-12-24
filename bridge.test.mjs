import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {plan,family,readHealth,report} from './health.mjs'
import {authorize,session,connect,paired,prepareCloud} from './session.mjs'

const now = new Date(2026,0,1,0,15)
const p = plan({days:3},now)
const signal = new AbortController().signal
const json = value => Response.json(value)
const sleep = (id,endTime,endUtcOffset,minutesAsleep) => ({
  dataPointName:id,sleep:{interval:{endTime,endUtcOffset},summary:{minutesAsleep},stages:['private']}
})

test('dates and permission boundaries',()=>{
  assert.deepEqual(p.dates,['2025-12-30','2025-12-31','2026-01-01'])
  assert.equal(plan({includeToday:false},now).dates.at(-1),'2025-12-31')
  for (const args of [{days:15},{days:0},{days:2.5},{metric:'raw'},{includeToday:1},{url:'evil'},{dataSourceFamily:'all-sources'},null])
    assert.throws(()=>plan(args))
  assert.deepEqual(plan({metric:'sleep'}).scopes,['https://www.googleapis.com/auth/googlehealth.sleep.readonly'])
  assert.deepEqual(plan({metric:'steps'}).scopes,['https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly'])
})

test('per-request timeZone overrides the configured calendar for travel',()=>{
  const instant=new Date('2026-12-21T19:00:00Z')
  assert.equal(plan({days:1,includeToday:false},instant,'sleep','Asia/Kolkata').start,'2026-12-21')
  assert.equal(plan({days:1,includeToday:false,timeZone:'America/Los_Angeles'},instant,'sleep','Asia/Kolkata').start,'2026-12-20')
  assert.equal(plan({days:1,timeZone:'UTC'},instant).dates.at(-1),'2026-12-21')
  for (const timeZone of ['Mars/Olympus','',42,null])
    assert.throws(()=>plan({days:1,timeZone},instant),/IANA timeZone/)
})

test('read API, pagination, no mixing, null vs zero, travel, naps and duplicate records',async()=>{
  let calls = 0
  const main = sleep('private-name','2025-12-31T22:20:00Z','19800s','409')
  const rows = await readHealth(p,'fake',async(url,options)=>{
    calls++
    assert.equal(url.origin,'https://health.googleapis.com')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Authorization,'Bearer fake')
    if (options.method==='POST') {
      assert.equal(url.pathname,'/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp')
      const body = JSON.parse(options.body)
      assert.equal(body.dataSourceFamily,'users/me/dataSourceFamilies/google-wearables')
      assert.equal(body.windowSizeDays,1)
      assert.deepEqual(body.range.end.date,{year:2026,month:1,day:2})
      if (body.pageToken==='next') return json({rollupDataPoints:[
        {civilStartTime:{date:{year:2026,month:1,day:1}},steps:{countSum:'100'}}]})
      return json({rollupDataPoints:[
        {civilStartTime:{date:{year:2025,month:12,day:30}},steps:{countSum:'0'}},
        {civilStartTime:{date:{year:2025,month:12,day:31}}}],nextPageToken:'next'})
    }
    assert.equal(url.pathname,'/v4/users/me/dataTypes/sleep/dataPoints:reconcile')
    assert.equal(url.searchParams.get('dataSourceFamily'),family)
    assert.equal(url.searchParams.get('filter'),'sleep.interval.civil_end_time >= "2025-12-30" AND sleep.interval.civil_end_time < "2026-01-02"')
    if (url.searchParams.has('pageToken')) return json({dataPoints:[main,sleep('nap','2026-01-01T09:20:00Z','19800s','21')]})
    return json({dataPoints:[main,sleep('old','2026-01-01T01:00:00Z','-14400s','362')],nextPageToken:'x'})
  })
  assert.equal(calls,4)
  assert.deepEqual(rows.map(r=>[r.steps,r.sleepMinutes]),[[0,null],[null,362],[100,430]])
  assert.doesNotMatch(report(p,rows),/private|fake|nap-id|19800/)
})

test('empty data stays unknown, missing permission or malformed record fails closed',async()=>{
  const only = plan({days:1,metric:'sleep'},now)
  assert.deepEqual(await readHealth(only,'',async()=>json({})),[{date:'2026-01-01',sleepMinutes:null}])
  await assert.rejects(readHealth(only,'',async()=>new Response('secret',{status:403})),/HTTP 403/)
  for (const value of [sleep('x','2026-01-01T10:00:00Z','0s','private'),sleep('x','2026-01-01T10:00:00Z',undefined,12)])
    await assert.rejects(readHealth(only,'',async()=>json({dataPoints:[value]})),/Unexpected/)
})

test('no reads without consent, preview exact report and suppress refusals',async()=>{
  let approvals = [false,true,false,true,true]
  const notices = []
  let logins = 0, reads = 0
  const run = session('mock','Anthropic',{
    ask:async message=>{ notices.push(message);return approvals.shift() },
    auth:async()=>{ logins++; return {token:'private',until:Date.now()+90000} },
    read:async()=>{ reads++; return [{date:'2026-01-01',steps:123,sleepMinutes:431}] }
  })
  await assert.rejects(run(p,signal),/Read cancelled/)
  assert.equal(logins+reads,0)
  await assert.rejects(run(p,signal),/Sharing declined/)
  const value = await run(p,signal)
  assert.equal(logins,1)
  assert.equal(reads,2)
  assert.ok(notices.at(-1).endsWith(value))
  assert.doesNotMatch(value,/private|Anthropic/)
})

test('browser callback binds to loopback, rejects wrong state and checks PKCE, scope and linkage without contacting Google',async()=>{
  let challenge, checked = false, offline = false
  const open = async url=>{
    const q = url.searchParams
    assert.equal(url.origin,'https://accounts.google.com')
    assert.equal(q.get('access_type'),offline?'offline':'online')
    assert.equal(q.get('prompt'),offline?'select_account consent':'select_account')
    assert.equal(q.get('scope'),p.scopes.join(' '))
    assert.equal(q.get('code_challenge_method'),'S256')
    challenge = q.get('code_challenge')
    const back = new URL(q.get('redirect_uri'))
    assert.equal(back.hostname,'127.0.0.1')
    back.search = '?state=bad&code=bad'
    assert.equal((await fetch(back)).status,400)
    back.searchParams.set('state',q.get('state'))
    back.searchParams.set('code','testcode')
    assert.equal((await fetch(back)).status,200)
  }
  const mock = async(url,options)=>{
    if (url==='https://oauth2.googleapis.com/token') {
      assert.equal(options.body.get('code'),'testcode')
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),challenge)
      return json({access_token:'temporary',expires_in:3600,scope:p.scopes.join(' '),refresh_token:'fake-refresh'})
    }
    assert.equal(url,'https://health.googleapis.com/v4/users/me/identity')
    checked=true
    return json({healthUserId:'private'})
  }
  const result = await authorize({client_id:'fake',client_secret:'mock'},p.scopes,signal,open,mock)
  assert.equal(result.token,'temporary')
  assert.equal(checked,true)
  assert.ok(result.until<=Date.now()+900000)
  assert.deepEqual(Object.keys(result),['token','until'])
  offline=true
  checked=false
  const saved = await authorize({client_id:'fake',client_secret:'mock'},p.scopes,signal,open,mock,true)
  assert.deepEqual(saved,{token:'temporary',refresh:'fake-refresh'})
  assert.equal(checked,true)
})

test('stdio protocol discovery, legacy handshake, tool list, call and argument blocking',()=>{
  const meta = {'io.modelcontextprotocol/protocolVersion':'2026-07-28'}
  const requests = [
    ['initialize',{protocolVersion:'2025-06-18'}],['server/discover',{_meta:meta}],['tools/list',{}],
    ['tools/call',{name:'google_wearable_summary',arguments:{metric:'steps',days:1},_meta:meta}],
    ['tools/call',{name:'google_wearable_summary',arguments:{days:100}}],
    ['tools/call',{name:'write'}],['tools/list',{_meta:meta}]
  ]
  const input = requests.map(([method,params],id)=>JSON.stringify({id,method,params,jsonrpc:'2.0'})).join('\n')+'\n'
  const r = spawnSync(process.execPath,['bridge.mjs','mcp','demo'],{input,encoding:'utf8',cwd:new URL('.',import.meta.url)})
  assert.equal(r.status,0,r.stderr)
  const out = r.stdout.trim().split('\n').map(x=>JSON.parse(x)).sort((a,b)=>a.id-b.id)
  assert.equal(out[0].result.protocolVersion,'2025-06-18')
  assert.equal(out[1].result.supportedVersions[0],'2026-07-28')
  assert.equal(out[2].result.tools.length,9)
  assert.equal(out[3].result.resultType,'complete')
  assert.match(out[3].result.content[0].text,/SYNTHETIC/)
  assert.doesNotMatch(out[3].result.content[0].text,/Sleep/)
  assert.match(out[4].result.content[0].text,/Choose/)
  assert.equal(out[5].error.code,-32602)
  for (const i of [1,6]) {
    assert.equal(out[i].result.cacheScope,'private')
    assert.equal(out[i].result.ttlMs,60000)
  }
  assert.equal(out[2].result.ttlMs,undefined)
  assert.equal(out[3].result.ttlMs,undefined)
})

test('MCP cancellation during a read suppresses the share prompt and output',async()=>{
  const ctl = new AbortController()
  let prompts = 0
  const run = session('mock','OpenAI',{
    ask:async()=>{ prompts++;return true },
    auth:async()=>({token:'temp',until:Date.now()+30000}),
    read:async()=>{ ctl.abort();return [] }
  })
  await assert.rejects(run(p,ctl.signal),{name:'AbortError'})
  assert.equal(prompts,1)
})

test('single-metric query requests only steps and never falls back on error',async()=>{
  const only = plan({days:1,metric:'steps'},now)
  let count=0
  const request=async(url,options)=>{
    count++
    assert.equal(JSON.parse(options.body).dataSourceFamily,family)
    assert.equal(url.pathname,'/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp')
    return new Response('sensitive failure details',{status:400})
  }
  await assert.rejects(readHealth(only,'fake',request),e=>e.message.includes('HTTP 400') && !e.message.includes('sensitive'))
  assert.equal(count,1)
})

test('invalid civil dates and timestamps cannot roll into the requested day',async()=>{
  const day = new Date(2026,2,1)
  const steps = plan({metric:'steps',days:1},day)
  const invalid = {civilStartTime:{date:{year:2026,month:2,day:29}},steps:{countSum:'1234'}}
  await assert.rejects(readHealth(steps,'',async()=>json({rollupDataPoints:[invalid]})),/Unexpected/)
  const night = plan({metric:'sleep',days:1},day)
  for (const end of ['2026-02-29T10:00:00Z','2026-03-01','2026-03-01T10:00:00','2026-02-28T24:00:00Z']) {
    const dataPoints = [sleep('bad',end,'0s',123)]
    await assert.rejects(readHealth(night,'',async()=>json({dataPoints})),/Unexpected/)
  }
})

test('live check returns only status and keeps the report in the local dialog',async()=>{
  const notices = []
  const options = {
    ask:async message=>{ notices.push(message); return true },
    auth:async()=>({token:'private',until:Date.now()+10000}),
    read:async()=>[{date:'2026-01-01',steps:1234,sleepMinutes:412}],
    check:true
  }
  const run = session('mock',null,options)
  assert.equal(await run(p,signal),'Google Health connected. Wearable records received for both metrics.')
  assert.match(notices.at(-1),/1234.*412/)
  const empty = session('mock',null,{...options,read:async()=>[{date:'2026-01-01',steps:null,sleepMinutes:null}]})
  assert.equal(await empty(p,signal),'Google Health connected. No wearable records for these days.')
  const partial = session('mock',null,{...options,read:async()=>[{date:'2026-01-01',steps:0,sleepMinutes:null}]})
  assert.equal(await partial(p,signal),'Google Health connected. Wearable records received for one metric.')
})

test('paired mode requires separate consent, renews access and keeps tokens out of reports',async t=>{
  const {mkdtemp,rm,writeFile} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const dir = await mkdtemp(tmpdir()+'/fitbit-test-')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path = dir+'/client.json'
  const client = {client_id:'example.apps.googleusercontent.com',client_secret:'fake-client-value'}
  await writeFile(path,JSON.stringify({installed:client,ignored:'other'}))
  const rows = [{date:'2026-01-01',steps:6710,sleepMinutes:426}]
  let refresh, decisions=[false,true,false,true,true]
  const options = {
    ask:async()=>decisions.shift(),
    auth:async(c,scopes,sig,open,request,offline)=>{
      assert.deepEqual(c,client)
      assert.deepEqual(scopes,[...p.scopes,'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly','https://www.googleapis.com/auth/googlehealth.irn.readonly'])
      assert.equal(offline,true)
      return {token:'temporary',refresh:'fake-refresh'}
    },
    store:async(id,action,value)=>{
      assert.equal(id,client.client_id)
      if (action==='save') refresh=value
      else return refresh
    },
    read:async()=>rows,
    request:async(url,options)=>{
      assert.equal(url,'https://oauth2.googleapis.com/token')
      assert.equal(options.redirect,'error')
      assert.equal(options.body.get('refresh_token'),'fake-refresh')
      assert.equal(options.body.get('grant_type'),'refresh_token')
      return json({access_token:'temporary',scope:p.scopes.join(' ')})
    }
  }
  await assert.rejects(connect(path,p,signal,options),/cancelled/)
  await assert.rejects(connect(path,p,signal,options),/No new access/)
  assert.equal(refresh,undefined)
  assert.doesNotMatch(await connect(path,p,signal,options),/6710|426|fake-/)
  assert.equal(refresh,'fake-refresh')
  assert.equal(await paired(path,options)(p,signal),report(p,rows))
  assert.equal(refresh,'fake-refresh')
  for (const changed of [undefined,'another-account']) {
    for (const rotated of [false,true]) {
      refresh='fake-refresh'
      const run = paired(path,{...options,request:async(...args)=>{
        refresh=changed
        return rotated ? json({access_token:'temporary',refresh_token:'rotated'}) : options.request(...args)
      }})
      await assert.rejects(run(p,signal),/Run connect|Reconnect Google Health/)
      assert.equal(refresh,changed)
    }
  }
  for (const denied of [new Response('private',{status:400}),json({access_token:'bad',scope:'wrong'})]) {
    const run = paired(path,{...options,request:async()=>denied,read:assert.fail})
    await assert.rejects(run(p,signal),e=>e.message.includes('Reconnect Google Health') && !e.message.includes('private'))
  }
})

test('cloud setup needs explicit consent and a new owner-only file, independent of Keychain',async t=>{
  const {mkdtemp,rm,writeFile,readFile,stat}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const dir=await mkdtemp(tmpdir()+'/fitbit-cloud-test-')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const input=dir+'/client.json',output=dir+'/grant.json'
  const client={client_id:'test.apps.googleusercontent.com',client_secret:'dummy'}
  await writeFile(input,JSON.stringify({installed:client}))
  await assert.rejects(prepareCloud(input,output,signal,{ask:async()=>false,auth:assert.fail}),/cancelled/)
  await assert.rejects(stat(output),{code:'ENOENT'})
  const options={ask:async()=>true,auth:async(c,scopes,sig,open,request,offline)=>{
    assert.equal(offline,true)
    assert.deepEqual(scopes,[...p.scopes,'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly','https://www.googleapis.com/auth/googlehealth.irn.readonly'])
    return {token:'temporary',refresh:'test-value'}
  }}
  await prepareCloud(input,output,signal,options)
  assert.deepEqual(JSON.parse(await readFile(output)),{...client,refresh_token:'test-value'})
  assert.equal((await stat(output)).mode&0o777,0o600)
  await assert.rejects(prepareCloud(input,output,signal,options),{code:'EEXIST'})
})
