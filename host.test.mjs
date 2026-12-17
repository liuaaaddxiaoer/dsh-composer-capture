import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { inject, mountCapture } from './host.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWxkAAAAASUVORK5CYII=', 'base64')
const base = 'http://127.0.0.1:19876'
const path = '/api/composer-capture/region'
const request = (overrides = {}) => ({
  method: 'POST', url: path, socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' },
  ...overrides, headers: { host: '127.0.0.1:19876', origin: base, cookie: 'mock-browser-cookie',
    'sec-fetch-site': 'same-origin', 'x-dsh-composer-capture': '1', ...overrides.headers },
})
class Response extends EventEmitter {
  writeHead(status, headers) { this.status = status; this.headers = headers }
  end(body) { this.body = body; this.writableEnded = true }
  get code() { return JSON.parse(this.body).code }
}
const respond = async (fx, req = request(), res = new Response(), route = path) => {
  await fx.routes.get(route).handler(req, res)
  return res
}
function fixture(t, native, opts = {}) {
  const routes = new Map(), effects = [], calls = []
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const ctx = { effect: f => effects.push(f()), connection: { browserPeer: owner,
    admit: req => req.headers.cookie === 'mock-browser-cookie' ? { peer: owner } : { rejection: 401 },
  }, webServer: { getOrigin: () => base, register: route => {
    assert.equal(route.kind, 'exact'); routes.set(route.path, route); return () => routes.delete(route.path)
  } } }
  mountCapture(ctx, { platform: 'darwin', shortcut: { launch: () => { throw new Error('test_no_native_helper') } }, ...opts, run: (...args) => {
    calls.push(args)
    if (!native) throw Error('Unexpected native command')
    return native(...args)
  } })
  const dispose = async () => { for (const fn of effects.splice(0).reverse()) await fn?.() }
  t.after(dispose)
  return { ctx, calls, routes, owner, dispose }
}
async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(), 'composer-capture-test-'))
  t.after(() => rm(root, { recursive: true, force: true })); return root
}

test('only exact local interactive endpoints; no cross-site/device/proxy/API access before native commands', async t => {
  const fx = fixture(t)
  assert.deepEqual(inject, ['connection', 'webServer'])
  assert.deepEqual([...fx.routes.keys()], ['/api/composer-capture/events', '/api/composer-capture/shortcut-status', path, '/api/composer-capture/window'])
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT']) {
    const res = await respond(fx, request({ method })); assert.equal(res.status, 405); assert.equal(res.headers.Allow, 'POST')
  }
  for (const headers of [{ host: 'example.test' }, { host: '127.0.0.1:9999' }, { origin: undefined },
    { origin: 'null' }, { origin: 'http://localhost:9999' }, { origin: 'https://127.0.0.1:19876' },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': undefined }, { 'sec-fetch-site': 'cross-site' },
    { 'x-dsh-composer-capture': undefined }, { via: 'localhost' }, { 'x-forwarded-for': '127.0.0.1' }]) {
    assert.equal((await respond(fx, request({ headers }))).code, 'local_only')
  }
  for (const socket of [{}, { localAddress: '192.0.2.11', remoteAddress: '127.0.0.1' },
    { localAddress: '127.0.0.1', remoteAddress: '::ffff:192.0.2.10' }]) {
    assert.equal((await respond(fx, request({ socket }))).code, 'local_only')
  }
  fx.ctx.webServer.getOrigin = () => 'http://192.0.2.1:19876'
  assert.equal((await respond(fx)).code, 'local_only'); fx.ctx.webServer.getOrigin = () => base
  for (const overrides of [{ url: path + '?window=1' }, { headers: { 'transfer-encoding': 'chunked' } }, { headers: { 'content-length': '2' } }]) {
    assert.equal((await respond(fx, request(overrides))).code, 'unexpected_input')
  }
  assert.equal((await respond(fx, request({ headers: { cookie: undefined } }))).status, 401)
  fx.ctx.connection.admit = () => ({ peer: { ...fx.owner } }) // API owner is not the browser Peer.
  assert.equal((await respond(fx)).status, 403)
  assert.equal(fx.calls.length, 0)
})

