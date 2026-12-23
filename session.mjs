import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomBytes, createHash} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {allScopes,BridgeError,readHealth,report,readWithGrant} from './health.mjs'

const run = promisify(execFile)
const random = () => randomBytes(32).toString('base64url')
const launch = (url,signal) => run('/usr/bin/open',[url.href],{signal})

// Send the preview over stdin so measurements never appear in process arguments.
// The script is fixed. JSON escapes the string and the report contains only
// hard-coded labels, formatted dates and validated numbers.
async function confirm(message,button,signal) {
  const script = 'const app = Application.currentApplication(); app.includeStandardAdditions = true; '+
    'app.displayDialog('+JSON.stringify(message)+', {withTitle:"Fitbit Air Local MCP",buttons:["Cancel",'+
    JSON.stringify(button)+'],defaultButton:"Cancel",cancelButton:"Cancel"}).buttonReturned'
  const result = run('/usr/bin/osascript',['-l','JavaScript','-'],{signal})
  result.child.stdin.on('error',()=>{})
  result.child.stdin.end(script)
  try { return (await result).stdout.trim() === button } catch { return false }
}

export async function authorize(client,scopes,signal,open = launch,request = fetch,offline = false) {
  const {client_id,client_secret} = client
  const state = random(), verifier = random()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const timeout = AbortSignal.any([signal,AbortSignal.timeout(300000)])
  const server = createServer()
  let redirect_uri, code
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening',{signal:timeout})
    const host = '127.0.0.1:'+server.address().port
    redirect_uri = 'http://'+host+'/'
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({client_id,redirect_uri,scope:scopes.join(' '),
      state,code_challenge:challenge,code_challenge_method:'S256',response_type:'code',
      access_type:offline?'offline':'online',prompt:offline?'select_account consent':'select_account'})
    const callback = new Promise((resolve,reject) => {
      server.on('request',(req,res)=>{
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Referrer-Policy','no-referrer')
        res.setHeader('Content-Type','text/plain; charset=utf-8')
        const query = new URLSearchParams(req.url.slice(req.url.indexOf('?')+1))
        if (req.method!=='GET' || req.headers.host!==host || !req.url.startsWith('/?') || query.get('state')!==state)
          return res.writeHead(400).end('Invalid callback.')
        res.end('Return to Fitbit Air Local MCP. You can close this tab.')
        if (query.get('error') || !query.get('code')) reject(new BridgeError('Google access declined.'))
        else resolve(query.get('code'))
      })
      timeout.addEventListener('abort',()=>reject(new BridgeError('Sign-in cancelled or expired.')),{once:true})
    })
    ;[code] = await Promise.all([callback,open(url,timeout)])
  } finally {
    server.close()
    server.closeAllConnections()
  }
  const res = await request('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:timeout,
    body:new URLSearchParams({client_id,client_secret,redirect_uri,code,code_verifier:verifier,grant_type:'authorization_code'})})
  if (!res.ok) throw new BridgeError('OAuth failed. Check your Desktop app client and test user.')
  const data = await res.json()
  if (!data.access_token || !scopes.every(scope=>data.scope?.split(' ').includes(scope)))
    throw new BridgeError('Required read permission missing.')
  const check = await request('https://health.googleapis.com/v4/users/me/identity',{
    redirect:'error',signal:timeout,headers:{Authorization:'Bearer '+data.access_token}})
  if (!check.ok) throw new BridgeError('Google Health profile check failed (HTTP '+check.status+'). Check API access and sign in to Google Health first.')
  await check.body?.cancel()
  if (offline) {
    if (!data.refresh_token) throw new BridgeError('Google did not grant offline access. Run connect again.')
    return {token:data.access_token,refresh:data.refresh_token}
  }
  return {token:data.access_token,until:Date.now()+Math.min(900,Math.max(0,Number(data.expires_in)-60))*1000}
}

export async function desktopClient(path) {
  let client
  try { client = JSON.parse(await readFile(path,'utf8')).installed } catch {}
  if (!/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(client?.client_id) || !client.client_secret)
    throw new BridgeError('Provide a valid Google Desktop OAuth client JSON file.')
  return {client_id:client.client_id,client_secret:client.client_secret}
}

async function login(path,scopes,signal) {
  return authorize(await desktopClient(path),scopes,signal)
}

export function session(path,recipient,{ask=confirm,auth=login,read=readHealth,check=false}={}) {
  let cached, timer
  function forget() { clearTimeout(timer); cached = undefined }
  return async (p,signal) => {
    const metrics = p.group==='data_quality' ? 'all wearable categories, including rhythm, to check data coverage' :
      p.group ? 'the '+p.group+' report' : [p.steps && 'steps (activity permission)',p.sleep && 'sleep'].filter(Boolean).join(' and ')
    const notice = 'Read '+metrics+' from Google Health for '+p.start+' through '+p.dates.at(-1)+'?\n\n'+
      (p.detail==='timelineAndHeartRate'?'Includes sleep segments and overnight heart rate. ':p.detail==='timeline'?'Includes sleep segments. ':'')+
      (p.includeSampleTimes?'Includes respiratory timestamps. ':'')+
      'Google and Fitbit wearables only. The bridge checks profile linkage and prepares a local fitness report. '+
      'No disk cache. The access token stays in memory for up to 15 minutes. '+
      (check ? 'Only connection and record availability will print. Values stay in a local dialog.' :
        recipient ? 'You can review and decline before sharing with '+recipient+'.' : 'The preview will print measurements in your terminal.')+
      '\n\nFitbit Air Local MCP follows Google Health Limited Use restrictions. See the bundled privacy notice.'
    if (!await ask(notice,'Read from Google',signal)) throw new BridgeError('Read cancelled.')
    signal.throwIfAborted()
    const scopeKey = p.scopes.join(' ')
    if (!cached || cached.key!==scopeKey || !(cached.until>Date.now())) {
      forget()
      cached = {...await auth(path,p.scopes,signal),key:scopeKey}
      timer = setTimeout(forget,Math.max(0,cached.until-Date.now())).unref()
    }
    let rows
    try { rows = await read(p,cached.token,fetch,signal) }
    catch (error) { forget(); throw error }
    signal.throwIfAborted()
    const output = report(p,rows)
    if (check) {
      if (!await ask('Compare a completed day with the wearable in Google Health.\n\n'+output,'Done',signal))
        throw new BridgeError('Local check cancelled.')
      return availability(rows)
    }
    if (recipient) {
      const pages=output.match(/[\s\S]{1,540}/g)
      for (const [index,page] of pages.entries()) {
        const last=index===pages.length-1
        const notice=(last?'Share the entire report with ':'Review before sharing with ')+recipient+
          '? It may remain in chat history. Only approve a request you initiated.'+
          (pages.length>1?' Page '+(index+1)+' of '+pages.length:'')+'\n\n'+page
        if (!await ask(notice,last?'Share once':'Next',signal)) throw new BridgeError('Sharing declined.')
      }
    }
    signal.throwIfAborted()
    return output
  }
}

