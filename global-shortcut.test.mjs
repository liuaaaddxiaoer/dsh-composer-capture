import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { mountCapture } from './host.js'

const base = 'http://127.0.0.1:19876'
const events = '/api/composer-capture/events'
const region = '/api/composer-capture/region'
const windowPath = '/api/composer-capture/window'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWxkAAAAASUVORK5CYII=', 'base64')
const request = (url = events, overrides = {}) => ({
  method: 'POST', url, socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' },
  ...overrides, headers: { host: '127.0.0.1:19876', origin: base, cookie: 'mock-browser-cookie',
    'sec-fetch-site': 'same-origin', 'x-dsh-composer-capture': '1', ...overrides.headers },
})
class Response extends EventEmitter {
  constructor() { super(); this.frames = []; this.destroyed = false; this.writableEnded = false }
  writeHead(status, headers) { this.status = status; this.headers = headers }
  flushHeaders() { this.flushed = true }
  write(chunk) { this.frames.push(JSON.parse(String(chunk).slice(6).trim())); return true }
  end(body) { this.body = body; this.writableEnded = true; this.emit('close') }
  get code() { return JSON.parse(this.body).code }
}
function fixture(t, opts = {}) {
  const routes = new Map(), effects = [], calls = [], launches = []
  const controller = new AbortController()
  const owner = { principal: { kind: 'owner' }, signal: controller.signal }
  let time = 1000, sequence = 0
  const child = new EventEmitter()
  child.stdout = new PassThrough(); child.stderr = new PassThrough()
  child.exitCode = null; child.signalCode = null; child.pid = 987654
  child.kill = signal => {
    child.killedWith = signal
    queueMicrotask(() => {
      child.stdout.end(); child.stderr.end()
      child.exitCode = 0; child.emit('exit', 0, signal); child.emit('close', 0, signal)
    })
    return true
  }
  const ctx = { effect: fn => effects.push(fn()), connection: { browserPeer: owner,
    admit: req => req.headers.cookie === 'mock-browser-cookie' ? { peer: owner } : { rejection: 401 },
  }, webServer: { getOrigin: () => base, register: route => {
    assert.equal(route.kind, 'exact'); routes.set(route.path, route)
    return () => routes.delete(route.path)
  } } }
  mountCapture(ctx, { platform: 'darwin', ...opts, shortcut: {
    ...opts.shortcut, now: () => time, createToken: () => `token-${++sequence}`,
    launch: (...args) => { launches.push(args); return child },
  }, run: async (...args) => {
    calls.push(args)
    if (!opts.run) throw new Error('Unexpected native command')
    return opts.run(...args)
  } })
  const dispose = async () => { for (const fn of effects.splice(0).reverse()) await fn?.() }
  t.after(dispose)
  const respond = async (req = request(), res = new Response(), route = req.url) => {
    await routes.get(route).handler(req, res)
    return res
  }
  const emit = line => child.stdout.write(`${line}\n`)
  return { ctx, owner, controller, child, launches, calls, routes, respond, dispose, emit,
    tick: value => { time += value } }
}
async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(), 'composer-shortcut-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const captures = res => res.frames.filter(frame => frame.type === 'capture')
const tokenHeaders = token => ({ 'x-dsh-capture-token': token })

