# opencode-github-codespace-keepalive

Per-workspace idle keepalive for OpenCode running in GitHub Codespaces.

An OpenCode plugin that fires one attached SSH client session
(`gh codespace ssh … echo`) on every prompt/agent step. Attached client sessions
reset the Codespaces idle timer — so the workspace stays alive while the
conversation is active, and stops 30 minutes after the last event.

The flag file is the only source of truth:

```
/workspaces/.opencode-persistent/keepalive.enabled
```

- Debounced: max 1 ping per **idle timeout ÷ 6**, per server process
  (GitHub's default 30 min → one ping every 5 min)
- Pings fire on `session.inbox.delivered` and `session.step.started`
- The plugin never talks to a database or backend

## Ping interval

The interval is derived from the codespace's actual idle timeout, read once at
startup from the GitHub API (`GET /user/codespaces/{name}` →
`idle_timeout_minutes`):

```
interval = idle timeout / 6
```

Six pings land inside one timeout period, so the timer is refreshed well
before it can expire — and the interval scales down automatically for users
with shorter timeouts (GitHub allows 5–240 minutes). If the API cannot be
read, the same formula is applied to GitHub's 30-minute default (5 min).

## Why the debounce is process-wide

OpenCode 2.x activates plugins per **location** (a directory/workspace), and the
global config directory is scanned for every location. A plugin installed in
`~/.config/opencode/plugins` is therefore instantiated once per active
location in the same server process. For example, a server with sessions in
two directories loads the plugin twice.

Each instance receives the same session events. A module-level `lastPing`
would be private to each location's copy, so every prompt would produce two
SSH pings. The plugin keeps the timestamp on `globalThis` instead, so all
instances in one process share a single ping window and only one ping
fires.

This is in-memory and needs no lock file. It covers the normal deployment
(one `opencode serve` process). If you deliberately run more than one OpenCode
server process in the same codespace, each process has its own window; add an
OS-level lock only if that setup matters to you.

See [`docs/plugin-lifecycle.md`](docs/plugin-lifecycle.md) for the source trace
and the alternatives considered.

## Install

```bash
bash install.sh
```

Then restart opencode (plugins load at startup).

## Control

### From a dashboard (plugin RPC)

The plugin registers two RPC methods on the OpenCode server:

```http
POST /api/rpc/keepalive/get
Authorization: Basic base64("opencode:" + password)
Content-Type: application/json

{ "input": {} }
```

```json
{ "output": { "enabled": true } }
```

```http
POST /api/rpc/keepalive/set
Authorization: Basic base64("opencode:" + password)
Content-Type: application/json

{ "input": { "enabled": true } }
```

```json
{ "output": { "enabled": true } }
```

`set` creates or removes the flag file; `get` reads the real file state, so a UI
never has to mirror it in a database.

The caller must be allowed by the server's CORS config. Pass the dashboard
origin with the `--cors` flag when starting the server:

```bash
opencode serve --hostname 0.0.0.0 --port 4096 \
  --cors https://opengitcode-app.github.io
```

`server.cors` in `opencode.json` is documented in the config schema but is not
applied by OpenCode 2.2.7 (verified against a live server); use the flag.

### Manually (no dashboard)

```bash
touch /workspaces/.opencode-persistent/keepalive.enabled   # on
rm    /workspaces/.opencode-persistent/keepalive.enabled   # off
```

## Requirements

- OpenCode with plugin RPC (`2.2.7` or newer) for the dashboard path
- `gh` CLI authenticated in the codespace
- `CODESPACE_NAME` env var (set by Codespaces automatically)
- Flag file present for pings to fire

Without RPC support the plugin still runs and is controlled by the flag file
alone.
