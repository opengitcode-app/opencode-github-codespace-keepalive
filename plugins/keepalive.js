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
// every instance in the process shares one ping interval; module-level state
// would be private to each location's copy.
const MIN_PING_INTERVAL_MS = 30_000
const STATE_DIR = "/workspaces/.opencode-persistent"
const FLAG = `${STATE_DIR}/keepalive.enabled`
const LOG = `${STATE_DIR}/keepalive-events.log`

const SHARED_KEY = Symbol.for("opencode.keepalive.shared")
const shared = (globalThis[SHARED_KEY] ??= { lastPing: 0, instances: 0 })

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

    // The dashboard drives the flag through RPC. If the running server has no
    // RPC support (or the plugin is used without a dashboard), the flag file
    // stays the manual control surface and pings keep working.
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
          `setup: keepalive loaded (rpc=on, location=${location}, instances=${shared.instances})`
        )
      } catch (error) {
        log(`setup: rpc registration failed: ${error?.message ?? error}`)
      }
    } else {
      log(
        `setup: keepalive loaded (rpc=unavailable, location=${location}, instances=${shared.instances})`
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
        if (now - shared.lastPing < MIN_PING_INTERVAL_MS) continue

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
      shared.instances = Math.max(0, shared.instances - 1)
    }
  },
}
