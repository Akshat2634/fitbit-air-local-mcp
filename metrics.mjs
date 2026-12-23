// The groups are an allowlist. Never construct an API path from model input.
export const groups = {
  activity:['steps','distance','active-minutes','active-zone-minutes','total-calories','active-energy-burned','sedentary-period','floors','altitude'],
  workouts:['exercise','swim-lengths-data'],
  fitness:['daily-vo2-max','run-vo2-max','vo2-max'],
  sleep:['sleep'],
  heart:['heart-rate','daily-resting-heart-rate','daily-heart-rate-zones','time-in-heart-rate-zone','calories-in-heart-rate-zone'],
  recovery:['daily-heart-rate-variability','heart-rate-variability','daily-oxygen-saturation','oxygen-saturation','daily-respiratory-rate','respiratory-rate-sleep-summary','daily-sleep-temperature-derivations'],
  rhythm:['irregular-rhythm-notification']
}
export const descriptions = {
  activity:'Steps, distance, active minutes and zone minutes, calories, sedentary time, floors and elevation.',
  workouts:'Workout sessions, duration, distance, pace, energy, heart rate, mobility and swimming. No routes or notes.',
  fitness:'Daily, measured and running VO2 max and cardio fitness level when available.',
  sleep:'Sleep by wake date, naps, stages and awakenings. Request timelines and overnight heart rate only with explicit permission.',
  heart:'Daily heart rate range, average and resting BPM, zone boundaries, durations and calories by zone.',
  recovery:'HRV, SpO2, breathing by sleep stage and nightly skin temperature. Includes daily sensor summaries.',
  rhythm:'Recorded irregular rhythm notification counts only. Use only on explicit request. Missing records do not rule out a condition.'
}
export const sampleTypes = new Set(['vo2-max','heart-rate-variability','oxygen-saturation','respiratory-rate-sleep-summary'])
export function operation(kind) {
  if (kind==='irregular-rhythm-notification') return 'list'
  if (kind.startsWith('daily-') || sampleTypes.has(kind) || ['sleep','exercise','swim-lengths-data'].includes(kind)) return 'reconcile'
  return 'dailyRollUp'
}

// Project validated values only. Device metadata, IDs, notes and arbitrary text stay out.
function number(value) {
  if (value==null) return undefined
  if (typeof value==='string' && /^-?\d+(\.\d+)?$/.test(value)) value=Number(value)
  if (!Number.isFinite(value) || Math.abs(value)>Number.MAX_SAFE_INTEGER) throw Error()
  return value
}
function count(value) {
  const n=number(value)
  if (!Number.isSafeInteger(n) || n<0) throw Error()
  return n
}
function length(value) {
  if (value==null) return undefined
  if (!Array.isArray(value)) throw Error()
  return value.length
}
function label(value) {
  if (value==null) return undefined
  if (typeof value!=='string' || !/^[A-Z][A-Z_0-9]{0,79}$/.test(value)) throw Error()
  return value
}
function seconds(value) {
  if (value==null) return undefined
  if (typeof value!=='string'||!/^\d+(\.\d+)?s$/.test(value)) throw Error()
  return number(value.slice(0,-1))
}
function numbers(obj,names) {
  const result={}
  for (const name of names.split(' ')) if (obj?.[name]!=null) result[name]=number(obj[name])
  return result
}
function flag(value) { return typeof value==='boolean'?value:undefined }

function workout(v) {
  const m=v.metricsSummary
  const mobility=m?.mobilityMetrics, zones=m?.heartRateZoneDurations
  return {exercise:label(v.exerciseType),activeSeconds:seconds(v.activeDuration),
    ...numbers(m,'activeZoneMinutes averageHeartRateBeatsPerMinute averagePaceSecondsPerMeter totalSwimLengths steps averageSpeedMillimetersPerSecond runVo2Max distanceMillimeters caloriesKcal elevationGainMillimeters'),
    ...numbers(v.exerciseMetadata,'poolLengthMillimeters'),
    ...numbers(mobility,'avgVerticalOscillationMillimeters avgCadenceStepsPerMinute avgStrideLengthMillimeters avgVerticalRatio'),
    groundContactSeconds:seconds(mobility?.avgGroundContactTimeDuration),
    ...zones && {zoneSeconds:{light:seconds(zones.lightTime),moderate:seconds(zones.moderateTime),
      vigorous:seconds(zones.vigorousTime),peak:seconds(zones.peakTime)}}}
}
function sleep(v) {
  const s=v.summary
  const minutes=numbers(s,'minutesAsleep minutesAwake minutesInSleepPeriod minutesToFallAsleep minutesAfterWakeUp')
  const {minutesAsleep:asleep,minutesInSleepPeriod:period}=minutes
  return {type:label(v.type),mainSleep:flag(v.metadata?.mainSleep),nap:flag(v.metadata?.nap),
    ...minutes,...(period>0 && asleep>=0 && asleep<=period && {sleepEfficiencyPercent:100*asleep/period}),
    stages:s?.stagesSummary?.map(x=>({type:label(x.type),...numbers(x,'minutes count')})),
    shortAwakenings:length(v.shortAwakenings),outOfBedSegments:length(v.outOfBedSegments)}
}
const intensity=['LIGHT','MODERATE','VIGOROUS','PEAK']
const byIntensity=(a,b)=>intensity.indexOf(a.zone??a.level)-intensity.indexOf(b.zone??b.level)

