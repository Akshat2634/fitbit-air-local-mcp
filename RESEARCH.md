# A direct bridge for Fitbit Air

**Feasibility review • 21 December 2026**

The useful first feature is a private answer to a question like “What did my last seven complete days look like?” The Air already syncs with Google Health. Let Google keep the history. Read a bounded window when asked, and let the owner preview exactly what a particular assistant receives. This avoids maintaining another health database.

## What connects to what

```text
Fitbit Air → Google Health app → Google Health cloud
                                        ↓ OAuth + read-only v4 queries
                                 Mac • Fitbit Air Local MCP
                                        ↓ review daily values
                             One approved MCP response
                              ↙                      ↘
                Local ChatGPT/Codex host       Claude Desktop

Apple Health → any separately authorized Apple Health integration
```

Google and the selected AI service are still online. The bridge runs on the Mac. Each host launches its own process and receives its own approvals. The bridge never reads HealthKit or Health Connect. Separate sources can still meet in the assistant’s context if both are enabled, so use separate conversations and disable the unused connector when isolation matters. For stronger isolation, use separate workspaces or profiles without shared memory.

### The detail that makes separation work

Google Health can ingest data uploaded from [connected mobile stores](https://developers.google.com/health/data-management/sync/local-datastores). Simply querying Google Health does not guarantee Google wearable provenance.

| Google source selection | What can be included |
| --- | --- |
| Default all-sources | First-party and third-party records, including imports |
| google-sources | Google and Fitbit records, including Health Connect and manual entries |
| **google-wearables** | Google and Fitbit wearable hardware, excluding phone estimates and manual entries |

Use the full resource name `users/me/dataSourceFamilies/google-wearables` on **every page**. Google documents [the source filters and their exceptions](https://developers.google.com/health/filters). This is a wearable family. If two devices contributed, the answer can reflect both. For strict Air-only results, first investigate per-record device metadata for each metric. Refuse an Air-only label wherever provenance is unavailable.

## What already exists

| Option | Where it fits | Decision for this project |
| --- | --- | --- |
| [Google Health API v4](https://developers.google.com/health/about) | Stable HTTPS API using Google OAuth. Google retired the Fitbit Web API and its OAuth endpoints on November 2, 2026. | Use directly. No scraping, Bluetooth access or phone middleware. |
| [Google Health Developer MCP](https://developers.google.com/health/mcp) | Searches developer documentation. | Useful while building. It has no personal record tools. |
| [Official Google Health CLI](https://github.com/Google-Health-API/google-health-cli) | Single Go binary with JSON output and agent skills. Its setup documents plaintext credential files with restricted permissions. | Strong exploration option. Avoid granting an assistant general shell access or the entire CLI just to answer two questions. |
| [arysuri23/mcp-fitbit-air](https://github.com/arysuri23/mcp-fitbit-air) | Python implementation with extensive metric summaries and persistent OAuth credentials. | Good starting point if breadth matters first. Review storage and source filters before using it. |
| [AbemKW/fitbit-mcp](https://github.com/AbemKW/fitbit-mcp) | Read-only stdio server with Windows Credential Manager in its setup. | Useful comparison for a Windows build. |
| [madfreakz/google-health-mcp-server](https://github.com/madfreakz/google-health-mcp-server) | Reads multiple sources and optionally exports to Obsidian. | Fits a broader archive. Unnecessary for the narrow, separate report. |

These are documentation comparisons. I did not run or audit the community servers. I found no direct Fitbit Air integration in the available plugin search. [ChatGPT Health](https://help.openai.com/en/articles/20001036-health-in-chatgpt) lists Apple Health and Android Health Connect among its connections. [Claude's Android integration](https://support.claude.com/en/articles/11869629-use-claude-with-android-apps) also uses Health Connect. Neither route is needed here.

## Client choices

- **Local desktop first.** [OpenAI’s MCP guide](https://developers.openai.com/codex/mcp) describes shared configuration for the ChatGPT desktop app and Codex clients on the same Codex host. Use a local thread. [Claude Desktop](https://support.claude.com/en/articles/11725091-when-to-use-desktop-and-web-connectors) supports local extensions. The prototype speaks stdio, with both [current discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) and older initialization. It registers a query tool, without importing records into either product's native Health feature.
- **ChatGPT web later.** [Custom MCP connections](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) use a remote endpoint or an eligible [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels). OpenAI documents full web support for Business and Enterprise/Edu. Check the actual account's permissions before planning a deployment. A tunnel can reach a private stdio process without a public port, but the Mac still has to be online and the local consent workflow still applies.
- **Claude remote later.** [Remote connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) have a different trust boundary. Do not expose an unauthenticated endpoint. For occasional mobile use, sharing a reviewed report manually is simpler. This prototype contains no remote server.

## Implementation choices

| Question | API operation | What the assistant receives |
| --- | --- | --- |
| How far back can it look? | A user-selected window of 1–14 dates. This is a product limit. | Explicit dates, with a warning if today is included |
| How many steps? | [steps dailyRollUp](https://developers.google.com/health/aggregate-data) using civil midnight boundaries, exclusive end, one-day windows. POST performs a read. | A count or missing marker per day |
| How much sleep? | [sleep reconcile](https://developers.google.com/health/data-types/sleep) by civil end time. Google rejects this source selector on sleep list. | Minutes asleep summed by wake date, with naps. No timestamps, stages or record identifiers |

[Google's scope list](https://developers.google.com/health/scopes) defines category permissions. The bridge requests only the selected read categories and checks the granted scopes. It uses [desktop OAuth with PKCE](https://developers.google.com/identity/protocols/oauth2/native-app), a random state and a temporary loopback port. The MCP tool cannot pick arbitrary URLs, read files, change permission scopes outside those two categories, modify records or request raw responses.

## What I would build next

1. **Validate the two numbers.** Compare the same three completed dates on the Air and in the local preview. Include one nap or missing day if available. Verify identical reports in both clients, then decline a share request and confirm no values arrive. Check another time zone after travel. A mismatch merits checking the source filter, end date, sleep definition and sync delay before changing code.
2. **Add a compact comparison.** Compute two seven-day means locally with observed-day counts. Offer an aggregates-only response so a model can explain trends without receiving daily values. Add resting heart rate and HRV only when requested. They require a broader [health measurements scope](https://developers.google.com/health/filters) and validation of source coverage. Do not promise proprietary scores that are absent from the [published type catalog](https://developers.google.com/health/data-types).
3. **Reduce sign-ins if necessary.** Store a refresh token in macOS Keychain with explicit opt-in. [Google's Testing mode](https://developers.google.com/identity/protocols/oauth2) expires refresh tokens after seven days for these scopes. The current online-only design avoids maintaining one. It still needs interactive sign-in after the short session ends.
4. **Only add background sync for an identified need.** For an offline dashboard, use a local scheduled pull and encrypted storage, reconcile corrections and deletions, preserve provenance and expose freshness. Review [Google’s storage terms](https://developers.google.com/health/policies/health-api-developer-terms-and-conditions) before caching at a different granularity. [Webhooks](https://developers.google.com/health/webhooks) require a reachable verification and notification endpoint. On-demand reads avoid that infrastructure.

## Before distributing it

Google's [developer and user data policy](https://developers.google.com/health/policies/health-api-developer-user-data-policy) covers derived summaries too. Restrict use to a visible fitness feature, obtain affirmative informed consent, encrypt stored health data and tokens, and check the receiving provider's data-use and retention settings. A preview alone cannot establish that a particular provider configuration satisfies every obligation. Review [Google's verification and security assessment requirements](https://developers.google.com/health/app-verification) before a shared launch. Public directory distribution has separate [OpenAI data restrictions](https://developers.openai.com/plugins/plugin-guidelines) and [desktop plugin submission requirements](https://developers.openai.com/plugins/deploy/desktop-only). This prototype is for private evaluation.