test('SSE uses POST, admitted local owner, empty input and registration readiness', async t => {
  const fx = fixture(t)
  assert.equal(fx.launches.length, 1)
  assert.deepEqual(fx.launches[0].slice(1), [[], { stdio: ['ignore', 'pipe', 'pipe'], shell: false }])
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    const res = await fx.respond(request(events, { method }))
    assert.equal(res.status, 405); assert.equal(res.headers.Allow, 'POST')
  }
  for (const headers of [{ origin: 'https://other.example' }, { 'sec-fetch-site': 'cross-site' },
    { forwarded: 'for=127.0.0.1' }, { 'x-dsh-composer-capture': undefined }]) {
    assert.equal((await fx.respond(request(events, { headers }))).code, 'local_only')
  }
  assert.equal((await fx.respond(request(events, { headers: { cookie: undefined } }))).status, 401)
  for (const overrides of [{ url: `${events}?extra=1` },
    { headers: { 'content-length': '1' } }, { headers: { 'transfer-encoding': 'chunked' } }]) {
    assert.equal((await fx.respond(request(events, overrides), new Response(), events)).code, 'unexpected_input')
  }
  const res = await fx.respond(request(events, { headers: { 'content-length': '0' } }))
  assert.equal(res.status, 200); assert.equal(res.headers['Content-Type'], 'text/event-stream')
  assert.equal(res.flushed, true)
  assert.deepEqual(res.frames, [{ type: 'ready', registered: false }])
  fx.emit('registered:Command+Shift+S')
  assert.deepEqual(res.frames.at(-1), { type: 'ready', registered: true })
  fx.emit('error:-9878')
  assert.deepEqual(res.frames.at(-1), { type: 'ready', registered: false, error: 'error:-9878' })
  assert.equal(fx.calls.length, 0)
})

test('desktop subscription wins; one grant starts region picker without confirmation and rejects replay', async t => {
  const root = await isolated(t)
  const fx = fixture(t, { tempRoot: root, run: async (bin, args, options) => {
    assert.equal(options.shell, false)
    if (bin === '/usr/sbin/screencapture') {
      assert.deepEqual(args.slice(0, -1), ['-i', '-s', '-t', 'png'])
      await writeFile(args.at(-1), png); return {}
    }
    assert.equal(bin, '/usr/bin/osascript')
    assert.equal(args.length, 3); assert.match(args[1], /set the clipboard to imageData/)
    return { stdout: '' }
  } })
  const desktop = await fx.respond(request(events, { headers: {
    origin: undefined, 'sec-fetch-site': undefined, 'x-dsh-capture-client': 'desktop',
  } }))
  fx.tick(100)
  const browser = await fx.respond()
  fx.emit('registered:Command+Shift+S'); fx.emit('capture')
  assert.equal(captures(browser).length, 0)
  assert.equal(captures(desktop).length, 1)
  const token = captures(desktop)[0].token
  const res = await fx.respond(request(region, { headers: tokenHeaders(token) }))
  assert.equal(res.status, 200); assert.deepEqual(res.body, png)
  assert.equal(res.headers['X-DSH-Capture-Copied'], '1')
  assert.deepEqual(fx.calls.map(args => args[0]), ['/usr/sbin/screencapture', '/usr/bin/osascript'])
  assert.deepEqual(await readdir(root), [])
  assert.equal((await fx.respond(request(region, { headers: tokenHeaders(token) }))).code, 'invalid_shortcut')
  assert.equal(fx.calls.length, 2)
})

test('expired, non-string and window tokens do not start native work', async t => {
  const fx = fixture(t)
  const subscriber = await fx.respond()
  fx.emit('registered:Command+Shift+S'); fx.emit('capture')
  const token = captures(subscriber)[0].token
  assert.equal((await fx.respond(request(windowPath, { headers: tokenHeaders(token) }))).code, 'invalid_shortcut')
  assert.equal((await fx.respond(request(region, { headers: tokenHeaders([token]) }))).code, 'invalid_shortcut')
  fx.tick(10001)
  assert.equal((await fx.respond(request(region, { headers: tokenHeaders(token) }))).code, 'invalid_shortcut')
  assert.equal(fx.calls.length, 0)
})

test('second trigger is debounced, newer grant invalidates prior token and recent browser wins ties', async t => {
  const fx = fixture(t)
  const first = await fx.respond()
  fx.tick(100)
  const second = await fx.respond()
  fx.emit('registered:Command+Shift+S'); fx.emit('capture'); fx.emit('capture')
  assert.equal(captures(first).length, 0); assert.equal(captures(second).length, 1)
  const old = captures(second)[0].token
  fx.tick(500); fx.emit('capture')
  assert.equal(captures(second).length, 2)
  assert.equal((await fx.respond(request(region, { headers: tokenHeaders(old) }))).code, 'invalid_shortcut')
  assert.equal(fx.calls.length, 0)
})

