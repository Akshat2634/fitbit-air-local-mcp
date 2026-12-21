# Fitbit Air Local MCP

Ask about steps and sleep from Google Health in Claude or OpenAI clients. The bridge reads on demand, filters to Google and Fitbit wearables, and leaves Apple Health and Android Health Connect alone. It runs on Node.js 22+ with no npm packages, database, background sync or AI API key of its own.

## Use it from a phone

After installing the local connector below, reopen both desktop apps when convenient. Leave the Mac awake, online and signed in with the login Keychain available.

1. **ChatGPT** — In ChatGPT on the Mac, open Settings → Connections → Control this Mac or PC → Set up or Add. Review the wider remote access permissions and pair only your own phone. Scan the QR code and sign in to the same account and workspace. In the iOS app open Codex (or Remote), then choose the Mac. [Availability depends on rollout and workspace settings](https://learn.chatgpt.com/docs/mobile).
2. **Claude** — Keep Claude Desktop open. In the updated iOS or Android app sign into the same Claude account, choose Cowork in the message box and enable the local connector if prompted. [Cowork access depends on the plan](https://support.claude.com/en/articles/15520349-use-claude-cowork-on-web-desktop-and-mobile).
3. In a fresh session, leave unrelated health tools disabled and try the question below. Review any approval the client requests.

> Use google_wearable_summary with metric both, days 7 and includeToday false. Show daily steps and sleep in hours and minutes. Use only Google wearable records. Mark missing days as unknown.

**With the Mac off**, the optional [Cloud Run version](CLOUD_RUN.md) supports Claude's remote connector, Codex on another host and the OpenAI Responses API. [Ordinary ChatGPT mobile chat cannot connect to custom MCP servers directly](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). This project does not add a source to ChatGPT Health.

## Install the local bridge

A fresh checkout contains no credentials. On a Mac with Node 22+ you can run `node bridge.mjs demo`, `node --test` and `node bridge.mjs config` offline. Tests use mock data and temporary loopback listeners. Demo configuration always returns **SYNTHETIC DEMO**.

1. Let Fitbit Air sync to your personal Google Health account. Follow [Google’s setup guide](https://developers.google.com/health/setup) to enable Google Health API in a dedicated project, configure branding and add your account as the sole test user under External → Testing. Review the [Health API terms](https://developers.google.com/health/policies/health-api-developer-terms-and-conditions) and [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy).
2. Under Data Access add only the two scopes below. Activity permission covers a broader category. This bridge queries only steps within that category.
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
3. Create a **Desktop app** OAuth client. Save the JSON as `client.json` in a private, encrypted, unsynced directory outside your checkout. The following example uses Application Support. Never send anyone codes, redirect URLs or client files.
4. From this checkout, install the runtime files. Run these commands only for a fresh installation or intentional update.

```sh
DIR="$HOME/Library/Application Support/Fitbit Air Local MCP"
mkdir -p -m 700 "$DIR"
install -m 600 bridge.mjs health.mjs mcp.mjs session.mjs "$DIR/"
CLIENT="$DIR/client.json"
chmod 600 "$CLIENT"
node "$DIR/bridge.mjs" connect "$CLIENT"
node "$DIR/bridge.mjs" config "$CLIENT" paired
```

Choose **Connect**, sign in to the linked account in the browser within five minutes and grant both read permissions. Compare a completed day in the local preview, then select **Save access**. The bridge keeps the refresh token in macOS Keychain. Each client can now request up to 14 days per call, repeatedly, without another bridge prompt. The client may still ask for approval. Only enable paired mode on a trusted Mac.

The config command prints snippets. Merge only the named entry, preserving other settings.

- **ChatGPT desktop / Codex** — Add the TOML section to `~/.codex/config.toml` for [the shared local host](https://developers.openai.com/codex/mcp). A global entry is available across that host's projects.
- **Claude Desktop** — Settings → Developer → Edit Config. Add the server under `mcpServers` in `~/Library/Application Support/Claude/claude_desktop_config.json`. [Local server setup](https://modelcontextprotocol.io/docs/develop/connect-local-servers).

Keep paths absolute. Reopen the apps after changes. Organization policies may restrict connectors. If a tool is missing, check the paths to Node and the four runtime files, the selected host and the client's tool settings.

## Reconnect or disconnect

[Google External Testing](https://developers.google.com/identity/protocols/oauth2#expiration) expires these grants after **seven days**. To renew on this Mac, use the following command. No client configuration changes are needed.

```sh
cd "$HOME/Library/Application Support/Fitbit Air Local MCP"
node bridge.mjs connect client.json
```

To remove the shared local Keychain entry, run `node bridge.mjs disconnect client.json` in that directory. Remove the server entries and quit both apps. [Revoke Google access](https://myaccount.google.com/connections) to invalidate the grant at Google. Revoking an app can also affect other clients in the same project. A separately deployed cloud server has its own credentials and removal steps. Remove unused client files and manage previous reports and chats separately.

## Other local modes

- `node bridge.mjs check "$CLIENT"` displays seven days in a macOS dialog and prints only connection and availability status. Sign-in requires an available temporary port on 127.0.0.1.
- `node bridge.mjs preview "$CLIENT" steps 3` prints measurements into the terminal. Use only in a private terminal. The metric can also be sleep or both.
- `node bridge.mjs config "$CLIENT"` without paired generates a per-request configuration. This mode asks before reading and previews the exact report before **Share once**. Cancel is the default. It requests only the selected permissions and retains an access token in memory for up to 15 minutes. Remove any paired entry separately when switching modes.

## Privacy and interpretation

Fitbit Air Local MCP is an independent personal prototype. Google has not verified it. Use Google Health data only for the requested fitness reports under the [Google Health API Developer and User Data Policy and Limited Use requirements](https://developers.google.com/health/policies/health-api-developer-user-data-policy). Review the receiving provider's data controls and retention before connecting. Tool results can be sent to that provider and retained in chats, logs or memory. Local application names are labels. Programs running as your user may also access the tool. A client with access can make repeated requests. The bridge cannot retract prior disclosures.

The bridge checks Google Health linkage at sign-in. It processes identifiers, intervals and sleep stages in memory, returning only dates, daily values and labels. It keeps no report cache and never writes health records. The tool accepts `metric` (steps, sleep or both), `days` (1–14) and `includeToday` (default true).

- Reports end today or yesterday in the configured time zone. Steps use civil dates. Sleep includes naps assigned by local wake date using each record's offset.
- A dash means unknown. Zero remains zero. Recent syncs can change the numbers. Check a completed day against the same source if totals differ.
- Google’s wearable filter can include other devices such as Pixel Watches. It cannot prove every record came from one Air. No fallback to broader sources occurs.

See [research and design decisions](RESEARCH.md) for API choices and alternatives.
