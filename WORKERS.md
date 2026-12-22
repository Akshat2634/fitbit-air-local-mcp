# Cloudflare Workers Free

This single-owner MCP server fetches Google and Fitbit wearable data from Google Health on demand. It has no scheduled job or health database. Each connected client can request all eight live tools, including heart and rhythm reports, in windows of up to 14 days. Anyone holding a client key can do the same. Keep the keys private and use only a personal Cloudflare account you control.

## Connect

Use the HTTPS address printed by Wrangler with `/mcp` appended. Use one random key per assistant. Keep keys out of chat, URLs and source control.

* **Claude** — In your personal account, open Settings → Connectors and add a custom connector using the HTTPS address. Choose **API key**, then **Authorization: Bearer**. Paste only Claude’s key into the credential field. Claude adds the prefix. Select the connector in a new mobile conversation and ask for yesterday’s steps and sleep. See [Claude's setup guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
* **OpenAI** — [Codex and the Responses API](CLOUD_RUN.md#connect-the-apps) can use the same endpoint with their own bearer key. [ChatGPT mobile chat](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) does not accept a private MCP endpoint directly.
* **Muse** — [Meta supports custom connectors](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/). Confirm private credential storage and authenticated MCP support before connecting. Do not paste a key into a message.

## Deploy or maintain

1. Check **Workers plans** in the dashboard and confirm the current plan is Free. Set the owner’s IANA time zone in `wrangler.toml`. Verify the account with `wrangler whoami`. Choose an unused Worker name for a new deployment.
2. Set up a separate Desktop OAuth client in Google Personal Mode, enable Google Health and authorize the same four read-only scopes as the local bridge. Use the project creator’s account. Follow the local grant steps in [the cloud guide](CLOUD_RUN.md) through `prepare-cloud` only. Skip the GCP hosting steps. Never copy the Mac or iPhone refresh token.
3. Prepare a private JSON file outside Git and synced folders with two string properties. `CLOUD_GRANT` holds the grant file contents encoded as a string. `MCP_KEY_HASHES` holds colon-separated lowercase SHA-256 hex digests of the individual keys. Generate each key from 32 random bytes formatted as 64 lowercase hex characters and hash that text without a newline.
4. Run `node --test` and `wrangler deploy --dry-run`. Deploy with `wrangler deploy --secrets-file /private/path/secrets.json`. Verify that both bindings are secrets, remove temporary grant files and check that unauthenticated requests return HTTP 401. Verify tool discovery and a completed day with a valid key. Keep debug logs, previews and request body capture disabled.
5. To rotate a client, update `MCP_KEY_HASHES` using `wrangler secret put MCP_KEY_HASHES` and verify the old key fails. To stop access, disable the Worker and revoke Google authorization. Revoking a shared Google project may affect other clients in that project.

Cloudflare processes the requests and Google responses. An assistant may retain results. Review [Google’s data policy](https://developers.google.com/health/policies/health-api-developer-user-data-policy) and your assistant's privacy settings. [Free CPU and request limits](https://developers.cloudflare.com/workers/platform/limits/) can affect large reports. If a request exceeds the limit, try a shorter date range.