test('closing subscriber, owner abort and disposal end SSE and kill only fake helper', async t => {
  const fx = fixture(t)
  const first = await fx.respond(), second = await fx.respond()
  first.destroyed = true; first.emit('close')
  fx.emit('registered:Command+Shift+S'); fx.emit('capture')
  assert.equal(captures(first).length, 0); assert.equal(captures(second).length, 1)
  fx.controller.abort()
  assert.equal(second.writableEnded, true)
  await fx.dispose()
  assert.equal(fx.routes.size, 0); assert.equal(fx.child.killedWith, 'SIGTERM')
  assert.equal(fx.calls.length, 0)
})

test('disposal closes a live stream; helper exit reports registration loss', async t => {
  const fx = fixture(t)
  const res = await fx.respond()
  fx.emit('registered:Command+Shift+S')
  fx.child.exitCode = 1; fx.child.emit('exit', 1, null); fx.child.emit('close', 1, null)
  assert.deepEqual(res.frames.at(-1), { type: 'ready', registered: false, error: 'helper_exited' })
  await fx.dispose()
  assert.equal(res.writableEnded, true); assert.equal(fx.routes.size, 0)
})

test('HMR disposal waits for helper close rather than merely sending SIGTERM', async t => {
  const fx = fixture(t)
  const res = await fx.respond()
  let killed
  const requested = new Promise(resolve => { killed = resolve })
  fx.child.kill = signal => { fx.child.killedWith = signal; killed(); return true }
  let done = false
  const disposal = fx.dispose().then(() => { done = true })
  await requested
  assert.equal(res.writableEnded, true); assert.equal(done, false)
  assert.equal(fx.child.killedWith, 'SIGTERM')
  fx.child.exitCode = 0; fx.child.emit('exit', 0, 'SIGTERM')
  await Promise.resolve()
  assert.equal(done, false, 'exit alone is not enough; stdio must also close')
  fx.child.stdout.end(); fx.child.stderr.end(); fx.child.emit('close', 0, 'SIGTERM')
  await disposal
  assert.equal(done, true)
})

test('failed spawn without pid cannot block disposal even before error/close arrives', async t => {
  const fx = fixture(t)
  fx.child.pid = undefined
  const res = await fx.respond()
  let done = false
  const disposal = fx.dispose().then(() => { done = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(done, true); assert.equal(res.writableEnded, true)
  assert.equal(fx.child.killedWith, undefined)
  fx.child.exitCode = -2
  fx.child.emit('error', Object.assign(new Error('spawn helper ENOENT'), { code: 'ENOENT' }))
  fx.child.stdout.end(); fx.child.stderr.end(); fx.child.emit('close', -2, null)
  await disposal
})

test('failed spawn reports registration error and still disposes', async t => {
  const fx = fixture(t)
  fx.child.pid = undefined
  const res = await fx.respond()
  fx.child.exitCode = -13
  fx.child.emit('error', Object.assign(new Error('spawn helper EACCES'), { code: 'EACCES' }))
  assert.deepEqual(res.frames.at(-1), { type: 'ready', registered: false, error: 'spawn helper EACCES' })
  fx.child.stdout.end(); fx.child.stderr.end(); fx.child.emit('close', -13, null)
  await fx.dispose()
  assert.equal(res.writableEnded, true)
})

test('shortcut is suppressed while regular capture is pending', async t => {
  let start, finish
  const started = new Promise(resolve => { start = resolve })
  const gate = new Promise(resolve => { finish = resolve })
  const fx = fixture(t, { run: async bin => {
    assert.equal(bin, '/usr/bin/osascript'); start(); await gate
    return { stdout: 'cancel' }
  } })
  const res = await fx.respond()
  fx.emit('registered:Command+Shift+S')
  const work = fx.respond(request(region))
  await started; fx.emit('capture')
  assert.equal(captures(res).length, 0)
  finish(); assert.equal((await work).status, 204)
  fx.emit('capture'); assert.equal(captures(res).length, 1)
})