test('desktop bridge profile is distinct from web: exact authority, real owner cookie and native consent', async t => {
  const fx = fixture(t, async () => ({ stdout: 'cancel' }))
  const desktop = { origin: undefined, 'sec-fetch-site': undefined, 'x-dsh-capture-client': 'desktop' }
  for (const extra of [{}, { 'sec-fetch-mode': 'cors', 'user-agent': 'undici' }]) {
    assert.equal((await respond(fx, request({ headers: { ...desktop, ...extra } }))).status, 204)
  }
  assert.deepEqual(fx.calls.map(args => args[0]), ['/usr/bin/osascript', '/usr/bin/osascript'])
  for (const extra of [{ origin: base }, { origin: 'dsh-app://app' }, { origin: 'null' }, { origin: 'https://other.example' },
    { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'cross-site' }, { origin: base, 'sec-fetch-site': 'same-origin' },
    { 'x-dsh-capture-client': undefined }, { 'x-dsh-capture-client': 'Desktop' }, { 'x-dsh-composer-capture': undefined },
    { 'x-dsh-composer-capture': '0' }, { host: 'localhost:19876' }, { host: '127.0.0.1:19875' }, { forwarded: 'for=127.0.0.1' },
    { 'x-forwarded-proto': 'https' }, { cookie: undefined }, { cookie: '' }, { authorization: 'Bearer other' }]) {
    assert.equal((await respond(fx, request({ headers: { ...desktop, ...extra } }))).code, 'local_only')
  }
  for (const socket of [{ localAddress: '192.0.2.1', remoteAddress: '127.0.0.1' }, { localAddress: '127.0.0.1', remoteAddress: '192.0.2.1' }]) {
    assert.equal((await respond(fx, request({ socket, headers: desktop }))).code, 'local_only')
  }
  assert.equal((await respond(fx, request({ headers: { ...desktop, cookie: 'wrong' } }))).status, 401)
  fx.ctx.connection.admit = () => ({ peer: { ...fx.owner } })
  assert.equal((await respond(fx, request({ headers: desktop }))).status, 403)
  assert.equal(fx.calls.length, 2)
})

test('non-macOS status; localhost alias and IPv6 mapped loopback do not bypass platform check', async t => {
  const fx = fixture(t, undefined, { platform: 'linux' })
  const req = request({ headers: { host: 'localhost:19876', origin: 'http://localhost:19876' },
    socket: { localAddress: '::ffff:127.0.0.1', remoteAddress: '::1' } })
  assert.equal((await respond(fx, req)).code, 'unsupported'); assert.equal(fx.calls.length, 0)
})

for (const [mode, flag] of [['region', '-s'], ['window', '-w']]) {
  test(`native consent then ${mode} picker, bounded private PNG and cleanup`, async t => {
    const root = await isolated(t)
    const fx = fixture(t, async (bin, args, options) => {
      assert.equal(options.shell, false)
      if (bin === '/usr/bin/osascript' && args.length === 3) {
        assert.equal(args[0], '-e'); assert.match(args[1], /as «class PNGf»/); assert.match(args[1], /set the clipboard to imageData/)
        assert.equal(args[2], fx.calls[1][1].at(-1)) // Same private file as the picker.
        if (process.platform === 'darwin') { // Compile without touching the real clipboard.
          await promisify(execFile)('/usr/bin/osacompile', ['-o', join(root, 'copy.scpt'), '-e', args[1]])
          await rm(join(root, 'copy.scpt'))
        }
        return { stdout: '' }
      }
      if (bin === '/usr/bin/osascript') {
        assert.equal(args[0], '-e'); assert.match(args[1], /default button "取消"/)
        if (process.platform === 'darwin') { // Compile only. No dialog, picker, or screen access.
          await promisify(execFile)('/usr/bin/osacompile', ['-o', join(root, 'syntax.scpt'), '-e', args[1]])
          await rm(join(root, 'syntax.scpt'))
        }
        return { stdout: 'allow\n' }
      }
      assert.equal(bin, '/usr/sbin/screencapture')
      assert.deepEqual(args.slice(0, -1), ['-i', flag, '-t', 'png'])
      const dir = dirname(args.at(-1)); assert.equal(dirname(dir), root); assert.equal((await stat(dir)).mode & 0o777, 0o700)
      await writeFile(args.at(-1), png); return {}
    }, { tempRoot: root })
    const route = `/api/composer-capture/${mode}`
    const res = await respond(fx, request({ url: route }), new Response(), route)
    assert.equal(res.status, 200, String(res.body)); assert.deepEqual(res.body, png); assert.equal(res.headers['Content-Type'], 'image/png')
    assert.equal(res.headers['X-DSH-Capture-Copied'], '1')
    assert.match(res.headers['Cache-Control'], /no-store/); assert.equal(fx.calls.length, 3); assert.deepEqual(await readdir(root), [])
  })
}

