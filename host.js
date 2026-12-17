import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mountGlobalShortcut } from './global-shortcut.js'

export const inject = ['connection', 'webServer']

const runFile = promisify(execFile)
const ROOT = '/api/composer-capture/'
const MODES = { region: '-s', window: '-w' }
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_BYTES = 32 * 1024 * 1024
const PROXY_HEADER = /^(?:forwarded|via|x-real-ip|cf-connecting-ip|true-client-ip|x-forwarded(?:-.*)?)$/i

const COPY_PNG = `on run argv
  set imageData to read (POSIX file (item 1 of argv)) as «class PNGf»
  set the clipboard to imageData
  return ""
end run`

// The dialog names the recipient. A tunnel/proxy on this machine can appear to
// be loopback too, so a loopback socket alone is *not* consent to share pixels.
function consentScript(mode, english) {
  // All strings interpolated into AppleScript are literals selected locally.
  const cancel = english ? 'Cancel' : '取消'
  const title = english ? 'DSH · Local Screenshot' : 'DSH · 本机截图'
  const message = english ? 'Continue only if you just started a screenshot in DSH on this Mac. The image will be copied to your clipboard and shared with the requesting DSH page as a draft attachment.' : '仅当你刚在本机 DSH 发起截图时继续。图片将复制到剪贴板，并作为草稿附件交给发起请求的 DSH 页面。'
  const next = mode === 'window' ? (english ? 'Select Window' : '选择窗口') : (english ? 'Select Area' : '选择区域')
  return `tell current application to activate
try
  set choice to display dialog "${message}" with title "${title}" buttons {"${cancel}", "${next}"} default button "${cancel}" cancel button "${cancel}" giving up after 30
  if gave up of choice then return "cancel"
  if button returned of choice is "${next}" then
    delay 0.25 -- let the dismissed confirmation sheet leave the WindowServer
    return "allow"
  end if
on error number -128
  return "cancel"
end try
return "cancel"`
}

function loopback(address) {
  if (typeof address !== 'string') return false
  const ip = address.replace(/^::ffff:/i, '')
  return ip === '::1' || (isIP(ip) === 4 && ip.startsWith('127.'))
}

function localBrowserRequest(req, origin) {
  const { headers, socket } = req
  if (!loopback(socket?.remoteAddress) || !loopback(socket?.localAddress)) return false
  // Bind IP and actual listener port, not X-Forwarded-* or a request-chosen origin.
  const bound = new URL(origin)
  if (!loopback(bound.hostname.replace(/^\[|\]$/g, ''))) return false
  const scheme = bound.protocol
  const host = headers.host
  const port = bound.port ? `:${bound.port}` : ''
  if (headers['x-dsh-composer-capture'] !== '1' || Object.keys(headers).some(key => PROXY_HEADER.test(key))) return false
  const client = headers['x-dsh-capture-client']
  if (client !== undefined) {
    // Desktop's forwardWebRequest pins the target and replaces the cookie after
    // filtering the renderer Origin. It removes Origin and Sec-Fetch-Site; Node
    // fetch may still add Sec-Fetch-Mode. The marker is a selector, not a secret:
    // owner-cookie admission below and native consent are required on both paths.
    return client === 'desktop' && host === bound.host && headers.origin === undefined &&
      headers['sec-fetch-site'] === undefined && typeof headers.cookie === 'string' && headers.cookie.trim() !== '' &&
      headers.authorization === undefined
  }
  return (host === bound.host || host === `localhost${port}`) &&
    headers.origin === `${scheme}//${host}` && headers['sec-fetch-site'] === 'same-origin'
}

class CaptureError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code }
}

