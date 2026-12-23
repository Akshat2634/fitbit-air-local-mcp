# A direct bridge for Fitbit Air

**Feasibility review • 21 December 2026**

This is the original feasibility review. For the combined implementation, see [Architecture](ARCHITECTURE.md) and the [Cloudflare connection guide](WORKERS.md#connect). The hosted Worker and the iPhone app can operate independently of the Mac.

## Wearable source selection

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

## Implementation choices

| Question | API operation | What the assistant receives |
| --- | --- | --- |
| How far back can it look? | Any available history via an inclusive `endDate`, 1–14 dates per call. | Explicit dates, with a warning if today is included |
| How many steps? | [steps dailyRollUp](https://developers.google.com/health/aggregate-data) using civil midnight boundaries, exclusive end, one-day windows. POST performs a read. | A count or missing marker per day |
| How much sleep? | [sleep reconcile](https://developers.google.com/health/data-types/sleep) by civil end time. Google rejects this source selector on sleep list. | Minutes asleep by wake date, with naps. The separate sleep tool adds local times, stage totals and counts |

[Google's scope list](https://developers.google.com/health/scopes) defines category permissions. Paired and hosted connections request four read-only categories. Interactive requests ask for the categories used by that report. It uses [desktop OAuth with PKCE](https://developers.google.com/identity/protocols/oauth2/native-app), a random state and a temporary loopback port. The tools cannot choose arbitrary URLs, read files, modify records or request raw responses. See the [metric inventory](README.md#choose-a-report) for coverage.

## Before distributing it

Google's [developer and user data policy](https://developers.google.com/health/policies/health-api-developer-user-data-policy) covers derived summaries too. Restrict use to a visible fitness feature, obtain affirmative informed consent, encrypt stored health data and tokens, and check the receiving provider's data-use and retention settings. A preview alone cannot establish that a particular provider configuration satisfies every obligation. Review [Google's verification and security assessment requirements](https://developers.google.com/health/app-verification) before a shared launch. Public directory distribution has separate [OpenAI data restrictions](https://developers.openai.com/plugins/plugin-guidelines) and [desktop plugin submission requirements](https://developers.openai.com/plugins/deploy/desktop-only). This prototype is for private evaluation.
