# opencode-github-codespace-keepalive

Per-workspace idle keepalive for OpenCode running in GitHub Codespaces.

An OpenCode plugin that fires one attached SSH client session (`gh codespace ssh … echo`)
on every prompt/agent step. Attached client sessions reset the Codespaces idle timer —
so the workspace stays alive while the conversation is active, and stops 30 minutes
after the last event.

- Gated by a flag file: `/workspaces/.opencode-persistent/keepalive.enabled`
  (checkbox/dashboard toggle creates/removes it)
- Debounced: max 1 ping / 30 s
- Verified live Dec 3–4, 2026: pings fire on `session.inbox.delivered` and
  `session.step.started`, exit 0 (see plan doc §5 + §27)

## Install

```bash
bash install.sh
```

Then restart opencode (plugins load at startup). Toggle per workspace:

```bash
touch /workspaces/.opencode-persistent/keepalive.enabled   # on
rm    /workspaces/.opencode-persistent/keepalive.enabled   # off
```

## Requirements

- `gh` CLI authenticated in the codespace
- `CODESPACE_NAME` env var (set by Codespaces automatically)
- Flag file present
