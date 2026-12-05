# Plugin lifecycle: one instance per location

Status: verified against OpenCode `v2.4.5` (repo `anomalyco/opencode`).
Related plugin change: the shared `globalThis` debounce in
`plugins/keepalive.js`.

## Symptom

A keepalive workspace produced **two SSH pings ~1 s apart** on every prompt:

```text
02:32:23.931Z ping exit=0 out=keepalive-ping
02:32:24.712Z ping exit=0 out=keepalive-ping
```

The file existed once, the config had one entry, and no second copy was
installed. The duplicate was created by OpenCode itself.

## Root cause

OpenCode 2.x activates plugins **per location** (a directory/workspace), and
the global config directory is scanned for every location. A plugin installed
in `~/.config/opencode/plugins` is therefore instantiated once per active
location in the same server process.

Source trace (OpenCode `v2.4.5`):

| File | Behavior |
|---|---|
| `packages/core/src/plugin.ts` | `Plugin.Service` is a location node; activations are keyed by `(id, revision)` and closed with the location scope |
| `packages/core/src/plugin/supervisor.ts` | Each location builds its own generation: `pre = [...internal.pre, ...sdk.all(), ...instance.all()]` plus package operations |
| `packages/core/src/config/plugin/source.ts` | `scan()` walks every config directory entry, including the global config directory |
| `packages/core/src/plugin/source-directory.ts` | Discovers `plugin/` and `plugins/` under each entry |
| `packages/core/src/plugin/module.ts` + `packages/plugin/src/source.node.ts` | Each location imports the file with its own `__opencode_reload` cache-buster |

Because each location imports the file separately, **module-level state is not
shared**. A `let lastPing = 0` at module scope is private to each location's
copy, so each copy fires its own ping.

Observed live after adding the location to the setup log:

```text
2026-12-05T02:33:14.912Z setup: keepalive loaded (rpc=on, location=/home/codespace/.opencode/plan, instances=1)
2026-12-05T02:33:14.927Z setup: keepalive loaded (rpc=on, location=/workspaces/opengitcode, instances=2)
```

Both locations received the same session events.

## Fix

Keep the debounce on `globalThis` under a `Symbol.for` key:

```js
const SHARED_KEY = Symbol.for("opencode.keepalive.shared")
const shared = (globalThis[SHARED_KEY] ??= { lastPing: 0, instances: 0 })
```

Every instance in the server process shares one ping window (idle timeout ÷
6, default 5 min). The
check-then-set runs in one synchronous step, so two locations cannot both
claim the same window. RPC is still registered per location because RPC is a
location service; every location's `/api/rpc/keepalive/*` route keeps working.

This is in-memory and needs no lock file for the normal one-server deployment.
If more than one OpenCode server process is deliberately run in the same
codespace, each process has its own window; an OS-level lock would only be
needed for that setup.

## Alternatives considered

| Option | Result |
|---|---|
| Install only in the project's `.opencode/plugins/` | One instance, but sessions in other directories (plan mode, worktrees, other projects) stop pinging |
| Disable globally and re-add per project via `plugins` config | Same coverage gap; requires editing each repo's config and a directory-shaped install |
| `SdkPlugins` host registration | Truly server-global, but only an SDK embedder can register; not available from `install.sh` |
| External always-on daemon | One process, but adds a second component and loses the "ping only while sessions are active" coupling |
| File timestamp lock | Works across processes too, but writes on every ping and is unnecessary for one server process |

The global plugin remains the right install target; the plugin is now
instance-safe instead of assuming it loads once.

## Verification

After the change, the setup log showed two locations, then the ping pattern
became singles:

```text
02:33:20.500Z ping exit=0 out=keepalive-ping
02:33:52.207Z ping exit=0 out=keepalive-ping
```

No ~1 s partner followed either line. `keepalive.get` and `keepalive.set`
still returned `200` with the real flag state.
