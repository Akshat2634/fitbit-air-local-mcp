# Fitbit Air on Cloudflare Workers Free

Use a personal account for this single-owner [MCP bridge](ARCHITECTURE.md). It reads Google Health when a client asks, with no Mac or report database required. Each key allows repeated access to **all nine live tools**, including heart and rhythm data, for 1–14 days at a time across all available history.

Keys also permit [optional sleep details](README.md#optional-sleep-detail) when explicitly requested in the tool arguments. Existing keys can use those options after deployment. There is no separate approval screen on the Worker. Each key is rate-limited to 60 tool calls per minute per Worker isolate (HTTP 429 with `Retry-After` beyond that); the limit is best-effort and bounds quota burn from a leaked key rather than acting as a hard cap.

## Connect

For an existing deployment, use the HTTPS URL printed by Wrangler with `/mcp` appended. For a new deployment, [prepare the Worker](#deploy-a-worker) first. Give each assistant a different key. Keep keys out of chat, URLs, screenshots, Git and shared workspaces.

| Client | How to connect |
| --- | --- |
| Claude | In your personal [connector settings](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), choose **Add custom connector**, enter the server URL and name it **Fitbit Air**. Select **API key** and **Authorization: Bearer**. Enter only the raw key in the credential field. |
| Meta Muse | Ask Muse to create a [custom connector](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/) using the instructions below. Use its private credential prompt. |
| OpenAI Codex | Have a secret manager provide `FITBIT_MCP_KEY` to the host. Set `URL` to your HTTPS endpoint including `/mcp`. Run `codex mcp add fitbit_air_cloud --url "$URL" --bearer-token-env-var FITBIT_MCP_KEY`. Use a fresh session with the local duplicate disabled. See [Codex MCP](https://developers.openai.com/codex/mcp). |
| OpenAI Responses API | A trusted backend can pass the bearer header with an [explicit tool allowlist](CLOUD_RUN.md#connect-the-apps). API usage is billed separately. |
| Regular ChatGPT | [Direct custom MCP is web-only](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). Personal [plugin import](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) and bearer support in this account remain unverified. Do not disable authentication to work around a missing connection option. |

### Muse setup

Replace the example host with your own. Send only the endpoint and instructions.

> Create a private read-only custom connector named Fitbit Air. Use Streamable HTTP at https://fitbit-air.example.invalid/mcp. Request the bearer key through the Secure Credentials Store. Use it only for this server. Discover the tools and wait for me to request a report.

If a client asks for JSON, this illustrates the connection. The placeholder is not a key or a promise of automatic variable substitution. Muse's direct JSON import has not been verified. Use a protected credential field for the actual value. Stop if the only option is a chat message.

```json
{
  "mcpServers": {
    "fitbit-air": {
      "type": "http",
      "url": "https://fitbit-air.example.invalid/mcp",
      "headers": { "Authorization": "Bearer <MUSE_KEY>" }
    }
  }
}
```

## Verify a connection

1. Confirm that the host is yours. From a terminal, run `curl -sS -o /dev/null -w '%{http_code}\\n' -X POST "$URL"` without a key. Expect **401**. Stop if an anonymous request can list tools or read reports.
2. In one authorized client at a time, check for [nine live tools](README.md#choose-a-report). Discovery alone makes no Google request.
3. In a new private conversation, ask “Use only Fitbit Air's google_wearable_summary with days 1, metric both and includeToday false. Tell me whether yesterday has both values without showing the numbers.” Confirm the client actually invoked the tool. A missing day may simply lack wearable data.
4. For a nightly check, request `google_wearable_sleep` with `days: 2` and `includeToday: true`. Compare the main sessions by wake date and keep naps separate. Check that the scheduled run itself finishes in the assistant.

After deploying a version with sleep detail, refresh tool discovery. Verify the default report excludes `timeline` and `overnightHeartRate`. Only with permission, test a single wake date with the [opt-in arguments](README.md#optional-sleep-detail). Overnight processing can exceed the Free CPU limit for dense recordings. If it fails, try the timeline alone and review the invocation outcome.

On request, use `google_wearable_data_quality` to distinguish unavailable sections from dates without returned records. A full check reads 28 types and may require extra pages. Start with a short window on Workers Free. Coverage itself is sensitive. Keep personal tests out of CI.

### Investigate missing results

In **Workers & Pages → your Worker → Metrics**, compare [invocations, response codes and subrequests](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) with the time of a single test. The Worker does not record which key matched. Concurrent traffic cannot be reliably assigned to Claude, Muse or Codex.

| Signal | Meaning and next check |
| --- | --- |
| No invocation | Verify the exact host and path and check whether the client requested permission. |
| HTTP 401, 403 or 404 | Check for a missing or invalid bearer key, a browser Origin header, or an incorrect path. Use a server-side connector. |
| HTTP 202 | The bridge accepted an MCP notification. It contains no report. |
| HTTP 200 | Inspect the MCP error or result, including `isError` and any unavailable sections. A successful HTTP exchange can still contain a failed read. |
| Google subrequests | `oauth2.googleapis.com` exchanges the grant. `health.googleapis.com` reads data. Neither a token exchange nor a successful empty query proves that an assistant received readings. |
| Worker error or timeout | Verify both secrets, then try a shorter date range. Check [Free plan limits](https://developers.cloudflare.com/workers/platform/limits/). |

### Cloudflare monitoring

In the production Worker, open **Observability** to inspect [invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) and [traces](https://developers.cloudflare.com/workers/observability/traces/). Use **Issues** for grouped failures. An HTTP 200 can still carry an MCP tool error. Confirm the result in the client.

[wrangler.toml](wrangler.toml) samples every request and stores telemetry in Cloudflare only. [Query string redaction](https://developers.cloudflare.com/workers/wrangler/configuration/#observability) is on. Paths can reveal health metric names, and request metadata can include IP addresses and headers. Treat telemetry as sensitive. Keep secrets out of URLs, avoid logging request and response bodies, and leave previews and external exports disabled. On [Cloudflare Free](https://developers.cloudflare.com/observability/pricing/), retention is seven days and ingestion can pause at the shared daily limit.

Cloudflare processes the requests and Google responses. Assistants may retain results. Review [Google’s data policy](https://developers.google.com/health/policies/health-api-developer-user-data-policy) and the receiving provider's settings.

## Deploy a Worker

1. Confirm the Free plan in the personal Cloudflare account and run `wrangler whoami`. Choose an unused name and set the owner's IANA time zone in [wrangler.toml](wrangler.toml). The checked-in example uses `Asia/Kolkata`.
2. Use a dedicated **Desktop** OAuth client for this server. In [Google Personal Mode](https://support.google.com/cloud/answer/15544987?hl=en), the project creator must own the linked wearable account. Enable the Google Health API and configure the [four read-only scopes](README.md#google-health-permissions). This requires no Cloud Run deployment. Never copy a Mac or iPhone refresh token.
3. On the Mac, save the desktop client in a private unsynced directory outside Git. Run `umask 077`, then `node bridge.mjs prepare-cloud /private/path/cloud-client.json /private/path/grant.json` from the repository. Use a new output filename and complete Google consent. This creates a local file.
4. Prepare a private JSON file outside Git with the two string fields below. Generate one independent random 32-byte key per client and encode each as 64 lowercase hex characters. Store the keys in a password manager.
5. Run `node --test` and `wrangler deploy --dry-run`. When ready to publish the authenticated endpoint, run `wrangler deploy --secrets-file /private/path/secrets.json`. Verify the two secret names with `wrangler secret list`, then remove temporary grant and secrets files. [Test the connection](#verify-a-connection) before relying on it.

| Worker binding | Contents |
| --- | --- |
| `CLOUD_GRANT` (secret) | The whole grant JSON encoded as a string. It includes the separate Google client ID, client secret and refresh token. |
| `MCP_KEY_HASHES` (secret) | Colon-separated lowercase SHA-256 hex digests. Hash each 64-character key as text without a newline. Store only the digests on the Worker. |
| `TZ` (configuration) | Default calendar time zone for live queries. This is a public configuration value in the repository. A caller may override it per request with the `timeZone` argument when travelling, so no redeploy is needed. |

## Rotate or stop access

To revoke one assistant, remove its digest, retain the other digests and replace the entire list using `wrangler secret put MCP_KEY_HASHES`. To rotate, include the new digest and update that assistant's credential separately. Verify the old key gets 401 and the retained keys still work. Avoid rolling back to a version containing a revoked key.

To stop all access, disable the Worker, remove the client connections and [revoke the Google grant](https://myaccount.google.com/connections). Check which other clients use the same Google project first. Revocation may also affect them. Manage previously shared conversations and local copies separately.

## Automatic deployment on merge

The [Worker workflow](.github/workflows/worker.yml) tests pull requests to `main` using synthetic data. It runs the tests again and builds the Worker on the actual merge commit. Only a merged PR can trigger production deployment. Direct pushes, unmerged closures and superseded merges do not deploy. Keep direct pushes off main. A merge by another workflow using the default GitHub token may not trigger a new run.

Before the first merge, configure [GitHub Actions secrets](https://docs.github.com/en/actions/security-for-github-actions/security-guides/using-secrets-in-github-actions) for this repository.

- `CLOUDFLARE_ACCOUNT_ID` identifies the personal Cloudflare account.
- `CLOUDFLARE_API_TOKEN` needs [Editor access to the existing Worker](https://developers.cloudflare.com/workers/authorization/workers/) only. Keep this token out of chat and local files. It can deploy code that uses the existing Google grant. Trust every repository writer and review changes to workflows and Worker code before merging.

The Google grant, assistant keys and key hashes stay out of GitHub. Do not enable a second deployment path in Workers Builds. Review the **Fitbit Air Worker** run in Actions and compare the short commit tag with the active version under Cloudflare Deployments. [Verify the connection](#verify-a-connection) privately. If a credential is missing or expired, correct it and rerun the failed job while that merge is still the head of main. A failed build leaves the current version in place.
