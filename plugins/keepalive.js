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
const MIN_PING_INTERVAL_MS = 30_000
const STATE_DIR = "/workspaces/.opencode-persistent"
const FLAG = `${STATE_DIR}/keepalive.enabled`
const LOG = `${STATE_DIR}/keepalive-events.log`

let lastPing = 0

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
        log("setup: keepalive loaded (rpc=on)")
      } catch (error) {
        log(`setup: rpc registration failed: ${error?.message ?? error}`)
      }
    } else {
      log("setup: keepalive loaded (rpc=unavailable, manual flag only)")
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
        if (now - lastPing < MIN_PING_INTERVAL_MS) continue

        const name = process.env.CODESPACE_NAME
        if (!name) continue

        lastPing = now
        exec(`gh codespace ssh -c ${name} -- echo keepalive-ping`, (err, out) =>
          log(
            `ping exit=${err ? `ERR ${err.code}` : 0} out=${String(out).trim().slice(0, 30)}`
          )
        )
      }
    })()

    return () => controller.abort()
  },
}
