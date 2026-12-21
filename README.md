# Fitbit Air Local MCP

Ask a desktop assistant about your Google wearable data while keeping Apple Health separate. This personal macOS prototype reads **steps and minutes asleep** on demand. It uses Node.js 22 or newer, a browser and built-in macOS utilities. No npm install, hosted service, background sync, database or paid AI API key is required by the bridge.

**Status** — Tested with synthetic data and a real loopback callback against a fake token provider. Live Google authorization, macOS consent dialogs and the two desktop clients still need a real-account trial. No integration is installed by unpacking this folder.

See [research and design decisions](RESEARCH.md) for other bridges, web access, limits and the proposed next version.

## Try it with no account

Open Terminal in this folder. The commands below show a fake report, run the tests, then print two sample configurations. They make no external requests. One test briefly listens on the local loopback interface.

```sh
node bridge.mjs demo
node --test bridge.test.mjs
node bridge.mjs config
```

To test an assistant without Google, use a printed demo configuration as described below. The demo tool always says **SYNTHETIC DEMO**. It cannot read real records. If you move the folder or upgrade Node, regenerate the configuration so the absolute paths stay valid.

## Enable your own Google account

1. Check that your Air has synced in the Google Health app with a **personal Google account**. Leave Apple Health and Android Health Connect disconnected from Google Health. The bridge never needs either permission.
2. Follow [Google’s setup guide](https://developers.google.com/health/setup). Create a dedicated test project, enable **Google Health API**, configure Google Auth Platform branding, and choose **External → Testing**. Add your personal address under **Audience → Test users**.
3. In **Data Access**, enable only the read scopes you want. For the default report, enable both below. Google grants activity access at category level, so the permission covers more than steps. The code only queries steps in that category.
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
4. In **Clients**, create a **Desktop app** OAuth client. Download the JSON file. Keep it in a private, encrypted, non-synced location outside this project, outside any agent workspace. Restrict permissions to your user. Never paste the JSON, tokens or sign-in redirect into chat. In the commands below replace the example path with that file.
5. Run the connection check. It reads seven days of steps and sleep, including today. Measurements appear in a local macOS dialog. Only connection status and whether records arrived go to standard output.

```sh
CLIENT="/absolute/private/path/to/client.json"
chmod 600 "$CLIENT"
node bridge.mjs check "$CLIENT"
```

A macOS dialog asks before reading. Select the same personal account in the system browser. A temporary callback on 127.0.0.1 receives the result. Compare one completed day with the tracker before using the report and click **Done**. Each standalone check runs in a fresh process and can request sign-in again.

For a single category, run `node bridge.mjs preview "$CLIENT" steps 3` or substitute `sleep`. Use preview only in a private terminal. It prints measurements and they can appear in logs or transcripts.

## Connect a desktop assistant

```sh
node bridge.mjs config "$CLIENT"
```

This only prints configuration. Use the matching section for each app. Replace any demo entry of the same name. Keep the credentials file path local.

- **ChatGPT desktop with a local Codex host or Codex CLI** — Merge the TOML section into `~/.codex/config.toml`, or use a trusted project's `.codex/config.toml` for narrower access. Restart the local session. [OpenAI’s MCP configuration guide](https://developers.openai.com/codex/mcp) explains host sharing. This does not add an account to the ChatGPT Health tab.
- **Claude Desktop** — Under Settings → Developer → Edit Config, merge the JSON server entry into `mcpServers` in `~/Library/Application Support/Claude/claude_desktop_config.json`. Preserve existing servers. Fully quit and reopen Claude. See the [local server guide](https://modelcontextprotocol.io/docs/develop/connect-local-servers). Local connectors can be disabled by organizational policy.

Ask in a fresh local conversation with only this health tool enabled.

> Use google_wearable_summary with metric both, days 7 and includeToday false. Which days are missing? Compare steps on days with more versus less sleep. Use only those Google wearable records. Treat missing values as unknown.

The tool accepts `metric` (steps, sleep or both), `days` (1–14) and `includeToday` (true by default). For a live call, approve the read, sign in if prompted and **inspect the exact report**. Choose **Share once** only for a request you initiated in that app. Cancel is the default. No automatic retries. The app name is a configuration label, not independently authenticated. Treat local programs with the same user privileges as trusted.

## What the numbers mean

- The day range ends today or yesterday according to the Mac. Steps use each record's civil day. Sleep is the total minutes asleep across reconciled sessions including naps, assigned by local wake date using the recorded UTC offset.
- A dash means missing or incomplete data. Recorded zero steps remain zero. Today and recently synced nights can change. A device sync delay is possible even after a fresh API query.
- The filter includes Google and Fitbit trackers, including Pixel Watches. It does not isolate one hardware serial number. Account totals can also include manual entries, phone estimates and imports that this report excludes. An empty result never triggers a broader query.

## Privacy and removal

Fitbit Air Local MCP uses Google Health information only for personal fitness reports and follows the [Google Health API Developer and User Data Policy and its Limited Use requirements](https://developers.google.com/health/policies/health-api-developer-user-data-policy). This is an independent prototype. Google has not verified it.

The bridge sends a sign-in request to Google, checks that the profile is linked and requests only the selected categories. Google may return IDs, intervals and detailed sleep stages. The bridge processes those in memory and returns only the displayed dates, daily figures and explanatory labels. It requests online access and keeps an access token for up to 15 minutes in that process, with no refresh-token file, report cache, analytics or write-back. Switching scope sets can prompt again. The downloaded client JSON remains where you saved it.

If you approve sharing, the calling client can send the report to OpenAI or Anthropic. Its chat history, logs, memory, training preferences and retention rules apply independently. Use an appropriate private session, review provider data controls and keep unrelated connectors out of the conversation. Native Health privacy settings may differ from ordinary chat settings. Local preview also leaves terminal scrollback. Cancel prevents release of the report through this tool, but cannot retract earlier disclosures.

To disconnect, remove the server entry, quit the client to discard process memory, [revoke Google account access](https://myaccount.google.com/connections), and remove your downloaded client file if no longer needed. Clear any terminal history or saved reports and manage prior conversations with each provider separately. The bridge cannot delete provider copies. It never changes Google or Apple records.

## If something fails

- **Sign-in** — Confirm Desktop app client type, personal test account, linked profile, API enabled and the selected scopes. The callback needs a free loopback port. A sandbox can block it.
- **No dialog or timeout** — Launch from a logged-in macOS desktop. Check that the host can run Node, open the browser, display dialogs and read the client file. If an assistant times out, cancel the old prompt before retrying. Use local preview first to isolate OAuth problems.
- **No measurements** — Check the wearable's last sync, try a completed week, and compare only wearable records. Do not switch the filter to all sources as a workaround.
- **Missing tool** — Check the absolute paths, restart the local host, and confirm it supports stdio MCP. A browser-only ChatGPT session cannot start this process.
