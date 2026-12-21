import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomBytes, createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {BridgeError,readHealth,report} from './health.mjs'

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

export async function authorize(client,scopes,signal,open = launch,request = fetch) {
  const {client_id,client_secret} = client
  const state = random(), verifier = random()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const timeout = AbortSignal.any([signal,AbortSignal.timeout(180000)])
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
      access_type:'online',prompt:'select_account'})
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
  if (!check.ok) throw new BridgeError('Google Health profile check failed. Check API access and sign in to Google Health first.')
  await check.body?.cancel()
  return {token:data.access_token,until:Date.now()+Math.min(900,Math.max(0,Number(data.expires_in)-60))*1000}
}

async function login(path,scopes,signal) {
  let client
  try { client = JSON.parse(await readFile(path,'utf8')).installed } catch {}
  if (!client?.client_id?.endsWith('.apps.googleusercontent.com') || !client.client_secret)
    throw new BridgeError('Provide a valid Google Desktop OAuth client JSON file.')
  return authorize(client,scopes,signal)
}

export function session(path,recipient,{ask=confirm,auth=login,read=readHealth,check=false}={}) {
  let cached, timer
  function forget() { clearTimeout(timer); cached = undefined }
  return async (p,signal) => {
    const metrics = [p.steps && 'steps (activity permission)',p.sleep && 'sleep'].filter(Boolean).join(' and ')
    const notice = 'Read '+metrics+' from Google Health for '+p.start+' through '+p.dates.at(-1)+'?\n\n'+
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
      const count = ['steps','sleepMinutes'].filter(key=>rows.some(row=>row[key]!=null)).length
      if (!count) return 'Google Health connected. No wearable records for these days.'
      return 'Google Health connected. Wearable records received for '+(count===2?'both metrics.':'one metric.')
    }
    if (recipient) {
      const notice = 'Send this report to '+recipient+' through the calling app? It may remain in chat history. '+
        'Only approve if you initiated this request there.\n\n'+output
      if (!await ask(notice,'Share once',signal)) throw new BridgeError('Sharing declined.')
    }
    signal.throwIfAborted()
    return output
  }
}
