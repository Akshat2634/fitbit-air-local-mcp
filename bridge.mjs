import {createInterface} from 'node:readline'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {BridgeError,plan,demoReport} from './health.mjs'
import {dispatch,safe} from './mcp.mjs'
import {session,connect,disconnect,paired,prepareCloud} from './session.mjs'

const script = fileURLToPath(import.meta.url)
function serve(read,demo,offline) {
  const input = createInterface({input:process.stdin,crlfDelay:Infinity})
  let active
  input.on('close',()=>active?.controller.abort())
  input.on('line',async line=>{
    let req
    try { req = JSON.parse(line) } catch {
      return process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n')
    }
    if (req?.jsonrpc==='2.0' && req.id===undefined && req.method==='notifications/cancelled' &&
        active && active.id===req.params?.requestId) active.controller.abort()
    const controller = new AbortController()
    const reply = await dispatch(req,async (query,signal)=>{
      if (active) throw new BridgeError('Another request is in progress.')
      active = {id:req.id,controller}
      try { return await (query.saved ? offline(query) : read(query,signal)) } finally { active = undefined }
    },controller.signal,demo,Boolean(offline))
    if (reply && !controller.signal.aborted) process.stdout.write(JSON.stringify(reply)+'\n')
  })
}

const clients = new Map([['openai','OpenAI (ChatGPT Desktop / Codex)'],['claude','Anthropic (Claude Desktop)']])
function config(path,mobile) {
  const args = name => [script,mobile?'paired':'mcp',...(path ? [name,resolve(path)] : ['demo'])]
  const str = JSON.stringify
  console.log('# Local Codex host • merge into config.toml\n[mcp_servers.fitbit_air_local_mcp]\ncommand = '+str(process.execPath)+
    '\nargs = '+str(args('openai'))+'\ntool_timeout_sec = 240\ndefault_tools_approval_mode = "prompt"')
  console.log('\nClaude Desktop • merge the server into mcpServers\n'+str({
    mcpServers:{fitbit_air_local_mcp:{command:process.execPath,args:args('claude')}}},null,2))
}

const [mode,option,file,days] = process.argv.slice(2)
try {
  if (mode==='demo') console.log(demoReport(plan()))
  else if (mode==='config') config(option,Boolean(option && file==='paired'))
  else if (mode==='prepare-cloud' && option && file) {
    await prepareCloud(resolve(option),resolve(file),new AbortController().signal)
    console.log('Created a private local grant file. No upload performed.')
  } else if (mode==='connect' && option) {
    console.log(await connect(resolve(option),plan(),new AbortController().signal))
  } else if (mode==='disconnect' && option) {
    await disconnect(resolve(option))
    console.log('Keychain entry removed. You can also revoke access at https://myaccount.google.com/connections')
  } else if (mode==='paired' && clients.has(option) && file) {
    const {loadOffline,savedReport}=await import('./offline.mjs')
    serve(paired(resolve(file)),false,async q=>savedReport(await loadOffline(resolve(file)),q.saved,q.days))
  }
  else if (mode==='check' && option) {
    const check = session(resolve(option),null,{check:true})
    console.log(await check(plan({days:7}),new AbortController().signal))
  } else if (mode==='preview' && option) {
    const p = plan({metric:file,days:days===undefined?7:Number(days)})
    console.log(await session(resolve(option),null)(p,new AbortController().signal))
  } else if (mode==='mcp' && option==='demo') serve(demoReport,true)
  else if (mode==='mcp' && clients.has(option) && file) serve(session(resolve(file),clients.get(option)),false)
  else {
    console.error('Use node bridge.mjs demo | config [CLIENT.json [paired]] | prepare-cloud CLIENT.json OUTPUT.json | connect|disconnect|check CLIENT.json | preview CLIENT.json [steps|sleep|both] [days] | mcp demo | mcp|paired openai|claude CLIENT.json')
    process.exitCode=2
  }
} catch(e) { console.error(safe(e)); process.exitCode=1 }
