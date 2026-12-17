import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')

// Mount the actual slot and shortcut with a minimal renderer; no native picker or clipboard access.
function fixture(lang = 'zh', {response, conversation, limits, ids = [], addAttachments} = {}) {
  const calls = [], notices = [], listeners = new Map(), cleanups = [], effects = [], requests = []
  let stream, ended = false
  const pending = []
  const decoder = new TextEncoder()
  const active = {current:null}
  const waiters = new Set()
  let plugin, render, menu, messages, nextId = 0
  const React = { useId: () => String(++nextId), useRef: value => ({current:value}),
    useState: value => [value, () => {}], useLayoutEffect: fn => effects.push(fn), useSyncExternalStore: (_, get) => get(),
    createElement(type, props, ...children) { return typeof type === 'function' ? type(props) : {type, props, children} } }
  const window = { __ModuleLoader__:{load: mod => { plugin = mod.factory(() => React) }},
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name, fn) => { assert.equal(listeners.get(name), fn); listeners.delete(name) } }
  runInNewContext(source, { window, document:{get activeElement() {return active.current}}, TextDecoder, setTimeout, clearTimeout,
    location:new URL('http://localhost'), navigator:{platform:'MacIntel'}, File, AbortController,
    fetch: async (url, opts) => {
      if (url.endsWith('/events')) {
        stream = {read: () => ended ? Promise.resolve({done:true}) : new Promise(resolve => { if (pending.length) resolve(pending.shift()); else waiters.add(resolve) }),
          async cancel() {ended = true; for (const resolve of waiters) resolve({done:true}); waiters.clear()} }
        opts.signal.addEventListener('abort', () => stream.cancel(), {once:true})
        return {ok:true, body:{getReader: () => stream}}
      }
      calls.push(url); requests.push(opts); return response ?? {status:204}
    } })
  plugin.apply({ get: key => key === 'conversation' ? conversation : undefined, effect: fn => cleanups.push(fn()), locale:{register: (_, m) => { messages = m }, bind: () => key => messages[lang][key]},
    contextMenus:{active:{subscribe() {}, getSnapshot: () => null}, register(m) { menu = m }, notify(text) { notices.push(text) }},
    slots:{inject: (_, fn) => fn(), register: (_, fn) => { render = fn }} })
  function mount(blocked = false) {
    const tree = render({sessionId:'s' + nextId, useAccess: () => !blocked, inputActions:{addAttachments},
      useProjection: key => key === 'imageLimits' ? limits : undefined, useInput: fn => fn({phase:'plain', attachmentIds:ids}), useSession: fn => fn({})})
    const {props} = tree.children.at(-1)
    let focuses = 0
    const editor = {getClientRects: () => [1], closest: () => null, focus() {focuses++}}
    const card = {contains: el => el === props.ref.current, querySelector: () => editor}
    props.ref.current = {isConnected:true, closest: () => card, disabled:props.disabled}
    cleanups.push(...effects.splice(0).map(fn => fn()))
    return {card, props, get focuses() {return focuses}}
  }
  async function global(event = {type:'capture',token:'native-once'}) {
    const frame = {value:decoder.encode(`data: ${JSON.stringify(event)}\n\n`), done:false}
    const resolve = [...waiters][0]
    if (resolve) { waiters.delete(resolve); resolve(frame) } else pending.push(frame)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  return {calls, notices, requests, listeners, global, active, mount, menu, dispose: () => cleanups.reverse().forEach(fn => fn?.())}
}

test('hover advertises the region shortcut in both languages; menu still offers window capture', async () => {
  for (const lang of ['zh','en']) {
    const fx = fixture(lang), {props} = fx.mount()
    assert.match(props.title, /⌘⇧S/); assert.equal(props['aria-keyshortcuts'], 'Meta+Shift+S')
    const actions = fx.menu.resolve({id:'1'}); assert.deepEqual(Array.from(actions, a => a.id), ['region','window'])
    await actions[1].run(); assert.deepEqual(fx.calls, ['/api/composer-capture/window']); fx.dispose()
  }
})

test('system stream starts a region without window keydown and ignores malformed events', async () => {
  const fx = fixture(); fx.mount()
  assert.equal(fx.listeners.has('keydown'), false)
  for (const event of [null, {type:'capture'}, {type:'capture',token:3}, {type:'capture',token:''}, {type:'other',token:'x'}]) await fx.global(event)
  assert.equal(fx.calls.length, 0)
  await fx.global(); assert.deepEqual(fx.calls, ['/api/composer-capture/region'])
  assert.equal(fx.requests[0].headers['X-DSH-Capture-Token'], 'native-once')
  fx.dispose(); await fx.global(); assert.equal(fx.calls.length, 1)
})

