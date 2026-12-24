import {BridgeError,plan} from './health.mjs'
import {descriptions} from './metrics.mjs'

const info = {name:'fitbit-air-local-mcp',version:'0.2.0'}
export const legacy = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05']
export const current = '2026-07-28'
const capabilities = {tools:{}}
const metadataCache = {ttlMs:60000,cacheScope:'private'}
const tool = {
  name:'google_wearable_summary',
  description:'On explicit request, fetch daily steps and/or sleep minutes from Google Health for Google and Fitbit wearables. Includes naps. Other Google wearables may contribute. Never merge with Apple Health. Ask before retrying.',
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},
  inputSchema:{type:'object',additionalProperties:false,properties:{
    metric:{type:'string',enum:['steps','sleep','both'],default:'both'},
    days:{type:'integer',minimum:1,maximum:14,default:7},
    includeToday:{type:'boolean',default:true,description:'False excludes today in the effective time zone (see timeZone).'},
    endDate:{type:'string',format:'date',description:'Optional inclusive YYYY-MM-DD for a historical window. No future dates.'},
    timeZone:{type:'string',description:'Optional IANA time zone for the calendar window, e.g. America/Los_Angeles when travelling. Defaults to the configured zone.'}
  }}
}
const {days,includeToday,endDate,timeZone}=tool.inputSchema.properties
const live={...descriptions,data_quality:'Check coverage, missing dates, failed reads and inconsistencies across all 28 wearable types including rhythm. Returns coverage and warnings only.'}
const reports=new Map(Object.entries(live).map(([group,description])=>[
  'google_wearable_'+group,{group,tool:{
    name:'google_wearable_'+group,
    description:'On explicit request, read Google and Fitbit wearable records. '+description+' Never merge with Apple Health.',
    annotations:tool.annotations,
    inputSchema:{type:'object',additionalProperties:false,properties:{days,includeToday,endDate,timeZone,
      ...(group==='sleep' && {detail:{type:'string',enum:['summary','timeline','timelineAndHeartRate'],default:'summary',
        description:'Explicit requests only. Timeline includes stage and awakening times for up to 7 dates. With heart rate, set days to 1 for the main sleep session.'}}),
      ...(group==='recovery' && {includeSampleTimes:{type:'boolean',default:false,
        description:'Only when asked, include respiratory observation timestamps with offsets.'}})
    }}
  }}
]))
const tools=[tool,...Array.from(reports.values(),r=>r.tool)]
const savedTool={
  name:'google_wearable_offline',
  description:'Read a saved Fitbit report on this Mac only when requested. Days end at the last saved date. Always state the sync date. Never refresh automatically.',
  annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  inputSchema:{type:'object',additionalProperties:false,required:['report'],properties:{
    report:{type:'string',enum:Object.keys(descriptions)},days
  }}
}
export const safe = e => e instanceof BridgeError ? e.message : 'Request failed. Check sign-in, local permissions and network access.'

export async function dispatch(req,read,signal,demo=false,offline,timeZone) {
  const respond = msg => ({jsonrpc:'2.0',...msg})
  const {id,method,params={}} = req ?? {}
  const error = (code,message,data) => respond({id:id ?? null,error:{code,message,data}})
  if (req?.jsonrpc!=='2.0' || typeof method!=='string' || !params || typeof params!=='object' || Array.isArray(params) ||
      (id!==undefined && typeof id!=='string' && !Number.isSafeInteger(id)))
    return {jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}}
  if (id===undefined) return
  const version = params._meta?.['io.modelcontextprotocol/protocolVersion']
  if (version && version!==current && !legacy.includes(version))
    return error(-32022,'Unsupported protocol version',{supported:[current,...legacy],requested:version})
  const ok = result=>respond({id,result})
  const complete = result=>ok(version===current ? {resultType:'complete',...result}:result)
  if (method==='initialize') return ok({serverInfo:info,capabilities,
    protocolVersion:legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]})
  if (method==='server/discover') return ok({resultType:'complete',...metadataCache,capabilities,supportedVersions:[current],
    _meta:{'io.modelcontextprotocol/serverInfo':info}})
  if (method==='ping') return ok({})
  if (method==='tools/list') return complete({...(version===current && metadataCache),tools:demo ?
    tools.map(t=>({...t,description:'Synthetic example only. No personal data.',annotations:{readOnlyHint:true,openWorldHint:false}})):offline?[...tools,savedTool]:tools})
  if (method!=='tools/call') return error(-32601,'Method not found')
  const selected=reports.get(params.name)
  const saved=offline && params.name===savedTool.name
  if (!saved && !selected && params.name!==tool.name) return error(-32602,'Unknown tool')
  const result = (text,isError=false)=>complete({content:[{type:'text',text}],isError})
  let query
  try {
    if (saved) {
      const {report,days=7,...extra}=params.arguments??{}
      if (!Object.keys(descriptions).includes(report) || !Number.isInteger(days) || days<1 || days>14 || Object.keys(extra).length)
        return result('Choose a saved report and 1 to 14 days.',true)
      query={saved:report,days}
    } else query = plan(params.arguments,new Date(),selected?.group,timeZone)
  }
  catch (e) { return result(safe(e),true) }
  try {
    const value = await read(query,signal)
    if (!signal.aborted) return result(value)
  } catch (e) {
    if (!signal.aborted) return result(safe(e),true)
  }
}
