// Per-workspace idle keepalive. Enabled only when the flag file exists:
//   /workspaces/.opencode-persistent/keepalive.enabled
// The dashboard checkbox (workspace setting) creates/removes that file.
const LOG = "/workspaces/.opencode-persistent/plugin-events.log"
const FLAG = "/workspaces/.opencode-persistent/keepalive.enabled"
let last = 0

export default {
  id: "keepalive",
  async setup(ctx) {
    const { appendFileSync, mkdirSync, existsSync } = await import("node:fs")
    const { exec } = await import("node:child_process")
    mkdirSync("/workspaces/.opencode-persistent", { recursive: true })
    const log = (m) => { try { appendFileSync(LOG, new Date().toISOString() + " " + m + "\n") } catch {} }
    log("setup: subscribing to all events (keepalive gated by flag file)")
    let last = 0
    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        log(`event ${event?.type}`)
        if (!/session\.(inbox\.delivered|step\.started)/.test(event?.type ?? "")) continue
        if (!existsSync(FLAG)) continue
        const now = Date.now()
        if (now - last < 30_000) continue
        last = now
        const name = process.env.CODESPACE_NAME
        if (!name) continue
        exec(`gh codespace ssh -c ${name} -- echo keepalive-ping`, (err, out) =>
          log(`ping exit=${err ? "ERR " + err.code : 0} out=${String(out).trim().slice(0, 30)}`))
      }
    })()
    return () => controller.abort()
  },
}
