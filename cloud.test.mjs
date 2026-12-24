import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createHash,randomBytes} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {createServer} from 'node:http'
import {cloudServer,workerHandler} from './cloud.mjs'
import {current} from './mcp.mjs'

// Rate-limit counters are module-global keyed by digest, so tests sharing
// these keys also share a 60/min tools/call budget within this process.
const keys=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')]
const env={
  CLOUD_GRANT:JSON.stringify({client_id:'fake.apps.googleusercontent.com',client_secret:'dummy',refresh_token:'example'}),
  MCP_KEY_HASHES:keys.map(k=>createHash('sha256').update(k).digest('hex')).join(':')
}
const rpc=(method,params={})=>({jsonrpc:'2.0',method,params,id:1})
const name='google_wearable_summary'
const call=rpc('tools/call',{name,arguments:{days:1,metric:'steps',includeToday:false}})
async function setup(t,request,bindings) {
  const server=bindings ? createServer(workerHandler(bindings,request)) : cloudServer(env,request)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  return (msg=call,headers={},path='/mcp',method='POST')=>fetch('http://127.0.0.1:'+server.address().port+path,{
    method,headers:{authorization:'Bearer '+keys[0],'content-type':'application/json',...headers},
    body:method==='GET'?undefined:typeof msg==='string'?msg:JSON.stringify(msg)
  })
}

test('a warm Worker rejects a revoked key, does not follow redirects and fails closed',async t=>{
  const bindings={...env}
  let calls=0, redirect
  const send=await setup(t,async(url,init)=>{
    calls++
    redirect=init.redirect
    return Response.redirect('https://example.org/')
  },bindings)
  assert.equal((await send(rpc('tools/list'))).status,200)
  bindings.MCP_KEY_HASHES=env.MCP_KEY_HASHES.split(':')[1]
  assert.equal((await send()).status,401)
  const reply=await send(call,{authorization:'Bearer '+keys[1]})
  assert.equal((await reply.json()).result.isError,true)
  assert.equal(redirect,'manual')
  bindings.CLOUD_GRANT=''
  assert.equal((await send()).status,503)
  assert.equal(calls,1)
})