test('clipboard failure still returns the same PNG for the attachment', async t => {
  const root = await isolated(t)
  const fx = fixture(t, async (bin, args) => {
    if (bin === '/usr/sbin/screencapture') return writeFile(args.at(-1), png)
    if (args.length === 2) return { stdout: 'allow' }
    throw new Error('pasteboard unavailable')
  }, { tempRoot: root })
  const res = await respond(fx)
  assert.equal(res.status, 200); assert.deepEqual(res.body, png); assert.equal(res.headers['X-DSH-Capture-Copied'], '0')
  assert.deepEqual(await readdir(root), [])
})

test('native dialog language uses only static en or default zh text for each mode', async t => {
  const root = await isolated(t)
  for (const mode of ['region', 'window']) {
    const route = `/api/composer-capture/${mode}`
    for (const value of [undefined, 'en', 'zh', 'EN', 'x-UNTRUSTED-MARKER']) {
      const fx = fixture(t, async (bin, args) => {
        assert.equal(bin, '/usr/bin/osascript')
        const english = value === 'en', script = args[1], cancel = english ? 'Cancel' : '取消'
        const next = mode === 'window' ? (english ? 'Select Window' : '选择窗口') : (english ? 'Select Area' : '选择区域')
        assert.ok(script.includes(`default button "${cancel}" cancel button "${cancel}"`))
        assert.ok(script.includes(`buttons {"${cancel}", "${next}"}`))
        assert.ok(!script.includes('UNTRUSTED'))
        if (english && process.platform === 'darwin') await promisify(execFile)('/usr/bin/osacompile', ['-o', join(root, 'en.scpt'), '-e', script])
        return { stdout: 'cancel' }
      })
      const res = await respond(fx, request({ url: route, headers: { 'x-dsh-capture-language': value } }), new Response(), route)
      assert.equal(res.status, 204)
    }
  }
})

test('cancel, timeout dialog and unexpected dialog output never run picker', async t => {
  for (const stdout of ['cancel\n', '', 'unknown', 'allow\nextra']) {
    const fx = fixture(t, async () => ({ stdout })); assert.equal((await respond(fx)).status, 204); assert.equal(fx.calls.length, 1)
  }
})

test('cancel, failure, invalid and oversized native output always remove temporary files', async t => {
  const root = await isolated(t)
  for (const [variant, status] of [['empty',204], ['escape',204], ['cancel-log',204], ['denied',502], ['bad-png',502], ['large',413]]) {
    const fx = fixture(t, async (bin, args) => {
      if (bin === '/usr/bin/osascript') return { stdout: 'allow' }
      const target = args.at(-1)
      if (variant === 'empty') return {}
      if (variant === 'bad-png') { await writeFile(target, 'xxxxxxxxxxx'); return {} }
      if (variant === 'large') { await writeFile(target, png); await truncate(target, 32 * 1024 * 1024 + 1); return {} }
      const stderr = { escape: '', 'cancel-log': 'No selection to capture. Cancelling', denied: 'could not create image from display' }[variant]
      throw Object.assign(new Error('fixture'), { code: 1, stderr })
    }, { tempRoot: root })
    assert.equal((await respond(fx)).status, status, variant); assert.equal(fx.calls.length, 2, 'no clipboard write'); assert.deepEqual(await readdir(root), [])
  }
})

test('busy, caller disconnect, timeout and plugin unload abort work during capture and leave no residue', async t => {
  const root = await isolated(t)
  for (const stop of ['close', 'timeout', 'unload']) {
    let started
    const ready = new Promise(resolve => { started = resolve })
    const fx = fixture(t, async (bin, args, { signal }) => {
      if (bin === '/usr/bin/osascript') return { stdout: 'allow' }
      await writeFile(args.at(-1), png); started()
      return new Promise((_, reject) => {
        const done = () => { clearTimeout(guard); reject(signal.reason) }
        const guard = setTimeout(() => reject(new Error('signal did not abort native command')), 2000)
        if (signal.aborted) done(); else signal.addEventListener('abort', done, { once: true })
      })
    }, { tempRoot: root, timeoutMs: stop === 'timeout' ? 300 : 5000 })
    const response = new Response(), first = respond(fx, request(), response)
    await ready
    assert.equal((await respond(fx)).code, 'busy')
    if (stop === 'close') { response.destroyed = true; response.emit('close') }
    if (stop === 'unload') { await fx.dispose(); assert.equal(fx.routes.size, 0) }
    await first
    assert.equal(response.status, { close: undefined, timeout: 408, unload: 204 }[stop]); assert.deepEqual(await readdir(root), [])
  }
})
