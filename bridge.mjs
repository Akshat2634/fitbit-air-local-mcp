import {createInterface} from 'node:readline'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {BridgeError,plan,demoReport} from './health.mjs'
import {session} from './session.mjs'

const script = fileURLToPath(import.meta.url)
const info = {name:'fitbit-air-local-mcp',version:'0.1.0'}
const legacy = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05']
const current = '2026-07-28'
const capabilities = {tools:{}}
const tool = {
  name:'google_wearable_summary',
  description:'On explicit request, fetch daily steps and/or sleep minutes from Google Health for Google and Fitbit wearables. Includes naps. Other Google wearables may contribute. Never merge with Apple Health. Ask before retrying.',
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
  inputSchema:{type:'object',additionalProperties:false,properties:{
    metric:{type:'string',enum:['steps','sleep','both'],default:'both'},
    days:{type:'integer',minimum:1,maximum:14,default:7},
    includeToday:{type:'boolean',default:true,description:'False ends the report yesterday on the Mac calendar.'}
  }}
}
const safe = e => e instanceof BridgeError ? e.message : 'Request failed. Check sign-in, local permissions and network access.'
const respond = msg => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')

function serve(read,demo) {
  const input = createInterface({input:process.stdin,crlfDelay:Infinity})
  let active
  input.on('close',()=>active?.controller.abort())
  input.on('line',async line=>{
    let req
    try { req = JSON.parse(line) } catch { return respond({id:null,error:{code:-32700,message:'Parse error'}}) }
    const {id,method,params={}} = req ?? {}
    const error = (code,message,data) => respond({id:id ?? null,error:{code,message,data}})
    if (req?.jsonrpc!=='2.0' || typeof method!=='string' || !params || typeof params!=='object')
      return error(-32600,'Invalid request')
    if (id===undefined) {
      if (method==='notifications/cancelled' && active?.id===params.requestId) active?.controller.abort()
      return
    }
    const version = params._meta?.['io.modelcontextprotocol/protocolVersion']
    if (version && version!==current && !legacy.includes(version))
      return error(-32022,'Unsupported protocol version',{supported:[current,...legacy],requested:version})
    const ok = result=>respond({id,result})
    const complete = result=>ok(version===current ? {resultType:'complete',...result}:result)
    if (method==='initialize') return ok({serverInfo:info,capabilities,
      protocolVersion:legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]})
    if (method==='server/discover') return ok({resultType:'complete',capabilities,supportedVersions:[current],
      _meta:{'io.modelcontextprotocol/serverInfo':info}})
    if (method==='ping') return ok({})
    if (method==='tools/list') return complete({tools:[demo ?
      {...tool,description:'Synthetic example only. No access to personal data.',annotations:{readOnlyHint:true,openWorldHint:false}}:tool]})
    if (method!=='tools/call') return error(-32601,'Method not found')
    if (params.name!==tool.name) return error(-32602,'Unknown tool')
    const result = (text,isError=false)=>complete({content:[{type:'text',text}],isError})
    let query
    try { query = plan(params.arguments) }
    catch (e) { return result(safe(e),true) }
    if (active) return result('Another request is awaiting approval.',true)
    const controller = new AbortController()
    active = {id,controller}
    try {
      const value = await read(query,controller.signal)
      if (!controller.signal.aborted) result(value)
    } catch(e) {
      if (!controller.signal.aborted) result(safe(e),true)
    } finally { active = undefined }
  })
}

const clients = new Map([['openai','OpenAI (ChatGPT Desktop / Codex)'],['claude','Anthropic (Claude Desktop)']])
function config(path) {
  const args = name => [script,'mcp',...(path ? [name,resolve(path)] : ['demo'])]
  const str = JSON.stringify
  console.log('# Local Codex host • merge into config.toml\n[mcp_servers.fitbit_air_local_mcp]\ncommand = '+str(process.execPath)+
    '\nargs = '+str(args('openai'))+'\ntool_timeout_sec = 240\ndefault_tools_approval_mode = "prompt"')
  console.log('\nClaude Desktop • merge the server into mcpServers\n'+str({
    mcpServers:{fitbit_air_local_mcp:{command:process.execPath,args:args('claude')}}},null,2))
}

const [mode,option,file,days] = process.argv.slice(2)
try {
  if (mode==='demo') console.log(demoReport(plan()))
  else if (mode==='config') config(option)
  else if (mode==='check' && option) {
    const check = session(resolve(option),null,{check:true})
    console.log(await check(plan({days:7}),new AbortController().signal))
  } else if (mode==='preview' && option) {
    const p = plan({metric:file,days:days===undefined?7:Number(days)})
    console.log(await session(resolve(option),null)(p,new AbortController().signal))
  } else if (mode==='mcp' && option==='demo') serve(demoReport,true)
  else if (mode==='mcp' && clients.has(option) && file) serve(session(resolve(file),clients.get(option)),false)
  else {
    console.error('Use node bridge.mjs demo | config [CLIENT.json] | check CLIENT.json | preview CLIENT.json [steps|sleep|both] [days] | mcp demo | mcp openai|claude CLIENT.json')
    process.exitCode=2
  }
} catch(e) { console.error(safe(e)); process.exitCode=1 }