test('per-key rate limit returns 429 with Retry-After and does not affect other keys',async t=>{
  const key=randomBytes(32).toString('hex')
  const server=cloudServer({...env,MCP_KEY_HASHES:[key,keys[1]].map(k=>createHash('sha256').update(k).digest('hex')).join(':')},()=>{throw Error()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const send=k=>fetch('http://127.0.0.1:'+server.address().port+'/mcp',{
    method:'POST',headers:{authorization:'Bearer '+k,'content-type':'application/json'},
    body:JSON.stringify(call)})
  const list=()=>fetch('http://127.0.0.1:'+server.address().port+'/mcp',{
    method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
    body:JSON.stringify(rpc('tools/list'))})
  for (let i=0;i<61;i++) assert.equal((await list()).status,200)
  for (let i=0;i<60;i++) assert.equal((await send(key)).status,200)
  const limited=await send(key)
  assert.equal(limited.status,429)
  assert.ok(Number(limited.headers.get('retry-after'))>=1)
  assert.equal((await send(keys[1])).status,200)
})

test('startup fails closed without valid secrets or bearer digests',()=>{
  for (const bad of [{CLOUD_GRANT:'bad'},{CLOUD_GRANT:'{}'},{MCP_KEY_HASHES:''},{MCP_KEY_HASHES:'a'.repeat(63)}])
    assert.throws(()=>cloudServer({...env,...bad}),/Missing or invalid/)
})

test('HTTP rejects bad credentials, origin, payload and protocol before any Google request',async t=>{
  let calls=0
  const send=await setup(t,()=>{calls++;throw Error()})
  for (const [status,...args] of [
    [401,call,{authorization:''}],[401,call,{authorization:'Bearer '+'1'.repeat(64)}],
    [403,call,{origin:'https://other.example'}],[404,call,{},'/mcp?key=fake'],
    [405,call,{},'/mcp','GET'],[415,call,{'content-type':'text/plain'}],
    [413,'x'.repeat(16385)],[400,'{'],[400,[]],[400,call,{'mcp-protocol-version':'bad'}],
    [400,call,{'mcp-protocol-version':current}]
  ]) {
    const res=await send(...args)
    assert.equal(res.status,status)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.doesNotMatch(await res.text(),/dummy|example|Bearer/)
  }
  const invalid=await send(rpc('tools/call',{name,arguments:{days:15}}))
  assert.equal((await invalid.json()).result.isError,true)
  assert.equal(calls,0)
})

test('stateless HTTP supports two client keys, handshake, notifications, discovery and filtered reads',async t=>{
  let calls=0
  const send=await setup(t,async(url,options)=>{
    calls++
    if (url==='https://oauth2.googleapis.com/token') {
      assert.equal(options.body.get('refresh_token'),'example')
      return Response.json({access_token:'temporary'})
    }
    assert.equal(url.origin,'https://health.googleapis.com')
    assert.equal(options.headers.Authorization,'Bearer temporary')
    const body=JSON.parse(options.body)
    assert.equal(body.dataSourceFamily,'users/me/dataSourceFamilies/google-wearables')
    return Response.json({rollupDataPoints:[{civilStartTime:body.range.start,steps:{countSum:'345'}}]})
  })
  const init=await send(rpc('initialize',{protocolVersion:'2025-11-25'}))
  assert.equal((await init.json()).result.protocolVersion,'2025-11-25')
  assert.equal((await send({jsonrpc:'2.0',method:'notifications/initialized'})).status,202)
  const list=await send(rpc('tools/list'),{authorization:'Bearer '+keys[1]})
  assert.equal((await list.json()).result.tools[0].name,name)
  const headers={'mcp-protocol-version':current,'mcp-method':'server/discover'}
  const _meta={'io.modelcontextprotocol/protocolVersion':current}
  const discover=await send(rpc('server/discover',{_meta}),headers)
  assert.deepEqual((await discover.json()).result.supportedVersions,[current])
  const query=rpc('tools/call',{...call.params,_meta})
  assert.equal((await send(query,headers)).status,400)
  const result=await send(query,{...headers,'mcp-method':'tools/call','mcp-name':name})
  const text=(await result.json()).result.content[0].text
  assert.match(text,/345/)
  assert.doesNotMatch(text,/dummy|temporary|example|Sleep/)
  assert.equal(calls,2)
})

test('Cloud Run calendar follows TZ across the UTC day boundary',()=>{
  for (const [TZ,expected] of [['UTC','2026-12-20'],['Asia/Kolkata','2026-12-21']]) {
    const code="import {plan} from './health.mjs'; console.log(plan({days:1,includeToday:false},new Date('2026-12-21T19:00:00Z')).start)"
    const result=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:new URL('.',import.meta.url),env:{TZ},encoding:'utf8'})
    assert.equal(result.stdout.trim(),expected)
  }
})

test('Worker uses the owner’s local calendar even when the runtime uses UTC',()=>{
  const code="import {plan} from './health.mjs'; console.log(plan({days:1,includeToday:false},new Date('2026-12-21T19:00:00Z'),'sleep','Asia/Kolkata').start)"
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:new URL('.',import.meta.url),env:{TZ:'UTC'},encoding:'utf8'})
  assert.equal(result.stdout.trim(),'2026-12-21')
})

test('hosted detailed reports require a renewed grant and expose no raw samples',async t=>{
  const {allScopes}=await import('./health.mjs')
  let expanded=false, reads=0
  const send=await setup(t,async (url,options)=>{
    if (url==='https://oauth2.googleapis.com/token') return Response.json({
      access_token:'fake',scope:(expanded?allScopes:allScopes.slice(0,2)).join(' ')
    })
    reads++
    assert.equal(options.headers.Authorization,'Bearer fake')
    assert.equal(url.searchParams.get('dataSourceFamily'),'users/me/dataSourceFamilies/google-wearables')
    if (!url.pathname.includes('/daily-respiratory-rate/')) return Response.json({})
    const [year,month,day]=url.searchParams.get('filter').split('"')[1].split('-').map(Number)
    return Response.json({dataPoints:[{dataPointName:'private-id',dailyRespiratoryRate:{
      date:{year,month,day},breathsPerMinute:15,deviceId:'secret-device'
    }}]})
  })
  const query=rpc('tools/call',{name:'google_wearable_recovery',arguments:{days:1}})
  assert.equal((await (await send(query)).json()).result.isError,true)
  assert.equal(reads,0)
  expanded=true
  const reply=(await (await send(query)).json()).result
  assert.equal(reply.isError,false)
  assert.match(reply.content[0].text,/breathsPerMinute":15/)
  assert.doesNotMatch(reply.content[0].text,/private-id|secret-device|unavailable/)
  assert.equal(reads,7)
})