test('multiple composers select the remembered editable focus, even with DSH in background', async () => {
  const fx = fixture(), editable = fx.mount(), blocked = fx.mount(true)
  fx.active.current = {closest: selector => selector === '[data-composer-card]' ? blocked.card : null}
  await fx.global(); assert.equal(fx.calls.length, 0)
  fx.active.current = {closest: selector => selector === '[data-composer-card]' ? editable.card : null}
  await fx.global(); assert.deepEqual(fx.calls, ['/api/composer-capture/region']); fx.dispose()
})

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNwSznxHwAE2AJygqOOzQAAAABJRU5ErkJggg==', 'base64')
function captureFixture(overrides = {}) {
  const created = [], released = [], added = []
  const fx = fixture('en', {response:new Response(png, {headers:{'Content-Type':'image/png'}}),
    conversation:{createDrafts(sessionId, [file], upload) { created.push({sessionId, file, upload}); return [{kind:'image', id:'shot'}] },
      releaseDraftAttachments(drafts) { released.push(...drafts) }, resolveDraftAttachments() { return [{kind:'image',file:{size:20}}] }},
    addAttachments(ids) { added.push(...ids); return true }, ...overrides})
  fx.mount()
  return {...fx, created, released, added, capture: () => fx.menu.resolve({id:'1'})[0].run()}
}

test('successful screenshot attaches the exact PNG to this session without pre-upload or synthetic paste', async () => {
  const fx = captureFixture(); await fx.capture()
  assert.deepEqual(fx.calls, ['/api/composer-capture/region']); assert.deepEqual(fx.added, ['shot']); assert.deepEqual(fx.notices, [])
  const [{sessionId, file, upload}] = fx.created
  assert.equal(sessionId, 's0'); assert.equal(upload, false); assert.equal(file.type, 'image/png'); assert.match(file.name, /^screenshot-region-.*\.png$/)
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png); assert.deepEqual(fx.released, []); fx.dispose()
})

test('a composer locked during capture releases only the newly allocated image', async () => {
  const fx = captureFixture({addAttachments: () => false}); await fx.capture()
  assert.deepEqual(fx.released.map(d => d.id), ['shot']); assert.match(fx.notices[0], /not attached/); fx.dispose()
})

test('projected type, count, individual and combined image budgets are checked before allocating drafts', async () => {
  const base = {mediaTypes:['image/png'], maxImagesPerMessage:2, maxImageBytes:png.length, maxMessageImageBytes:png.length + 20}
  for (const [override, reason] of [[{mediaTypes:[]}, /does not accept PNG/], [{maxImagesPerMessage:1}, /Image limit/],
    [{maxImageBytes:png.length-1}, /Image too large/], [{maxMessageImageBytes:png.length+19}, /too large together/]]) {
    const fx = captureFixture({ids:['existing'], limits:{...base, ...override}}); await fx.capture()
    assert.deepEqual(fx.created, []); assert.deepEqual(fx.added, []); assert.match(fx.notices[0], reason); fx.dispose()
  }
  const fx = captureFixture({ids:['existing'], limits:base}); await fx.capture(); assert.deepEqual(fx.added, ['shot']); fx.dispose()
})

test('clipboard failure still attaches, and a failed draft is not reported as a screen-recording error', async () => {
  const copyFailed = captureFixture({response:new Response(png, {headers:{'Content-Type':'image/png','X-DSH-Capture-Copied':'0'}})})
  await copyFailed.capture(); assert.deepEqual(copyFailed.added, ['shot']); assert.deepEqual(copyFailed.notices, ['Could not copy the screenshot to the clipboard.']); copyFailed.dispose()
  const noService = captureFixture({conversation:undefined}); await noService.capture(); assert.match(noService.notices[0], /not attached/); noService.dispose()
})

test('global capture attaches exact PNG without focusing the background DSH editor', async () => {
  const fx = captureFixture(); const seat = fx.mount()
  fx.active.current = {closest: selector => selector === '[data-composer-card]' ? seat.card : null}
  await fx.global()
  for (let i = 0; i < 30; i++) await Promise.resolve()
  assert.deepEqual(fx.added, ['shot']); assert.equal(seat.focuses, 0)
  assert.equal(fx.requests[0].headers['X-DSH-Capture-Token'], 'native-once')
  fx.dispose()
})
