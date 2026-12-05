// Per-workspace idle keepalive for OpenCode in GitHub Codespaces.
//
// Standalone core: pings via an attached SSH client session (resets the
// Codespaces idle timer). The flag file is the only source of truth:
//   /workspaces/.opencode-persistent/keepalive.enabled
//
// A dashboard can read/write that flag through OpenCode plugin RPC:
//   POST /api/rpc/keepalive/get  { "input": {} }
//   POST /api/rpc/keepalive/set  { "input": { "enabled": true } }
// Without a dashboard the flag can still be managed manually (touch / rm).
//
// OpenCode activates plugins per location (a directory/workspace), and the
// global config directory is scanned for every location. A plugin installed in
// ~/.config/opencode/plugins is therefore instantiated once per active
// location in the same server process. The debounce lives on globalThis so
// every instance in the process shares one ping window; module-level state
// would be private to each location's copy.
//
// The interval follows the codespace's own idle timeout, read once from the
// GitHub API (GET /user/codespaces/{name} -> idle_timeout_minutes):
//     ping interval = idle timeout / 6
// GitHub's default 30-minute timeout -> one ping every 5 minutes. The interval
// scales down with shorter user-set timeouts (GitHub allows 5-240 minutes), so
// the ping can never fire less often than the timer it refreshes. If the API
// is unreachable, the fallback applies the same formula to the default 30 min.
const MIN_INTERVAL_MS = 30_000
const DEFAULT_IDLE_TIMEOUT_MIN = 30
const FALLBACK_INTERVAL_MS = (DEFAULT_IDLE_TIMEOUT_MIN * 60_000) / 6
const STATE_DIR = "/workspaces/.opencode-persistent"
const FLAG = `${STATE_DIR}/keepalive.enabled`
const LOG = `${STATE_DIR}/keepalive-events.log`

const SHARED_KEY = Symbol.for("opencode.keepalive.shared")
const shared = (globalThis[SHARED_KEY] ??= {
  lastPing: 0,
  instances: 0,
  intervalMs: null,
})

const Keepalive = {
  id: "keepalive",
  methods: {
    get: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
    },
    set: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
    },
  },
  events: {},
}

export default {
  id: "keepalive",
  async setup(ctx) {
    const { appendFileSync, existsSync, mkdirSync, writeFileSync, rmSync } =
      await import("node:fs")
    const { exec } = await import("node:child_process")

    mkdirSync(STATE_DIR, { recursive: true })
    const log = (message) => {
      try {
        appendFileSync(LOG, `${new Date().toISOString()} ${message}\n`)
      } catch {}
    }

    const setFlag = (on) => {
      if (on) writeFileSync(FLAG, "")
      else rmSync(FLAG, { force: true })
    }

    const currentIntervalMs = () => shared.intervalMs ?? FALLBACK_INTERVAL_MS

    // Resolve the interval from the codespace's real idle timeout. Non-blocking:
    // until it resolves, the fallback (default timeout / 6) applies. One retry
    // after a minute in case gh is not ready yet.
    let resolveTimer
    const resolveInterval = () => {
      const name = process.env.CODESPACE_NAME
      if (!name) return
      exec(
        `gh api /user/codespaces/${name} --jq .idle_timeout_minutes`,
        (err, stdout) => {
          if (err) return
          const minutes = Number.parseInt(String(stdout).trim(), 10)
          const timeoutMin =
            Number.isFinite(minutes) && minutes > 0
              ? minutes
              : DEFAULT_IDLE_TIMEOUT_MIN
          shared.intervalMs = Math.max(MIN_INTERVAL_MS, (timeoutMin * 60_000) / 6)
          log(
            `interval: idle timeout ${timeoutMin}m -> ${Math.round(shared.intervalMs / 1000)}s`
          )
        }
      )
    }
    resolveInterval()
    resolveTimer = setTimeout(() => {
      if (shared.intervalMs == null) resolveInterval()
    }, 60_000)

    shared.instances += 1
    const location = ctx.location?.directory ?? "unknown"
    if (ctx.rpc?.register) {
      try {
        await ctx.rpc.register(Keepalive, {
          get: async () => ({ enabled: existsSync(FLAG) }),
          set: async (input) => {
            setFlag(input?.enabled === true)
            log(`rpc: set enabled=${input?.enabled === true}`)
            return { enabled: existsSync(FLAG) }
          },
        })
        log(
          `setup: keepalive loaded (rpc=on, location=${location}, instances=${shared.instances}, interval=${Math.round(currentIntervalMs() / 1000)}s)`
        )
      } catch (error) {
        log(`setup: rpc registration failed: ${error?.message ?? error}`)
      }
    } else {
      log(
        `setup: keepalive loaded (rpc=unavailable, location=${location}, instances=${shared.instances}, interval=${Math.round(currentIntervalMs() / 1000)}s)`
      )
    }

    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({
        signal: controller.signal,
      })) {
        const type = event?.type ?? ""
        if (!/session\.(inbox\.delivered|step\.started)/.test(type)) continue
        if (!existsSync(FLAG)) continue

        const now = Date.now()
        // Shared across all instances in this process; the check and the
        // assignment run in one synchronous step, so two locations cannot
        // both claim the same window.
        if (now - shared.lastPing < currentIntervalMs()) continue

        const name = process.env.CODESPACE_NAME
        if (!name) continue

        shared.lastPing = now
        exec(`gh codespace ssh -c ${name} -- echo keepalive-ping`, (err, out) =>
          log(
            `ping exit=${err ? `ERR ${err.code}` : 0} out=${String(out).trim().slice(0, 30)}`
          )
        )
      }
    })()

    return () => {
      controller.abort()
      clearTimeout(resolveTimer)
      shared.instances = Math.max(0, shared.instances - 1)
    }
  },
}