async function capture(mode, signal, { run, tempRoot, english, global = false }) {
  const options = { encoding: 'utf8', signal, maxBuffer: 8192, killSignal: 'SIGKILL', shell: false }
  if (!global) {
    const { stdout } = await run('/usr/bin/osascript', ['-e', consentScript(mode, english)], options)
    if (stdout?.trim() !== 'allow') return null
  }
  signal.throwIfAborted()
  const dir = await mkdtemp(join(tempRoot, 'dsh-capture-')) // private directory (0700)
  const target = join(dir, 'capture.png')
  try {
    try {
      // Capture once to a private file; copy only after PNG validation.
      signal.throwIfAborted()
      await run('/usr/sbin/screencapture', ['-i', MODES[mode], '-t', 'png', target], options)
    } catch (error) {
      signal.throwIfAborted()
      const detail = String(error?.stderr ?? '').trim()
      // Esc can exit with status 1 and no diagnostic, or an explicit cancellation.
      if (error?.code === 1 && (!detail || /^(?:cancell?ed\.?|No selection to capture\. Cancelling)$/im.test(detail))) return null
      throw new CaptureError(502, 'capture_failed', '系统截图失败。请检查“系统设置 → 隐私与安全性 → 屏幕与系统录音”，再重试。')
    }
    signal.throwIfAborted()
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
      if (error.code === 'ENOENT') return null // Some macOS versions exit 0 on Esc.
      throw error
    })
    if (!file) return null
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size < PNG.length) throw new CaptureError(502, 'invalid_png', '系统未返回有效的 PNG 图片。')
      if (info.size > MAX_BYTES) throw new CaptureError(413, 'too_large', '截图超过 32 MiB，请选择较小的区域。')
      const bytes = await file.readFile({ signal })
      if (!bytes.subarray(0, PNG.length).equals(PNG)) throw new CaptureError(502, 'invalid_png', '系统未返回有效的 PNG 图片。')
      let copied = true
      try {
        signal.throwIfAborted()
        await run('/usr/bin/osascript', ['-e', COPY_PNG, target], options)
      } catch {
        signal.throwIfAborted()
        copied = false // Preserve the draft attachment if the system pasteboard is unavailable.
      }
      return { bytes, copied }
    } finally { await file.close() }
  } finally { await rm(dir, { force: true, recursive: true }) }
}

function reply(res, status, body, headers = {}) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin', ...headers })
  res.end(body)
}

function fail(res, status, code, message, headers) {
  reply(res, status, JSON.stringify({ code, message }), { 'Content-Type': 'application/json; charset=utf-8', ...headers })
}

// Test injection is process-local only; never consume config/request arguments as executables.
export function mountCapture(ctx, { run = runFile, platform = process.platform, tempRoot = tmpdir(), timeoutMs = 120000, shortcut = {} } = {}) {
  const lifetime = new AbortController()
  let pending = null
  function authorize(req, res) {
    if (!localBrowserRequest(req, ctx.webServer.getOrigin())) {
      fail(res, 403, 'local_only', '仅本机同源 DSH 页面可发起截图。'); return null
    }
    const { peer, rejection } = ctx.connection.admit(req)
    if (rejection || !peer || peer !== ctx.connection.browserPeer || peer.principal?.kind !== 'owner' || peer.signal.aborted) {
      fail(res, rejection === 401 ? 401 : 403, 'browser_only', '请在已登录的本机 DSH 页面操作。'); return null
    }
    return peer
  }
  const hotkey = mountGlobalShortcut(ctx, { ...shortcut, platform, authorize, reply, fail, busy: () => !!pending })
  ctx.effect(() => async () => { lifetime.abort(); await pending?.catch(() => {}) })
  for (const mode of Object.keys(MODES)) {
    const path = ROOT + mode
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, async handler(req, res) {
      if (req.method !== 'POST') return fail(res, 405, 'method', '请使用 POST。', { Allow: 'POST' })
      const peer = authorize(req, res)
      if (!peer) return
      if (req.url !== path || req.headers['transfer-encoding'] !== undefined || ![undefined, '0'].includes(req.headers['content-length'])) {
        return fail(res, 400, 'unexpected_input', '截图请求不接受额外参数或内容。')
      }
      if (platform !== 'darwin') return fail(res, 501, 'unsupported', '本机截图仅支持 macOS。')
      if (pending) return fail(res, 409, 'busy', '已有截图正在进行。')
      const token = req.headers['x-dsh-capture-token']
      const global = token !== undefined
      if (global && !hotkey.consume(token, peer, mode)) return fail(res, 403, 'invalid_shortcut', '全局截图请求已过期，请重新按快捷键。')
      const client = new AbortController()
      const close = () => client.abort()
      res.once('close', close)
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = AbortSignal.any([lifetime.signal, peer.signal, client.signal, timeout])
      try {
        signal.throwIfAborted()
        if (res.destroyed) return
        const english = req.headers['x-dsh-capture-language'] === 'en'
        pending = capture(mode, signal, { run, tempRoot, english, global })
        const result = await pending
        signal.throwIfAborted()
        if (!result) return reply(res, 204)
        const { bytes, copied } = result
        return reply(res, 200, bytes, { 'Content-Type': 'image/png', 'Content-Length': bytes.length,
          'X-DSH-Capture-Copied': copied ? '1' : '0' })
      } catch (error) {
        if (timeout.aborted) return fail(res, 408, 'timeout', '截图已超时，请重试。')
        if (signal.aborted) return reply(res, 204)
        if (error instanceof CaptureError) return fail(res, error.status, error.code, error.message)
        return fail(res, 500, 'system_error', '本机截图或确认窗口未能完成。请检查 macOS 权限后再试。')
      } finally { pending = null; res.off('close', close) }
    } }))
  }
}

export function apply(ctx) { mountCapture(ctx) }
