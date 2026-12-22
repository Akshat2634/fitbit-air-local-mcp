import {env} from 'cloudflare:workers'
import {httpServerHandler} from 'cloudflare:node'
import {createServer} from 'node:http'
import {workerHandler} from './cloud.mjs'

createServer(workerHandler(env)).listen(8080)
const http = httpServerHandler({port:8080})
export default {
  fetch(request,bindings,ctx) {
    if (new URL(request.url).protocol !== 'https:') return new Response(null,{status:403})
    return http.fetch(request,bindings,ctx)
  }
}
