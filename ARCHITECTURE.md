# How Fitbit Air data reaches an assistant

The [Cloudflare guide](WORKERS.md#connect) lists client setup instructions. The three readers below can run independently. Fitbit must first sync to Google Health. A fresh API request cannot force a Bluetooth sync.

| Reader | How it reaches Google | State on disk |
| --- | --- | --- |
| [Cloudflare Worker](WORKERS.md) or [Cloud Run](CLOUD_RUN.md) | A separate Desktop OAuth client and refresh token for one owner | Provider secrets hold the Google grant. The service checks client key digests and keeps no report database. |
| [Mac bridge](LOCAL.md#install-the-local-bridge) | An interactive OAuth flow or a paired grant in login Keychain | Paired mode supports an optional encrypted snapshot and a separately exported PDF. |
| [iPhone app](iOS/README.md) | Its own iOS OAuth client with PKCE and direct HTTPS requests | A device-only Keychain entry protects the refresh token and encryption key. The encrypted snapshot is excluded from backups. |

## One hosted question

```mermaid
sequenceDiagram
    participant C as Assistant backend
    participant W as Hosted bridge
    participant O as Google OAuth
    participant G as Google Health
    C->>W: POST /mcp with client bearer key
    W->>W: Check key digest, method and arguments
    alt Tool discovery
        W-->>C: Nine read-only tool definitions
    else Valid report request
        W->>O: Exchange the owner's refresh token
        O-->>W: Access token and granted scopes
        W->>G: Read selected wearable types and pages
        G-->>W: Google records or errors
        W->>W: Validate dates and select report fields
        W-->>C: Report, missing values or explicit error
    end
```

The bearer key authenticates a client to this bridge. Google credentials stay on the server. Every accepted client has the same access to the owner's nine live reports across available history, including rhythm notifications. Separate keys allow individual revocation. A shared workspace could expose the same data to other people.

For last night's sleep, use `google_wearable_sleep` with `days: 1` and `includeToday: true` if the session ended today. Check the wake date, main sleep flag and naps. For a comparison, request two dates and confirm both have a matching night. The summary adds all sessions by wake date. Without an explicit `endDate`, setting `includeToday: false` ends the window yesterday and can omit the night that just ended.

## Where the behavior lives

| Component | Responsibility |
| --- | --- |
| [worker.mjs](worker.mjs) and [cloud.mjs](cloud.mjs) | Adapt Workers to the Node HTTP handler, enforce HTTPS on Workers, check the path and authorization, reject browser Origin headers and set `Cache-Control: no-store`. Cloud Run terminates HTTPS outside the Node process. |
| [bridge.mjs](bridge.mjs) and [session.mjs](session.mjs) | Serve local stdio, manage Google consent and Keychain access, and prepare a distinct grant file for hosting. |
| [mcp.mjs](mcp.mjs) | Handle discovery, method dispatch and input validation. Only the paired Mac exposes `google_wearable_offline` as a tenth tool. |
| [health.mjs](health.mjs) and [metrics.mjs](metrics.mjs) | Plan calendar windows, select Google endpoints, validate and project 28 data types, and produce seven groups, a steps and sleep summary, and a live data quality report. |
| [offline.mjs](offline.mjs), [desk.mjs](desk.mjs) and [AirOffline.swift](AirOffline.swift) | Save and reopen the Mac snapshot, serve bounded saved reports and drive the viewer. [phone.py](phone.py) supports optional password-protected PDF export. |
| [iOS/Download.swift](iOS/Download.swift) and [iOS/sync.js](iOS/sync.js) | Use URLSession for network access and JavaScriptCore to run the bundled request builder and parser. No remote scripts run on the phone. |
| [iOS/Library.swift](iOS/Library.swift), [iOS/AirApp.swift](iOS/AirApp.swift) and [Wearable.swift](Wearable.swift) | Coordinate iPhone storage, foreground and background refresh, and Shortcuts. Both native apps share the offline question interpreter and calculations. |

## Data boundaries

- **Sources.** Each report query sends `users/me/dataSourceFamilies/google-wearables` on every page. This [Google filter](https://developers.google.com/health/filters) can include another Fitbit or Pixel Watch. The bridge never widens the query to all sources. It does not read HealthKit.
- **Timing.** Live requests cover 1–14 calendar dates per request, with an optional inclusive `endDate` across available history. Hosted requests use `TZ` unless the caller passes a validated `timeZone` argument, and device readers use their local calendar. Sessions and samples use recorded offsets. Google may revise earlier days as a device syncs.
- **Optional detail.** [Live requests](README.md#optional-sleep-detail) can add respiratory timestamps or up to seven wake dates of sleep segments. The overnight option requires one wake date and both sleep and measurement permissions. Only one main session of at most 24 hours qualifies. The bridge requests reconciled heart samples from the recorded start up to the exclusive end, aggregates them in memory, and discards the individual samples. If the boundaries cannot be represented exactly in milliseconds, it skips heart analysis. Neither a client-supplied interval nor a whole-day fallback is allowed.
- **Coverage.** The quality tool runs the same 28 reads in batches of three. It emits coverage, repeated-record counts and warnings without individual readings or sample timestamps. It does not fetch optional overnight heart traces. Swim reads set an explicit [page size](https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints/reconcile) because default pages can repeat earlier intervals. The bridge compares lengths and swimming sessions by absolute time.
- **Retries.** The MCP transport retries a transient data-page failure once with a short delay. It skips retries on permission failures, invalid data and extended throttling. It never replays an OAuth exchange. A malformed page fails validation before contributing rows.
- **Errors.** A missing value stays unknown. A real zero remains zero. Partial failures in detailed reports appear beside the affected data type. All failed reads produce a tool error. Check the MCP result even if HTTP succeeded.
- **Offline.** Each device replaces its own snapshot after a successful sync of 14 completed days. Neither copy feeds the hosted bridge. The on-device model selects a measure, operation and window from a question. Swift computes the result over available values. A cloud assistant still needs connectivity to reply.
- **Scheduling.** The Worker has no timer. A scheduled assistant task makes its own request. iOS chooses when to run background refresh, and Shortcuts can request a sync separately.
- **Retention.** The assistant may store tool results. Removing a connector does not delete chat history, revoke its bearer key or erase device copies. Follow the [Worker rotation guide](WORKERS.md#rotate-or-stop-access) or the corresponding device guide.

## Verify a change

Run `node --test` and `node bridge.mjs demo` from the root. The Node tests run synthetic stdio and loopback HTTP requests, verify source filters and permissions, and check duplicate dates, pagination and time zones. For shared JavaScript changes, also run the [iPhone checks](iOS/README.md#development-checks), [Mac build and PDF tests](LOCAL.md#mac-viewer-and-optional-pdf-export) and `wrangler deploy --dry-run`. A dry run only builds the Worker. The [live test](WORKERS.md#verify-a-connection) checks the deployed path.