// Use stdin for credential writes. The security CLI's interactive parser
// needs single-line values, so encode the opaque token before sending it.
export async function keychain(id,action,value) {
  const key = ['-s','fitbit-air-local-mcp','-a',id]
  const security = '/usr/bin/security'
  try {
    if (action==='delete') {
      await run(security,['delete-generic-password',...key])
      return
    }
    if (action==='save') {
      const data = Buffer.from(value).toString('base64url')
      if (!/^[a-zA-Z0-9_.-]+$/.test(id) || !data) throw new Error()
      const child = run(security,['-i'])
      child.child.stdin.on('error',()=>{})
      child.child.stdin.end('add-generic-password -U '+key.join(' ')+' -w '+data+'\n')
      await child
    }
    const {stdout} = await run(security,['find-generic-password',...key,'-w'])
    const token = Buffer.from(stdout.trim(),'base64url').toString()
    if (!token || (action==='save' && value!==token)) throw new Error()
    if (action==='get') return token
  } catch {
    throw new BridgeError('Keychain '+action+' failed. Check the login keychain and run connect on your Mac.')
  }
}

export async function connect(path,p,signal,{ask=confirm,auth=authorize,store=keychain,read=readHealth}={}) {
  const client = await desktopClient(path)
  const notice = 'Allow ongoing read access from ChatGPT Codex and Claude Cowork?\n\n'+
    'Read wearable activity, workouts, sleep stages and times, heart rate, HRV, blood oxygen, breathing, skin temperature and irregular rhythm notifications. '+
    'Google grants the broader health measurements category. The bridge excludes unrelated records and GPS routes. '+
    'Each configured client can request any available date range, up to 14 days per call, without another Mac prompt. '+
    'Repeated calls are possible. Only enable this on a trusted Mac.\n\n'+
    'A refresh token stays in macOS Keychain. Run disconnect to remove it. '+
    'Fitbit Air Local MCP follows Google Health Limited Use restrictions. See the privacy notice in README.'
  if (!await ask(notice,'Connect',signal)) throw new BridgeError('Connection cancelled.')
  const {token,refresh} = await auth(client,allScopes,signal,launch,fetch,true)
  const rows = await read(p,token,fetch,signal)
  if (!await ask('Steps and sleep preview. Save access to all wearable metrics for both apps?\n\n'+report(p,rows),'Save access',signal))
    throw new BridgeError('No new access saved.')
  signal.throwIfAborted()
  await store(client.client_id,'save',refresh)
  return 'Keychain connected. '+availability(rows)
}

// Obtain a fresh grant. Never copy a saved Mac credential into the cloud setup.
export async function prepareCloud(path,output,signal,{ask=confirm,auth=authorize}={}) {
  const client=await desktopClient(path)
  const message='Create a private Google Health grant file for the hosted MCP bridge?\n\n'+
    'This grants ongoing read access to activity, sleep, health measurements and irregular rhythm notifications. Anyone with the file can read these categories. '+
    'If deployed, the server will share wearable reports with anyone holding a bridge key. '+
    'Keep the file outside synced folders and remove it after saving it in your hosting provider’s secret store. '+
    'This step signs in to Google and writes a local file only.\n\nDestination: '+output
  if (!await ask(message,'Create grant',signal)) throw new BridgeError('Grant cancelled.')
  const {refresh}=await auth(client,allScopes,signal,launch,fetch,true)
  signal.throwIfAborted()
  await writeFile(output,JSON.stringify({...client,refresh_token:refresh}),{mode:0o600,flag:'wx'})
}

export async function disconnect(path) {
  await keychain((await desktopClient(path)).client_id,'delete')
}

export function paired(path,{request=fetch,store=keychain,read=readHealth}={}) {
  return async (p,signal)=>{
    const client = await desktopClient(path)
    const refresh_token = await store(client.client_id,'get')
    const rows = await readWithGrant(p,client,refresh_token,signal,request,read)
    if (await store(client.client_id,'get')!==refresh_token)
      throw new BridgeError('Connection changed. Run connect again if needed.')
    signal.throwIfAborted()
    return report(p,rows)
  }
}

function availability(rows) {
  const count = ['steps','sleepMinutes'].filter(key=>rows.some(row=>row[key]!=null)).length
  if (!count) return 'Google Health connected. No wearable records for these days.'
  return 'Google Health connected. Wearable records received for '+(count===2?'both metrics.':'one metric.')
}
