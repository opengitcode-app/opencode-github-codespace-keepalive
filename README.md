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

- Debounced: max 1 ping / 30 s
- Pings fire on `session.inbox.delivered` and `session.step.started`
- The plugin never talks to a database or backend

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
