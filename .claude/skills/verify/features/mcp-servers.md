# MCP servers

The owner adds remote MCP servers on `/settings/mcp`. Every turn that starts while a server is on gets its tools through the factory's MCP gateway (`/api/mcp/<server>`), and the server's credential never enters a sandbox. [Architecture §8](../../../../docs/architecture.md#8-credentials) has the design.

## Sub-features

- `mcp-save` stores a server: name, URL, optional credential header (sealed), optional allowed tools. Saving an existing name replaces it whole. Local.
- `mcp-refused` refuses a URL that is not https, a half-filled credential, a reserved or malformed name, and an eleventh server, with the reason under the form, and writes nothing. Local.
- `mcp-toggle` turns a server off and on. A running turn loses a server that is off at once. Local.
- `mcp-remove` deletes the row and its credential after a confirmation. Local.
- `mcp-job-pick` lists the servers that are on in the New job form's `MCP` menu, all on. A job started with one switched off stores the rest in `jobs.mcp_servers`, its turns are not handed that server, and the gateway refuses it for them. A job from another source stores null and gets every server. Local.
- `mcp-turn-input` puts `mcp: { base_url, token, servers }` into `input.json`, and the driver takes the token out before the agent starts. Local.
- `mcp-gateway` forwards `initialize`, `tools/list` and `tools/call` with the stored credential, filters `tools/list` to the allowed tools, refuses a tool off the list without calling the upstream, writes one `mcp_calls` row per forwarded message, and refuses a token whose turn has ended. Local, with the check driving the built `mcp-bridge.mjs` by hand.
- `mcp-agent-use`: a real harness calling a tool through the bridge. Not verifiable locally: the recorded agent starts no MCP server. Verify on Render with a real turn.

## How to get to it (user POV)

- As the owner, choose `Settings`, then `MCP servers`. Fill `Name`, `URL`, and if the server needs one, `Credential header` and `Header value`. List `Allowed tools`, or leave it empty for every tool. Choose `Save server`.
- `Turn off`, `Turn on` and `Remove` are on each server's row.

## Driving it with Playwright

`bun .claude/skills/verify/checks/mcp-servers.ts` runs every local sub-feature in about a minute. It serves a fake upstream on a loopback port, which the local factory accepts over plain http because `RENDER_USE_LOCAL_DEV=true`. A deployed factory accepts https only.

- **Form.** `getByRole("textbox", { name })` for `Name`, `URL`, `Credential header`, `Header value` and `Allowed tools`; `getByRole("button", { name: "Save server" })`. A refusal is text under the form. A save redirects to `?result=saved&server=<name>` and the page shows a `status` paragraph.
- **Composer.** On `/`, `getByRole("button", { name: /^MCP servers/ })` in the toolbar opens a menu with one `menuitemcheckbox` per server that is on, named by the server, and `Manage servers` for the owner. The menu stays open while switching. The button is absent when no server is on.
- **Rows.** `getByRole("list", { name: "MCP servers" })`. Buttons are named `Turn <name> off`, `Turn <name> on` and `Remove <name>`; the confirmation is an `alertdialog` with `Remove`.
- **Token.** The driver spends the token, so the check derives it with `mcpTurnToken` from the run's `FACTORY_ENCRYPTION_KEY`, as `start_turn` does.
- **Database.** `db.sh sql "select name, url, header_name, allowed_tools, enabled from mcp_servers"` and `db.sh sql "select method, tool, end_reason, upstream_status from mcp_calls where turn_id = '<turn>'"`.

## Gotchas

- `mcp_servers` and `mcp_calls` are primary data, not projections. No event records a server change, and `db.sh rebuild-check` does not cover them.
- A turn keeps the server list it started with. A server added mid-turn reaches the next turn.
