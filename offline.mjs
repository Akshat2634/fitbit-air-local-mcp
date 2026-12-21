// Local-only snapshot. No MCP request can trigger a sync or write a file.
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import {readFile,writeFile,rename,unlink} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {allScopes,BridgeError,plan,readDetails,readWithGrant,report} from './health.mjs'
import {desktopClient,keychain} from './session.mjs'
import {groups} from './metrics.mjs'

const location=path=>join(dirname(path),'wearables.sealed')
const derive=(secret,salt)=>hkdfSync('sha256',secret,salt,'fitbit-air/offline/v1',32)
const unavailable=()=>new BridgeError('No usable offline copy for this connection. Sync on your Mac.')

async function save(path,secret,data) {
  const salt=randomBytes(32), iv=randomBytes(12)
  const enc=createCipheriv('aes-256-gcm',derive(secret,salt),iv)
  const body=Buffer.concat([enc.update(JSON.stringify(data),'utf8'),enc.final()])
  const tmp=location(path)+'.'+randomBytes(10).toString('hex')
  try {
    await writeFile(tmp,Buffer.concat([salt,iv,enc.getAuthTag(),body]),{flag:'wx',mode:0o600})
    await rename(tmp,location(path))
  } finally { await unlink(tmp).catch(()=>{}) }
}

export async function loadOffline(path,store=keychain) {
  const {client_id}=await desktopClient(path)
  const secret=await store(client_id,'get')
  try {
    const data=await readFile(location(path))
    const dec=createDecipheriv('aes-256-gcm',derive(secret,data.subarray(0,32)),data.subarray(32,44))
    dec.setAuthTag(data.subarray(44,60))
    const snapshot=JSON.parse(Buffer.concat([dec.update(data.subarray(60)),dec.final()]))
    if (snapshot.client!==client_id || await store(client_id,'get')!==secret) throw unavailable()
    return snapshot
  } catch { throw unavailable() }
}

export async function syncOffline(path,{store=keychain,request=fetch,now=new Date()}={}) {
  const client=await desktopClient(path)
  const secret=await store(client.client_id,'get')
  const args={days:14,includeToday:false}
  const {dates}=plan(args,now)
  const signal=AbortSignal.timeout(180000)
  const data={client:client.client_id,dates,groups:{},samples:[],code:randomBytes(15).toString('base64url')}
  await readWithGrant({group:'sync',scopes:allScopes},client,secret,signal,request,async(_,token)=>{
    for (const group of Object.keys(groups)) {
      const rows=await readDetails(plan(args,now,group),token,request,signal,data.samples)
      if (rows.some(r=>r.error)) throw new BridgeError('Incomplete '+group+' sync. Previous copy preserved.')
      data.groups[group]=rows
    }
  })
  signal.throwIfAborted()
  if (await store(client.client_id,'get')!==secret) throw unavailable()
  data.saved=new Date().toISOString()
  await save(path,secret,data)
  return data
}

export function savedReport(snapshot,group,days) {
  if (!Object.hasOwn(groups,group) || typeof group!=='string' || !Number.isInteger(days) || days<1 || days>14)
    throw new BridgeError('Choose a saved report and 1 to 14 days.')
  const dates=snapshot.dates.slice(-days)
  const rows=snapshot.groups[group].map(({kind,records})=>({kind,records:records.filter(r=>dates.includes(r.date))}))
  return 'OFFLINE COPY • saved '+snapshot.saved+' • dates relative to last sync, not today.\n'+
    report({group,dates,start:dates[0],includeToday:false},rows)
}
