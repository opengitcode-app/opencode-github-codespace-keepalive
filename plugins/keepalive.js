// Per-workspace idle keepalive for OpenCode in GitHub Codespaces.
//
// Standalone core: pings via an attached SSH client session (resets the
// Codespaces idle timer). Enablement state comes from the dashboard backend
// when WORKSPACE_ID + SUPABASE_URL are injected (workspace template), with
// a manual flag-file fallback:
//   /workspaces/.opencode-persistent/keepalive.enabled
const MIN_PING_INTERVAL_MS = 30_000
const MIN_CHECK_INTERVAL_MS = 60_000
const LOG = "/workspaces/.opencode-persistent/keepalive-events.log"
const FLAG = "/workspaces/.opencode-persistent/keepalive.enabled"
let lastPing = 0
let lastCheck = 0
let known: boolean | null = null

export default {
  id: "keepalive",
  async setup(ctx) {
    const { appendFileSync, existsSync, mkdirSync, writeFileSync, unlinkSync } =
      await import("node:fs")
    const { exec } = await import("node:child_process")
    mkdirSync("/workspaces/.opencode-persistent", { recursive: true })
    const log = (m) => { try { appendFileSync(LOG, new Date().toISOString() + " " + m + "\n") } catch {} }
    log(`setup: keepalive loaded (workspace=${process.env.WORKSPACE_ID ?? "manual-flag"})`)

    const setFlag = (on: boolean) => {
      try { on ? writeFileSync(FLAG, "") : unlinkSync(FLAG) } catch {}
    }

    // Backend status -> apply to the local flag file. Returns effective state.
    const isEnabled = async () => {
      const id = process.env.WORKSPACE_ID
      const base = process.env.SUPABASE_URL
      if (!id || !base) return existsSync(FLAG)          // manual mode
      const now = Date.now()
      if (known !== null && now - lastCheck < MIN_CHECK_INTERVAL_MS) return known
      lastCheck = now
      try {
        const res = await fetch(`${base}/functions/v1/codespaces/${id}/keepalive`)
        if (!res.ok) return known ?? existsSync(FLAG)
        const body = await res.json()
        known = body.enabled === true
        setFlag(known)                                   // mirror backend -> file
        log(`status: enabled=${known}`)
      } catch { /* keep last known */ }
      return known ?? existsSync(FLAG)
    }

    const controller = new AbortController()
    void (async () => {
      // sync flag at startup too
      await isEnabled()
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
