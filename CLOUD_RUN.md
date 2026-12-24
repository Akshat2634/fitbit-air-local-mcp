# Optional Google Cloud Run setup

For the tested Cloudflare deployment, use the [Worker guide](WORKERS.md). This alternative is a private, single-owner service. Preparing the code creates no Google resources. Deployment makes an HTTPS endpoint reachable from the internet. The service checks a high-entropy bearer key on every request before reading from Google. Any holder of a valid key can repeatedly request all nine live reports across available history for the owner, including sleep times, health measurements and irregular rhythm notification counts. Never share it with a team, add it to a public directory or put keys in URLs.

| Client | How to use the hosted version |
| --- | --- |
| Claude mobile, web and desktop | Add a [remote connector](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) on your personal account. The Mac can be off. |
| OpenAI Codex | Set up [Streamable HTTP with a bearer key](https://developers.openai.com/codex/mcp) on any compatible host. Phone access to a paired Mac still requires that Mac online. |
| OpenAI Responses API | A trusted backend can pass [MCP headers](https://developers.openai.com/api/reference/resources/responses/methods/create). Separate API charges apply. |
| ChatGPT mobile chat and ChatGPT web | [Direct mobile custom MCP is unavailable](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). See [hosted client compatibility](WORKERS.md#connect) before attempting a web connection. |

## Cost and trust

[Request-based Cloud Run](https://cloud.google.com/run/pricing) includes monthly free allowances equivalent to 2 million requests, 180,000 vCPU-seconds and 360,000 GiB-seconds at baseline rates. [Secret Manager](https://cloud.google.com/secret-manager/pricing) includes six active secret versions and 10,000 monthly accesses. Light personal use may fit. A [billing account](https://cloud.google.com/free/docs/free-cloud-features) is required. Builds, artifact storage, internet egress, logs, retries and unauthorized traffic can cost money. Zero minimum instances, one maximum instance and budget alerts reduce exposure without guaranteeing a spending cap. [Azure Container Apps Consumption](https://azure.microsoft.com/en-us/pricing/details/container-apps/) has comparable allowances. Using one provider simplifies this setup.

The hosted service has no database or report logging. Google Cloud processes the data and may retain request metadata. The receiving assistant may store the report. Restrict cloud administration, review the [Google Health policy](https://developers.google.com/health/policies/health-api-developer-user-data-policy) and your provider settings first. Use only your own accounts. For a Mac-only grant, stay with [local mode](LOCAL.md).

## Prepare and deploy only after deciding to enable billing and hosting

Use a dedicated Google Cloud project with billing and a trusted, updated gcloud CLI. Review [source deployment prerequisites](https://cloud.google.com/run/docs/deploying-source-code) including build service account permissions. Set a budget alert. These commands are for an intentional first deployment from the repository root. Stop if any command fails.

1. Set the target project and region. Pick an appropriate location and IANA time zone. Check the active gcloud account and project before creating resources.

```sh
PROJECT=your-project-id
REGION=us-central1
ZONE=Asia/Kolkata
SERVICE=fitbit-air
SA="$SERVICE@$PROJECT.iam.gserviceaccount.com"
gcloud auth list --filter=status:ACTIVE
gcloud projects describe "$PROJECT"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com iam.googleapis.com --project="$PROJECT"
gcloud iam service-accounts create "$SERVICE" --project="$PROJECT"
```

2. Follow the Google Health OAuth setup in the [README](README.md#google-health-permissions) with a separate Desktop client for cloud use. The Mac runs an interactive sign-in once per grant. Renew any old two-scope cloud grant with the four read-only permissions before using detailed reports. The server refreshes that grant independently. The optional helper creates a new private file on the Mac and never accesses the existing Keychain entry. Save the newly downloaded client at the path below, outside Git. Use a private, encrypted volume.

```sh
DIR="$HOME/Library/Application Support/Fitbit Air Local MCP"
umask 077
mkdir -p "$DIR"
GRANT_DIR="$(mktemp -d "$DIR/cloud.XXXXXXXX")"
node bridge.mjs prepare-cloud "$DIR/cloud-client.json" "$GRANT_DIR/grant.json"
gcloud secrets create fitbit-air-grant --project="$PROJECT" --replication-policy=automatic --data-file="$GRANT_DIR/grant.json"
gcloud secrets add-iam-policy-binding fitbit-air-grant --project="$PROJECT" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
```

Confirm the first secret version exists in Secret Manager, then remove the temporary grant file and its empty directory. The runtime identity needs access only to that secret. Never copy the Mac Keychain entry, print the grant, or upload the whole source directory without its allowlist.

3. For each connector generate **32 random bytes encoded as 64 lowercase hex characters** using a password manager or secure random generator. Save each key separately. On macOS, this command copies a fresh value to the clipboard without displaying it. Use only on a trusted device with clipboard sync and history disabled. Save the key in your password manager, record the printed SHA-256 digest for the deployment and clear the clipboard. Repeat for each additional client. Only the digests go into the service configuration.

```sh
node -e 'const c=require("node:crypto"),k=c.randomBytes(32).toString("hex");require("node:child_process").execFileSync("/usr/bin/pbcopy",{input:k});console.log(c.createHash("sha256").update(k).digest("hex"))'
```

4. Replace the digest placeholders. For a single client supply one digest with no colon. The source upload should contain only Dockerfile, .dockerignore and the four runtime modules. Keep the secret version pinned. The command disables Cloud Run's IAM invoker check so external MCP clients can reach the application. The service itself requires the private bearer key. Do not deploy if your organization disallows this.

```sh
HASHES='claude_digest:openai_digest'
gcloud meta list-files-for-upload
gcloud run deploy "$SERVICE" --project="$PROJECT" --region="$REGION" --source=. \
  --service-account="$SA" --no-invoker-iam-check --cpu-throttling \
  --min=0 --max=1 --concurrency=4 --memory=512Mi --cpu=1 --timeout=90s \
  --set-env-vars="TZ=$ZONE,MCP_KEY_HASHES=$HASHES" \
  --set-secrets=CLOUD_GRANT=fitbit-air-grant:1
URL="$(gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format='value(status.url)')/mcp"
curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' --request POST "$URL"
```

Expect **401** without a key. Verify the URL belongs to this service and begins with HTTPS. If it returns a report or tool list without authentication, immediately disable the service. Avoid any proxy that logs request or response bodies. Disable unused revisions and remove old build artifacts.

## Connect the apps

- **Claude** — Open Settings → Connectors → Add custom connector. Use the service URL ending in `/mcp`. Select **API key** and **Authorization: Bearer**. Paste only Claude's bridge key into the credential field. Disable the local duplicate for this test. In a new mobile conversation, confirm tool availability with the Mac offline.
- **Codex** — Have a secret manager inject the OpenAI-side bridge key as `FITBIT_MCP_KEY` into the host process. Register with `codex mcp add fitbit_air_cloud --url "$URL" --bearer-token-env-var FITBIT_MCP_KEY`. Keep the variable out of shared shells and repositories. Use only one of the two Fitbit tools in a task.
- **Responses API** — On your backend use the following tool definition with the OpenAI SDK. Keep the key server-side. Use another independent key digest for this backend when you also run Codex. Retain explicit approval for release of health data.

```js
const tool = {
  type: "mcp", server_label: "fitbit_air",
  server_url: process.env.FITBIT_MCP_URL,
  headers: {Authorization: "Bearer " + process.env.FITBIT_MCP_KEY},
  allowed_tools: ["google_wearable_summary"], require_approval: "always"
}
```

First check that discovery lists nine read-only tools. The Responses API example deliberately limits access to the original summary. Add only the desired [report names](README.md#choose-a-report) to `allowed_tools`. With consent, try the connection check in the README. Compare completed dates in Google Health, accounting for naps, device filtering and time zones. The server accepts backend requests only and rejects browser Origin headers. Each key is rate-limited to 60 tool calls per minute per instance (HTTP 429 with `Retry-After` beyond that), and callers may pass a `timeZone` argument to override the configured calendar zone when travelling; both behave as on Workers.

## Renew or stop

An External Testing grant [expires after seven days](https://developers.google.com/identity/protocols/oauth2#expiration). To renew, use a fresh private directory, run prepare-cloud again and use `gcloud secrets versions add fitbit-air-grant --project="$PROJECT" --data-file="$GRANT_DIR/grant.json"`. Redeploy with the new version number. Verify the new revision, disable old versions and remove the temporary file. To revoke one key, remove its digest, deploy the new configuration and ensure no old revision serves traffic. Removing an app connection alone will not invalidate a leaked key.

To stop access completely, delete the Cloud Run service, disable the Google secret, revoke the OAuth grant at [Google](https://myaccount.google.com/connections) and remove the connector entries. Review stored images, logs, secrets, prior chats and remaining billing resources separately.
