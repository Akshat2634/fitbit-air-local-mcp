# Fitbit Air MCP on Cloudflare Workers

Ask Claude, Meta Muse or OpenAI Codex about your Fitbit Air data. A Cloudflare Worker runs a read-only Model Context Protocol (MCP) server for one Google Health account. Once connected, your assistant can fetch the latest synced records even when your computer is off.

**[Deploy your Worker](WORKERS.md#deploy-a-worker)** · **[Connect an assistant](WORKERS.md#connect)** · **[See all nine tools](#choose-a-report)**

> How did my sleep and resting heart rate change over the last seven nights? Use only Fitbit Air, separate naps from main sleep, and flag any missing dates.

## How it works

```mermaid
flowchart LR
    Client[Claude, Muse or Codex] -->|HTTPS request| Worker[Cloudflare Worker]
    Worker -->|Read on demand| Google[Google Health]
    Air[Fitbit Air] -->|Sync via phone| Google
```

The Worker checks the assistant's key, requests records from Google Health and returns the selected report. It keeps no report database and cannot force the tracker to sync. The Google wearable filter can include other linked devices, such as a Pixel Watch. Apple Health stays separate.

## Get connected

1. **Authorize Google Health.** Sync Fitbit Air with the account you want to use. Enable the [Google Health API](https://developers.google.com/health/setup) and configure the [four read-only permissions](#google-health-permissions). The bundled OAuth helper uses macOS for the initial browser sign-in.
2. **[Deploy to Cloudflare Workers](WORKERS.md#deploy-a-worker).** Set your time zone in [wrangler.toml](wrangler.toml). Store the dedicated Google grant and assistant key hashes as Worker secrets. Start with a short query on Workers Free, especially for detailed sleep data.
3. **[Connect a personal assistant](WORKERS.md#connect).** Use your Worker's HTTPS address with `/mcp` appended. Give each client its own bearer key through its private credential field. Keep keys out of URLs, chat messages and Git.
4. **[Verify the connection](WORKERS.md#verify-a-connection).** An anonymous request should return HTTP 401. In a private chat, confirm the assistant actually calls the tool when you ask the question below.

> Use Fitbit Air's `google_wearable_summary` with `days: 1`, `metric: "both"` and `includeToday: false`. Tell me whether yesterday has both steps and sleep, without showing the readings.

**Already deployed?** Go straight to [Claude or Codex setup](WORKERS.md#connect), [Muse setup](WORKERS.md#muse-setup) or [troubleshooting](WORKERS.md#investigate-missing-results). The OpenAI instructions cover Codex and the Responses API. Regular ChatGPT support depends on the client and account.

## Choose a report

Request **1–14 days** per call. The default window covers seven dates including today. Use `includeToday: false` for completed dates. Sleep is grouped by wake date, so include today to see a session that ended this morning. Pass `timeZone` (an IANA name such as `America/Los_Angeles`) to anchor the calendar window to where you are when travelling; it defaults to the configured zone and only shifts which local dates are queried.

| Tool | What it reports |
| --- | --- |
| `google_wearable_summary` | Daily steps and sleep minutes including naps. Choose `steps`, `sleep` or `both` with `metric`. |
| `google_wearable_activity` | Steps, distance, active minutes by intensity, active zone minutes, total and active calories, sedentary time, floors and elevation gain |
| `google_wearable_workouts` | Local session times, exercise type, active duration, energy, distance, pace, speed, steps, heart rate, zone time, mobility fields and swim lengths or strokes where recorded |
| `google_wearable_fitness` | Daily, measured and running VO₂ max (mL/kg/min), estimation flag and fitness level |
| `google_wearable_sleep` | Sessions by wake date, local start and end times, nap and main sleep flags, time asleep and awake, recorded latency, efficiency, stage minutes and counts, brief awakenings and out-of-bed counts. Optional stage timeline and overnight heart rate |
| `google_wearable_heart` | Daily minimum, mean, maximum and resting heart rate, zone thresholds, time and calories |
| `google_wearable_recovery` | Daily HRV, oxygen saturation and breathing, breathing by sleep stage, nightly skin temperature and change from baseline. Sensor summaries include count, mean, minimum and maximum where data exists. |
| `google_wearable_rhythm` | Daily counts of recorded irregular rhythm notifications only. Missing records cannot establish the absence of a condition. |
| `google_wearable_data_quality` | Live coverage across all 28 types, missing dates, failed sections, repeated records and consistency warnings. No individual measurements. |

These reports cover [Google's 23 documented Fitbit Air data types](https://developers.google.com/health/data-types/device-compatibility) and five related wearable queries for active energy, altitude, daily zone boundaries, time in zones and calories in zones. The bridge excludes individual heart-rate samples, GPS routes, notes and device IDs from its output. Proprietary app scores such as Sleep Score, Readiness and Resilience are not in the [Air API list](https://developers.google.com/health/data-types). No replacement scores are inferred. The bridge also omits standalone activity-level intervals and beta speed samples. Workouts can still include an average speed. The heart report gives daily statistics.

### Check data quality and history

> Use Fitbit Air's `google_wearable_data_quality` for 14 days. Which sections failed, which dates lack sleep or oxygen data, and do any swim records need confirmation?

This check reads all categories, including rhythm. Coverage dates are sensitive. It can flag gaps in the returned data but cannot detect every omission upstream.

- Each live tool accepts an optional inclusive `endDate` in `YYYY-MM-DD` format. For example, `{"days":14,"endDate":"2024-02-29"}` selects February 16–29. Move the last date back 14 days for the preceding window. With no date, the window ends today or yesterday according to `includeToday`. Future dates are rejected. With `includeToday: false`, the last allowed date is yesterday.
- Empty results for optional events are normal. A failed read is flagged separately. Missing daily oxygen estimates stay unknown when only samples exist. The bridge never guesses wear status, a diagnosis or a recovery score.

### Interpret a quality warning

The quality tool checks the same Google wearable records as the detailed tools. It reports coverage and warnings without individual readings. Use the corresponding detailed report to check a flagged record.

| Report | How to use the result |
| --- | --- |
| Sleep | Treat fields named in `unconfirmedZeroFields` as unknown when calculating latency or time awake after sleep. Google [defaults latency to zero for automatic sessions](https://developers.google.com/health/data-types/sleep). The original values stay visible. |
| Recovery · oxygen | On each sample summary, `dailyAverageStatus` distinguishes `available`, `missingRecord`, `missingAverage` and `unavailable` (read or validation failed). The comparison uses local dates. A [sample mean and a daily sleep summary](https://developers.google.com/health/data-types/vitals) can cover different intervals. |
| Recovery · breathing | Use `daily-respiratory-rate` for trends. `observationNumber` distinguishes separate records within the same date and report. It has no meaning across requests and cannot identify a nap. |
| Workouts · swimming | Count only lengths with `swimWorkoutMatch` set to `matched`. An `unmatched` length falls outside the swimming workouts returned in this window. Try including the previous date for a session crossing midnight. `unavailable` means the comparison could not be made. |
| Workouts · heart rate | Use `elapsedSeconds` for session length. `zoneTimeStatus` flags whole-minute totals less than a minute over elapsed time as `possibleMinuteRounding` and other overruns as `exceedsElapsed`. The original zone durations stay intact. |

### Optional sleep detail

The live sleep tool defaults to `detail: "summary"`. Assistants with an existing key can request more detail by setting the options below. Use a private chat. The Worker does not prompt you again.

| Ask for | MCP tool and arguments |
| --- | --- |
| Seven days of stages and awakening times through today | `google_wearable_sleep` with `{"days":7,"includeToday":true,"detail":"timeline"}` |
| Sleep ending today with overnight heart rate | `google_wearable_sleep` with `{"days":1,"includeToday":true,"detail":"timelineAndHeartRate"}` |
| Timestamps for separate breathing observations | `google_wearable_recovery` with `{"days":7,"includeSampleTimes":true}` |

<details>
<summary>How to interpret sleep stages, heart rate and recovery</summary>

- **Timing.** The [sleep API](https://developers.google.com/health/data-types/sleep) supplies intervals. The timeline preserves each recorded UTC offset, including changes during a session. An offset does not identify a city or a specific device. Brief awakenings can overlap primary stages. Do not add them to the stage durations. Empty arrays mean no segments supplied. The bridge does not invent fixed-length epochs.
- **Latency and efficiency.** Google may supply zeros for time to fall asleep and time after waking. These alone cannot establish the actual transitions. Missing fields remain absent. Efficiency is minutes asleep divided by minutes in the recorded sleep period, expressed as a percentage. It cannot measure time in bed outside that interval.
- **Heart rate.** Specify one wake date. Only a single identifiable main session qualifies. Results include the minimum and first time observed, primary stage statistics, and five-minute sample means starting at session onset. Times for these heart statistics are UTC. Awake periods count. There is no interpolation. A missing sensor result leaves a status alongside the timeline.
- **Recovery.** Different observation times can share a date and Google identifier. Only identical readings with the same timestamp and offset collapse. Use the daily breathing record for a single daily value. Daily oxygen statistics and sample aggregates are separate. Google supplies the bounds and historical standard deviation. A missing daily record cannot establish why data is absent.
- **Other fields.** The bridge cannot provide sleep sounds, snoring, a sleep target or sleep debt from these wearable records.

</details>

Detailed reports group records under their Google data type. Sleep uses the wake date, workouts their start date, samples their recorded local offset, and rollups Google's civil dates. Oxygen bounds are confidence bounds. Active calories overlap total calories. Do not add them. “No wearable records” means the filtered query succeeded without matching values. “Unavailable” means a read or validation failed. A report with all queries failed returns a tool error.

## Google Health permissions

Enable the [Google Health API](https://developers.google.com/health/setup) in a dedicated project. Create a Desktop OAuth client for the Worker and configure these [Google Health scopes](https://developers.google.com/health/scopes).

- `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
- `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
- `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
- `https://www.googleapis.com/auth/googlehealth.irn.readonly`

The measurements scope covers more data than the bridge requests. The server limits requests to the wearable types above.

**Anyone with a valid assistant key can repeatedly request all nine tools across available history**, including rhythm records and optional sleep detail. Use personal accounts, review the assistant's retention settings and [revoke unused keys](WORKERS.md#rotate-or-stop-access). Cloudflare processes requests, and assistants may retain results.

This is an independent project. Google has not verified it. Review the [Google Health API Developer Terms](https://developers.google.com/health/policies/health-api-developer-terms-and-conditions) and [user data and Limited Use requirements](https://developers.google.com/health/policies/health-api-developer-user-data-policy).

[Architecture](ARCHITECTURE.md) · [API research](RESEARCH.md) · [Local and offline options](LOCAL.md)
