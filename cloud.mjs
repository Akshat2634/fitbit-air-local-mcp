import {createServer} from 'node:http'
import {createHash,timingSafeEqual} from 'node:crypto'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {dispatch,current,legacy} from './mcp.mjs'
import {report,readWithGrant} from './health.mjs'

// Single owner. Each client gets its own random key. Only digests reach the server.
// Best-effort per-key rate limit. State is isolate-local, so a distributed
// caller can exceed it; it bounds quota burn from one leaked key, nothing more.
const RATE_LIMIT=60, RATE_WINDOW_MS=60000, rateWindows=new Map()
function rateLimited(digest,now=Date.now()) {
  const id=digest.toString('hex')
  let window=rateWindows.get(id)
  if (!window || now-window.start>=2*RATE_WINDOW_MS) window={start:now,count:0,previous:0}
  else if (now-window.start>=RATE_WINDOW_MS)
    window={start:window.start+RATE_WINDOW_MS,count:0,previous:window.count}
  rateWindows.set(id,window)
  // Weight the previous window by its remaining overlap so a burst cannot
  // double the budget across a window boundary.
  const estimate=window.previous*(1-(now-window.start)/RATE_WINDOW_MS)+window.count
  if (estimate>=RATE_LIMIT) {
    // Seconds until the weighted estimate drops below the limit.
    const decay=window.previous>0 ? (estimate-RATE_LIMIT+1)/window.previous*RATE_WINDOW_MS/1000
      : (window.start+RATE_WINDOW_MS-now)/1000
    return Math.max(1,Math.ceil(decay))
  }
  window.count++
  return 0
}
export function cloudServer(env,request=fetch) {
  return createServer({requestTimeout:15000,maxHeaderSize:16384},cloudHandler(env,request))
}

// A bindings-only update can reuse a Worker isolate. Read secrets per request.
export function workerHandler(env,request=fetch) {
  return async(req,res)=>{
    try { await cloudHandler(env,(url,init)=>request(url,{...init,redirect:'manual'}))(req,res) }
    catch { res.writeHead(503,{'Cache-Control':'no-store'}).end() }
  }
}

function cloudHandler(env,request) {
  let grant
  try { grant=JSON.parse(env.CLOUD_GRANT) } catch {}
  const hashes=env.MCP_KEY_HASHES?.split(':')
  if (!hashes?.length || !hashes.every(h=>/^[0-9a-f]{64}$/.test(h)) ||
      !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(grant?.client_id) ||
      ![grant?.client_secret,grant?.refresh_token].every(x=>typeof x==='string' && x.length))
    throw new Error('Missing or invalid hosted bridge secrets or key hashes.')
  const {client_id,client_secret,refresh_token}=grant
  const keys=hashes.map(h=>Buffer.from(h,'hex'))
  const read=async(p,signal)=>report(p,await readWithGrant(p,{client_id,client_secret},refresh_token,signal,request))

  return async(req,res)=>{
    const headers=req.headers
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    const send=(status,body)=>{
      if (res.destroyed) return
      if (body) res.setHeader('Content-Type','application/json')
      res.writeHead(status).end(body && JSON.stringify(body))
    }
    const fail=(code,message,data)=>send(400,{jsonrpc:'2.0',id:null,error:{code,message,data}})
    if (req.url!=='/mcp') return send(404)
    if (headers.origin!==undefined) return send(403)
    const key=/^Bearer ([a-f0-9]{64})$/i.exec(headers.authorization)?.[1]
    const digest=key && createHash('sha256').update(key).digest()
    if (!digest || !keys.some(h=>timingSafeEqual(h,digest))) {
      res.setHeader('WWW-Authenticate','Bearer realm="fitbit-air"')
      return send(401)
    }
    if (req.method!=='POST') {
      res.setHeader('Allow','POST')
      return send(405)
    }
    if (headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json') return send(415)
    if (Number(headers['content-length'])>16384) return send(413)
    const controller=new AbortController()
    res.once('close',()=>controller.abort())
    try {
      const chunks=[]
      let size=0
      for await (const chunk of req) {
        size+=chunk.length
        if (size>16384) return send(413)
        chunks.push(chunk)
      }
      let msg
      try { msg=JSON.parse(Buffer.concat(chunks).toString()) }
      catch { return fail(-32700,'Parse error') }
      const version=headers['mcp-protocol-version']
      const meta=msg?.params?._meta?.['io.modelcontextprotocol/protocolVersion']
      if (version!==undefined && version!==current && !legacy.includes(version))
        return fail(-32022,'Unsupported protocol version',{supported:[current,...legacy],requested:version})
      if ((version===current || meta!==undefined) && (version!==meta ||
          (version===current && (headers['mcp-method']!==msg?.method ||
          (msg?.method==='tools/call' && headers['mcp-name']!==msg?.params?.name)))))
        return fail(-32020,'Header mismatch')
      // Tool calls are the only requests that can reach Google, so only
      // they consume the budget; protocol errors above stay diagnostic.
      if (msg?.method==='tools/call') {
        const retryAfter=rateLimited(digest)
        if (retryAfter) {
          res.setHeader('Retry-After',String(retryAfter))
          return send(429)
        }
      }
      const reply=await dispatch(msg,read,controller.signal,false,undefined,env.TZ)
      if (controller.signal.aborted) return
      if (!reply) return send(202)
      if (reply.error?.code===-32600) return send(400,reply)
      if (version===current && reply.error?.code===-32601) return send(404,reply)
      send(200,reply)
    } catch { send(500) }
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (!process.env.TZ) throw new Error('Set TZ to your IANA time zone.')
  new Intl.DateTimeFormat('en',{timeZone:process.env.TZ})
  cloudServer(process.env).listen(Number(process.env.PORT || 8080),process.env.K_SERVICE?'0.0.0.0':'127.0.0.1')
}
