// Per-workspace idle keepalive for OpenCode in GitHub Codespaces.
// Pings via an attached SSH client session (resets the Codespaces idle timer)
// when enabled for this workspace. Enabled state is read from the dashboard
// backend (SUPABASE_URL + WORKSPACE_ID envs, injected by the workspace
// template) with a manual fallback: flag file
//   /workspaces/.opencode-persistent/keepalive.enabled
const MIN_PING_INTERVAL_MS = 30_000
const MIN_CHECK_INTERVAL_MS = 60_000
const LOG = "/workspaces/.opencode-persistent/keepalive-events.log"
const FLAG = "/workspaces/.opencode-persistent/keepalive.enabled"
let lastPing = 0
let lastCheck = 0
let enabledKnown = null

export default {
  id: "keepalive",
  async setup(ctx) {
    const { appendFileSync, mkdirSync } = await import("node:fs")
    const { exec } = await import("node:child_process")
    mkdirSync("/workspaces/.opencode-persistent", { recursive: true })
    const log = (m) => { try { appendFileSync(LOG, new Date().toISOString() + " " + m + "\n") } catch {} }
    log(`setup: subscribing (env-workspace=${process.env.WORKSPACE_ID ?? "none"})`)

    const flagOn = () => { try { return existsSyncFlag() } catch { return false } }
    const { existsSync } = await import("node:fs")
    const existsSyncFlag = () => existsSync(FLAG)

    const isEnabled = async () => {
      const id = process.env.WORKSPACE_ID
      const base = process.env.SUPABASE_URL
      if (!id || !base) return flagOn()
      const now = Date.now()
      if (enabledKnown !== null && now - lastCheck < MIN_CHECK_INTERVAL_MS) return enabledKnown
      lastCheck = now
      try {
        const res = await fetch(`${base}/functions/v1/codespaces/${id}/keepalive`)
        if (!res.ok) return enabledKnown ?? flagOn()
        const body = await res.json()
        enabledKnown = body.enabled === true
      } catch { /* keep last known */ }
      return enabledKnown ?? flagOn()
    }

    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        const type = event?.type ?? ""
        if (!/session\.(inbox\.delivered|step\.started)/.test(type)) continue
        const now = Date.now()
        if (now - lastPing < MIN_PING_INTERVAL_MS) continue
        if (!(await isEnabled())) continue
        lastPing = now
        const name = process.env.CODESPACE_NAME
        if (!name) continue
        exec(`gh codespace ssh -c ${name} -- echo keepalive-ping`, (err, out) =>
          log(`ping exit=${err ? "ERR " + err.code : 0} out=${String(out).trim().slice(0, 30)}`))
      }
    })()
    return () => controller.abort()
  },
}
