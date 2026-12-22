// A separate context is created for each download. Only bundled scripts execute.
const period=plan({days:14,includeToday:false})
const samples=[], results={}, parsers=new Map()
function requestPage(kind,cursor) {
  valid(Object.values(groups).flat().includes(kind))
  if (!cursor) parsers.set(kind,detailParser(period,kind,samples))
  return JSON.stringify(pageSpec(period,kind,cursor))
}
function receivePage(kind,json) {
  const data=JSON.parse(json)
  valid(data && typeof data==='object' && !Array.isArray(data) && !data.error)
  const rollup=operation(kind)==='dailyRollUp'
  const field=rollup?'rollupDataPoints':'dataPoints'
  valid(Object.keys(data).every(key=>key===field || key==='nextPageToken'))
  const rows=Object.hasOwn(data,field)?data[field]:[]
  valid(Array.isArray(rows))
  rows.forEach(parsers.get(kind).add)
  const next=Object.hasOwn(data,'nextPageToken')?data.nextPageToken:''
  valid(typeof next==='string')
  if (!next) {
    results[kind]=parsers.get(kind).finish()
    parsers.delete(kind)
  }
  return next
}
function snapshot() {
  const reports={}, data={dates:period.dates,saved:new Date().toISOString(),groups:{}}
  for (const [group,kinds] of Object.entries(groups)) {
    const rows=kinds.map(k=>results[k])
    valid(rows.every(Boolean))
    data.groups[group]=rows
    reports[group]=report({...period,group},rows)
  }
  return JSON.stringify({...dashboard(data),reports,samples})
}