export function project(kind,v) {
  switch(kind) {
    case 'steps': case 'floors': return {count:count(v.countSum)}
    case 'distance': return {millimeters:number(v.millimetersSum)}
    case 'altitude': return {gainMillimeters:number(v.gainMillimetersSum)}
    case 'total-calories': case 'active-energy-burned': return {kcal:number(v.kcalSum)}
    case 'sedentary-period': return {seconds:seconds(v.durationSum)}
    case 'active-minutes': return {levels:v.activeMinutesRollupByActivityLevel?.map(x=>({
      level:label(x.activityLevel),minutes:number(x.activeMinutesSum)})).sort(byIntensity)}
    case 'active-zone-minutes': return numbers(v,'sumInFatBurnHeartZone sumInCardioHeartZone sumInPeakHeartZone')
    case 'swim-lengths-data': return {stroke:label(v.swimStrokeType),strokes:number(v.strokeCount)}
    case 'exercise': return workout(v)
    case 'sleep': return sleep(v)
    case 'heart-rate': return numbers(v,'beatsPerMinuteMin beatsPerMinuteAvg beatsPerMinuteMax')
    case 'daily-resting-heart-rate': return {beatsPerMinute:number(v.beatsPerMinute),method:label(v.dailyRestingHeartRateMetadata?.calculationMethod)}
    case 'daily-heart-rate-zones': return {zones:v.heartRateZones?.map(x=>({
      zone:label(x.heartRateZoneType),...numbers(x,'minBeatsPerMinute maxBeatsPerMinute')})).sort(byIntensity)}
    case 'time-in-heart-rate-zone': return {zones:v.timeInHeartRateZones?.map(x=>({zone:label(x.heartRateZone),seconds:seconds(x.duration)})).sort(byIntensity)}
    case 'calories-in-heart-rate-zone': return {zones:v.caloriesInHeartRateZones?.map(x=>({zone:label(x.heartRateZone),kcal:number(x.kcal)})).sort(byIntensity)}
    case 'daily-heart-rate-variability': return numbers(v,'averageHeartRateVariabilityMilliseconds deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds nonRemHeartRateBeatsPerMinute entropy')
    case 'heart-rate-variability': return {rmssdMs:number(v.rootMeanSquareOfSuccessiveDifferencesMilliseconds),
      sdMs:number(v.standardDeviationMilliseconds),...numbers(v.metadata,'lowFrequencyPower highFrequencyPower')}
    case 'daily-oxygen-saturation': return numbers(v,'averagePercentage lowerBoundPercentage upperBoundPercentage standardDeviationPercentage')
    case 'oxygen-saturation': return {percentage:number(v.percentage)}
    case 'daily-respiratory-rate': return numbers(v,'breathsPerMinute')
    case 'respiratory-rate-sleep-summary': {
      const result={}
      for (const stage of ['full','light','deep','rem']) {
        const stats=numbers(v[stage+'SleepStats'],'breathsPerMinute standardDeviation signalToNoise')
        if (Object.keys(stats).length) result[stage]=stats
      }
      return result
    }
    case 'daily-sleep-temperature-derivations': {
      const t=numbers(v,'baselineTemperatureCelsius nightlyTemperatureCelsius relativeNightlyStddev30dCelsius')
      if (t.nightlyTemperatureCelsius!=null && t.baselineTemperatureCelsius!=null)
        t.changeFromBaselineCelsius=Number((t.nightlyTemperatureCelsius-t.baselineTemperatureCelsius).toFixed(3))
      return t
    }
    case 'daily-vo2-max': return {...numbers(v,'vo2Max vo2MaxCovariance'),estimated:flag(v.estimated),level:label(v.cardioFitnessLevel)}
    case 'run-vo2-max': return numbers(v,'rateMin rateMax rateAvg')
    case 'vo2-max': return {vo2Max:number(v.vo2Max),method:label(v.measurementMethod)}
    default: throw Error()
  }
}

// Stream high-frequency sample statistics without retaining individual readings.
export function addSample(day,values) {
  for (const [key,n] of Object.entries(values)) {
    if (n==null) continue
    const stat=day[key]??={count:0,min:n,max:n,mean:0}
    stat.count++
    stat.min=Math.min(stat.min,n)
    stat.max=Math.max(stat.max,n)
    stat.mean+=(n-stat.mean)/stat.count
  }
}
