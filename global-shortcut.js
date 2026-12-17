import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const HELPER = fileURLToPath(new URL('./global-hotkey', import.meta.url))
const STREAM = '/api/composer-capture/events'

// The helper uses macOS RegisterEventHotKey, not a foreground keydown listener.
export function mountGlobalShortcut(ctx, { authorize, reply, fail, busy, platform = process.platform,
  launch = spawn, now = Date.now, createToken = randomUUID } = {}) {
  const clients = new Map()
  const grants = new Map()
  let triggers = 0
  let registered = false
  let lastTrigger = -Infinity
  let child = null
  let reader = null
  let error = null
  let closed = false
  let exited = Promise.resolve()
  const send = (res, event) => {
    if (!res.destroyed && !res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  function trigger() {
    const time = now()
    if (busy() || time - lastTrigger < 500) return
    const eligible = [...clients.entries()].filter(([res, client]) => !res.destroyed && !res.writableEnded && !client.peer.signal.aborted)
    // A desktop page wins over browser tabs; newest subscription wins a tie.
    eligible.sort((a, b) => Number(b[1].desktop) - Number(a[1].desktop) || b[1].time - a[1].time)
    const destination = eligible[0]
    if (!destination) return
    lastTrigger = time
    grants.clear()
    const [res, client] = destination
    const token = createToken()
    grants.set(token, { peer: client.peer, expires: time + 10000 })
    send(res, { type: 'capture', token })
  }
  function consume(token, peer, mode) {
    if (typeof token !== 'string' || mode !== 'region') return false
    const grant = grants.get(token)
    grants.delete(token)
    return !!grant && grant.peer === peer && grant.expires >= now()
  }
  ctx.effect(() => {
    if (platform !== 'darwin') return
    try {
      child = launch(HELPER, [], { stdio: ['ignore', 'pipe', 'pipe'], shell: false })
      exited = new Promise(resolve => child.once('close', () => { closed = true; resolve() }))
      reader = createInterface({ input: child.stdout })
      reader.on('line', line => {
        if (line === 'registered:Command+Shift+S') {
          registered = true; error = null
          for (const res of clients.keys()) send(res, { type: 'ready', registered: true })
        } else if (line === 'capture') { triggers++; trigger() }
        else if (line.startsWith('error:')) {
          registered = false; error = line
          for (const res of clients.keys()) send(res, { type: 'ready', registered: false, error })
        }
      })
      child.stderr?.on('data', chunk => { error = String(chunk).trim().slice(0, 300) })
      child.on('error', cause => {
        registered = false; error = cause.message
        for (const res of clients.keys()) send(res, { type: 'ready', registered: false, error })
      })
      child.on('exit', () => {
        registered = false
        for (const res of clients.keys()) send(res, { type: 'ready', registered: false, error: error ?? 'helper_exited' })
      })
    } catch (cause) { error = cause.message }
    return async () => {
      reader?.close()
      for (const res of [...clients.keys()]) res.end()
      clients.clear(); grants.clear()
      if (child && !closed && child.pid !== undefined) {
        await new Promise(resolve => {
          const guard = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 1500)
          void exited.then(() => { clearTimeout(guard); resolve() })
          child.kill('SIGTERM')
        })
      }
    }
  })
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: STREAM, handler(req, res) {
    if (req.method !== 'POST') return fail(res, 405, 'method', '请使用 POST。', { Allow: 'POST' })
    const peer = authorize(req, res)
    if (!peer) return
    if (req.url !== STREAM || req.headers['transfer-encoding'] !== undefined || ![undefined, '0'].includes(req.headers['content-length'])) {
      return fail(res, 400, 'unexpected_input', '快捷键订阅不接受额外参数或内容。')
    }
    if (platform !== 'darwin') return fail(res, 501, 'unsupported', '本机截图仅支持 macOS。')
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' })
    res.flushHeaders?.()
    clients.set(res, { peer, desktop: req.headers['x-dsh-capture-client'] === 'desktop', time: now() })
    const close = () => {
      clients.delete(res); peer.signal.removeEventListener('abort', abort)
      res.off('close', close)
    }
    const abort = () => { close(); if (!res.destroyed && !res.writableEnded) res.end() }
    res.once('close', close); peer.signal.addEventListener('abort', abort, { once: true })
    send(res, { type: 'ready', registered, ...(error ? { error } : {}) })
  } }))
  // Status contains no pixels or launch tokens; accessible only on the local socket.
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/api/composer-capture/shortcut-status', handler(req, res) {
    if (req.method !== 'GET') return fail(res, 405, 'method', '请使用 GET。', { Allow: 'GET' })
    const address = req.socket?.remoteAddress?.replace(/^::ffff:/i, '')
    if (address !== '::1' && !/^127\.\d+\.\d+\.\d+$/.test(address ?? '')) return fail(res, 403, 'local_only', '仅本机可读取快捷键状态。')
    reply(res, 200, JSON.stringify({ accelerator: 'Command+Shift+S', registered, subscribers: clients.size, triggers, ...(error ? { error } : {}) }),
      { 'Content-Type': 'application/json; charset=utf-8' })
  } }))
  return { consume }
}
