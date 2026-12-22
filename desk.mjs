import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {unlink} from 'node:fs/promises'
import {loadOffline,savedReport,syncOffline} from './offline.mjs'

import {dashboard} from './health.mjs'
export {dashboard}

const root=dirname(fileURLToPath(import.meta.url))
const client=join(root,'client.json')
async function phone(data) {
  const out=join(root,'Fitbit Air.pdf')
  await new Promise((resolve,reject)=>{
    const child=execFile('/usr/bin/python3',['-B',join(root,'phone.py'),out],{timeout:30000},err=>err?reject(err):resolve())
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify({...dashboard(data),code:data.code}))
  })
  return {code:data.code}
}
async function run(action) {
  if (action==='forget') {
    for (const name of ['wearables.sealed','Fitbit Air.pdf'])
      await unlink(join(root,name)).catch(e=>{if(e.code!=='ENOENT') throw e})
    return {}
  }
  const data=action==='sync'?await syncOffline(client):await loadOffline(client)
  if (action==='phone') return phone(data)
  const reports=Object.fromEntries(Object.keys(data.groups).map(g=>[g,savedReport(data,g,14)]))
  return {...dashboard(data),reports}
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if (process.stdout.isTTY || !['view','sync','phone','forget'].includes(process.argv[2])) process.exitCode=2
  else try {process.stdout.write(JSON.stringify(await run(process.argv[2])))} catch {process.exitCode=1}
}
