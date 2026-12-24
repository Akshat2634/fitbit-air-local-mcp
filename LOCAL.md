# Local and offline options for Fitbit Air

The [Cloudflare MCP server](README.md) works independently of these options. Use this guide to keep the bridge on your own Mac, store an encrypted snapshot or use the standalone iPhone app. Each setup uses its own Google grant.

- [Install the local MCP bridge](#install-the-local-bridge)
- [Use a phone through a paired Mac](#phone-access-through-a-paired-mac)
- [Set up the offline viewer and PDF export](#mac-viewer-and-optional-pdf-export)
- [Run Air Offline on iPhone](iOS/README.md)

**Try without credentials** on Node.js 22 or later. No npm install is needed for the local bridge.

```sh
node bridge.mjs demo
node --test
```

## Install the local bridge

A fresh checkout contains no credentials. On a Mac with Node 22+ you can run `node bridge.mjs demo`, `node --test` and `node bridge.mjs config` offline. Tests use mock data and temporary loopback listeners. Demo configuration always returns **SYNTHETIC DEMO**.

1. Let Fitbit Air sync to your personal Google Health account. Follow [Google’s setup guide](https://developers.google.com/health/setup) to enable Google Health API in a dedicated project, configure branding and add your account as the sole test user under External → Testing. Review the [Health API terms](https://developers.google.com/health/policies/health-api-developer-terms-and-conditions) and [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy).
2. Under Data Access add the four [read-only scopes](README.md#google-health-permissions). The measurements grant covers additional categories such as weight and glucose. The bridge queries only the [wearable types in the reports](README.md#choose-a-report).
3. Create a **Desktop app** OAuth client. Save the JSON as `client.json` in a private, encrypted, unsynced directory outside your checkout. The following example uses Application Support. Never send anyone codes, redirect URLs or client files.
4. From this checkout, install the runtime files. Run these commands only for a fresh installation or intentional update.

```sh
DIR="$HOME/Library/Application Support/Fitbit Air Local MCP"
mkdir -p -m 700 "$DIR"
install -m 600 bridge.mjs health.mjs mcp.mjs metrics.mjs session.mjs offline.mjs desk.mjs phone.py "$DIR/"
CLIENT="$DIR/client.json"
chmod 600 "$CLIENT"
node "$DIR/bridge.mjs" connect "$CLIENT"
node "$DIR/bridge.mjs" config "$CLIENT" paired
```

Choose **Connect**, sign in to the linked account in the browser within five minutes and grant the four read permissions. The preview shows steps and sleep only. Compare a completed day, then select **Save access**. The bridge keeps the refresh token in macOS Keychain. Each client can now request nine live reports across available history and any saved reports from the last snapshot, up to 14 days per call, repeatedly, without another bridge prompt. The client may still ask for approval. Only enable paired mode on a trusted Mac.

The config command prints snippets. Merge only the named entry, preserving other settings.

- **ChatGPT desktop / Codex** — Add the TOML section to `~/.codex/config.toml` for [the shared local host](https://developers.openai.com/codex/mcp). A global entry is available across that host's projects.
- **Claude Desktop** — Settings → Developer → Edit Config. Add the server under `mcpServers` in `~/Library/Application Support/Claude/claude_desktop_config.json`. [Local server setup](https://modelcontextprotocol.io/docs/develop/connect-local-servers).

Keep paths absolute. Reopen the apps after changes. Organization policies may restrict connectors. If a tool is missing, check the paths to Node and the installed runtime files, the selected host and the client's tool settings.

**Upgrading from the two-scope version** — Update the runtime files and run `connect` once. Older grants still work with the original summary. Fully reopen both apps and start fresh sessions so they discover nine live tools and the paired Mac’s tenth tool for saved reports. The separate per-request mode below asks for the scopes required by the selected report.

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

## Phone access through a paired Mac

After installing the [local connector](#install-the-local-bridge), reopen both desktop apps when convenient. Leave the Mac awake, online and signed in with the login Keychain available.

1. **ChatGPT** — In ChatGPT on the Mac, open Settings → Connections → Control this Mac or PC → Set up or Add. Review the wider remote access permissions and pair only your own phone. Scan the QR code and sign in to the same account and workspace. In the iOS app open Codex (or Remote), then choose the Mac. [Availability depends on rollout and workspace settings](https://learn.chatgpt.com/docs/mobile).
2. **Claude** — Keep Claude Desktop open. In the updated iOS or Android app sign into the same Claude account, choose Cowork in the message box and enable the local connector if prompted. [Cowork access depends on the plan](https://support.claude.com/en/articles/15520349-use-claude-cowork-on-web-desktop-and-mobile).
3. In a fresh session, leave unrelated health tools disabled and try the question below. Review any approval the client requests.

> Use google_wearable_summary with metric both, days 7 and includeToday false. Show daily steps and sleep in hours and minutes. Use only Google wearable records. Mark missing days as unknown.

For the saved copy in a fresh paired session, ask “Use only google_wearable_offline with report sleep and days 7. Show when it was saved and list nightly sleep.” Report choices are activity, workouts, fitness, sleep, heart, recovery and rhythm. Days end on the last saved date. The saved tool cannot refresh, delete or export data. Live tools never silently fall back to saved data. The assistant still needs internet to answer.

## Mac viewer and optional PDF export

Install the [paired bridge](#install-the-local-bridge) first. The optional Mac viewer requires macOS 26+, the matching Xcode Command Line Tools and Node in /opt/homebrew/bin or /usr/local/bin. The phone export uses ReportLab, pypdf and cryptography in /usr/bin/python3. The MCP bridge itself needs only Node.

```sh
bash build-mac.sh
open "Fitbit Air Offline.app"
# Optional phone support, if these Python packages are missing
/usr/bin/python3 -m pip install --user reportlab pypdf cryptography
/usr/bin/python3 -B -m unittest test_phone
```

The build runs the dashboard calculation tests and signs the app locally. Keep the app and installed bridge on the same Mac.

1. Choose **Sync online** to replace the encrypted snapshot with the previous 14 complete dates from all seven report groups. This saves sensitive data, including available sensor samples and rhythm events, on this Mac and makes saved reports readable by paired clients. A failed download leaves the previous snapshot intact. Refresh manually after Fitbit syncs. The Mac can reopen the saved data without internet with the same Keychain entry.
2. Select a measure, calculation and number of saved days. Averages skip missing days. Latest means the most recent reading in that range. **All reports** has the full seven summaries. With [Apple Intelligence](https://developer.apple.com/documentation/foundationmodels) available, try “Which day had the most steps?” in **Ask offline**. The on-device model gets the question and measure names. The app computes the result. Check the selected calculation and dates as the model can misunderstand. Without the model, use the same controls manually.
3. Select **iPhone copy**, save the displayed password privately, then choose **Show in Finder**. AirDrop the locked summary PDF to your own phone. Save it under **On My iPhone** and [open it in Preview](https://support.apple.com/guide/iphone/get-started-with-preview-on-iphone-iph7239ea3b5/27/ios/27) before travel. Each report covers the 18 dashboard fields and includes an overview and one page per day. Each new sync generates a new password for the next export. Keep the earlier password for any earlier PDF. Updates require another transfer.
4. **Delete local copies** removes the encrypted snapshot and PDF in Application Support. The snapshot remains until replaced or deleted. The PDF remains until re-export or deletion. Manage backups, phone files and chat copies separately. Disconnecting removes the local key, and changing the Google grant can make a saved snapshot unreadable. Quit the viewer before switching accounts, then reconnect and sync again. Revoking Google access online alone does not erase downloaded data.

## Air Offline for iPhone

The independent iOS 26+ app reads Google Health directly. Its 14-day dashboard, seven reports, offline questions and Shortcuts run on the phone. No Mac, server, Apple Health permission or AI subscription is required for daily use. Build and install from a Mac using [the iPhone guide](iOS/README.md).

## Privacy and interpretation

Fitbit Air Local MCP is an independent personal prototype. Google has not verified it. Use Google Health data only for the requested fitness reports under the [Google Health API Developer and User Data Policy and Limited Use requirements](https://developers.google.com/health/policies/health-api-developer-user-data-policy). Review the receiving provider's data controls and retention before connecting. Tool results can be sent to that provider and retained in chats, logs or memory. Local application names are labels. Programs running as your user may also access the tool. A client with access can make repeated requests. The bridge cannot retract prior disclosures.

The bridge checks Google Health linkage at sign-in. It processes identifiers, intervals and sleep stages in memory. Detailed reports can include session timing and rhythm notification counts. Live reads keep no cache. Offline copies are opt-in and independent. The [iPhone app](iOS/README.md#privacy-and-removal) has its own encrypted storage. The Mac viewer stores the encrypted snapshot (`wearables.sealed`, AES-256-GCM bound to the local Keychain grant) and an optional AES-256 password-protected `Fitbit Air.pdf` in the private runtime directory. Use FileVault and keep this directory out of cloud sync. Any program able to read your Keychain grant and local files can also read the snapshot. Keep the app private while open.

- Without an explicit `endDate`, live reports end today or yesterday in the local calendar, or the caller-supplied `timeZone` when passed. Steps use civil dates. Sleep includes naps assigned by local wake date using each record's offset.
- A dash means unknown. Zero remains zero. Recent syncs can change the numbers. Check a completed day against the same source if totals differ.
- Google’s wearable filter can include other devices such as Pixel Watches. It cannot prove every record came from one Air. No fallback to broader sources occurs.

See [research and design decisions](RESEARCH.md) for API choices and alternatives.
