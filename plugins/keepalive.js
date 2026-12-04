// Per-workspace idle keepalive for OpenCode in GitHub Codespaces.
//
// Standalone: no backend, no edge functions, no project-specific code.
// Fires one attached SSH client session per prompt/agent step — attached
// client sessions reset the Codespaces idle timer, so the workspace stays
// alive while the conversation is active and stops 30 minutes after the
// last event.
//
// Enable per workspace with the flag file:
//   touch /workspaces/.opencode-persistent/keepalive.enabled   (on)
//   rm    /workspaces/.opencode-persistent/keepalive.enabled   (off)
const MIN_PING_INTERVAL_MS = 30_000
const LOG = "/workspaces/.opencode-persistent/keepalive-events.log"
const FLAG = "/workspaces/.opencode-persistent/keepalive.enabled"
let lastPing = 0

export default {
  id: "keepalive",
  async setup(ctx) {
    const { appendFileSync, existsSync, mkdirSync } = await import("node:fs")
    const { exec } = await import("node:child_process")
    mkdirSync("/workspaces/.opencode-persistent", { recursive: true })
    const log = (m) => { try { appendFileSync(LOG, new Date().toISOString() + " " + m + "\n") } catch {} }
    log("setup: keepalive plugin loaded (flag-file gated)")

    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        const type = event?.type ?? ""
        if (!/session\.(inbox\.delivered|step\.started)/.test(type)) continue
        const now = Date.now()
        if (now - lastPing < MIN_PING_INTERVAL_MS) continue
        if (!existsSync(FLAG)) continue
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
