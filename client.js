window.__ModuleLoader__.load({
  id: '@liuaaaddxiaoer/dsh-composer-capture',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ns = 'composerCapture'
    const slot = 'conversation.input.right'
    const messages = {
      zh: {
        button: '截图', menu: '截图：选择区域或窗口；全局快捷键 ⌘⇧S 截取区域（其他应用前台也可用）', waiting: '截图中…',
        copyFailed: '未能复制截图到剪贴板。', pngDenied: '此会话不接受 PNG 截图。',
        tooMany: '图片数量已达上限，请先移除一张再截图。', totalTooLarge: '草稿中的图片总大小超限，请移除部分图片或缩小选区。',
        region: '区域截图', window: '窗口截图', cancelled: '已取消截图', notAdded:'截图未附到草稿。请检查输入框状态、附件数量及大小限制。',
        blocked: '当前输入框不可添加图片，请回到可编辑的草稿再试。',
        local_only: '请在本机 Mac 的 Harness 页面中截图。', browser_only: '请重新打开已登录的本机 Harness 页面。',
        unsupported: '此功能需要本机 macOS。', busy: '已有截图正在进行，请完成或按 Esc 取消。',
        timeout: '截图已超时，点击「截图」重试。', too_large: '图片太大，请改用区域截图并缩小选区。',
        capture_failed: '请在 macOS「系统设置 → 隐私与安全性 → 屏幕与系统录音」中允许 Harness 录制屏幕，再重试。',
        shortcut_failed: '全局快捷键注册失败，可能已被其他应用占用；截图按钮仍可使用。',
        invalid_shortcut: '快捷键请求已过期，请重新按 ⌘⇧S。',
        failed: '截图未完成，请重试；若持续失败，请检查 macOS 屏幕录制权限。',
      },
      en: {
        button: 'Screenshot', menu: 'Screenshot: choose a region or window; global ⌘⇧S captures a region, even from other apps', waiting: 'Capturing…',
        copyFailed: 'Could not copy the screenshot to the clipboard.', pngDenied: 'This session does not accept PNG screenshots.',
        tooMany: 'Image limit reached. Remove an image before capturing another.', totalTooLarge: 'The draft images are too large together. Remove an image or select a smaller area.',
        region: 'Capture region', window: 'Capture window', cancelled: 'Screenshot cancelled', notAdded:'Screenshot was not attached. Check the composer and its attachment limits.',
        blocked: 'This composer is not accepting images. Try again in an editable draft.',
        local_only: 'Open Harness on your local Mac to take a screenshot.', browser_only: 'Reopen the signed-in local Harness page.',
        unsupported: 'This feature requires a local Mac.', busy: 'A capture is already open. Finish it or press Esc.',
        timeout: 'Capture timed out. Choose Screenshot to try again.', too_large: 'Image too large. Choose Capture region and select a smaller area.',
        capture_failed: 'Allow screen recording for Harness in macOS System Settings → Privacy & Security → Screen & System Audio Recording, then retry.',
        shortcut_failed: 'The global shortcut could not be registered. Another app may be using it; the Screenshot button still works.',
        invalid_shortcut: 'The shortcut request expired. Press ⌘⇧S again.',
        failed: 'Capture did not finish. Retry and check macOS screen recording permission if it persists.',
      },
    }
    const css = `
      .dsh-composer-capture {display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:none;height:28px;min-width:28px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;font-weight:500;white-space:nowrap;cursor:pointer}
      .dsh-composer-capture:hover:not(:disabled),.dsh-composer-capture[aria-expanded="true"] {background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .dsh-composer-capture:focus-visible {outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
      .dsh-composer-capture:disabled {opacity:.55;cursor:default}
      @container (max-width:560px) {.dsh-composer-capture span {display:none}}
    `
    function Icon() {
      return h('svg', {width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
        h('path', {d:'M3 8V5a1 1 0 0 1 1-1h4m8 0h4a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-4m-8 0H4a1 1 0 0 1-1-1v-3'}),
        h('rect', {x:7.5,y:8.5,width:9,height:7,rx:1.2}))
    }
    function editorFor(button) {
      const card = button?.isConnected && button.closest('[data-composer-card]')
      const editor = card && card.querySelector('[data-composer-input][contenteditable="true"]')
      return editor && editor.getClientRects().length && !editor.closest('[inert],[hidden]') ? editor : null
    }
    function attachImage(conversation, sessionId, inputActions, {ids, limits}, blob, mode) {
      if (!sessionId || !inputActions?.addAttachments || !conversation?.createDrafts || !conversation.releaseDraftAttachments || !conversation.resolveDraftAttachments) throw new Error('notAdded')
      if (limits) {
        const images = conversation.resolveDraftAttachments(ids ?? []).filter(item => item.kind === 'image')
        if (!limits.mediaTypes?.includes(blob.type)) throw new Error('pngDenied')
        if (images.length + 1 > limits.maxImagesPerMessage) throw new Error('tooMany')
        if (blob.size > limits.maxImageBytes) throw new Error('too_large')
        if (images.reduce((sum, item) => sum + item.file.size, blob.size) > limits.maxMessageImageBytes) throw new Error('totalTooLarge')
      }
      const file = new File([blob], `screenshot-${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`, {type:'image/png'})
      // Native inline image draft: the composer sends these exact bytes at submit, without a separate upload receipt.
      const drafts = conversation.createDrafts(sessionId, [file], false)
      try {
        if (drafts?.length !== 1 || drafts[0]?.kind !== 'image' || !inputActions.addAttachments([drafts[0].id])) throw new Error('notAdded')
      } catch (err) { if (drafts?.length) conversation.releaseDraftAttachments(drafts); throw err }
    }
    return {
      inject: ['locale', 'slots', 'contextMenus', 'conversation'],
      apply(ctx) {
        const desktop = location.protocol === 'dsh-app:' && location.host === 'app'
        const menus = ctx.contextMenus
        const seats = new Map()
        ctx.effect(() => ctx.locale.register(ns, messages), 'screenshot: locale')
        const t = ctx.locale.bind(ns)
        ctx.effect(() => menus.register({
          id:'composer-capture-actions', target:ns, order:0,
          resolve({id}) {
            return seats.has(id) ? ['region','window'].map(mode => ({id:mode,label:t(mode),run:() => {
              const current = seats.get(id)
              return current ? current.start(mode) : menus.notify(t('blocked'))
            }})) : []
          },
        }), 'screenshot: menu')
        function Button({sessionId, useInput, useSession, useAccess, useProjection, inputActions}) {
          const id = React.useId()
          const button = React.useRef(null)
          const request = React.useRef(null)
          const [busy, setBusy] = React.useState(false)
          const phase = useInput(s => s.phase)
          const ids = useInput(s => s.attachmentIds)
          const limits = useProjection('imageLimits')
          const intake = React.useRef({ids, limits})
          React.useLayoutEffect(() => { intake.current = {ids, limits} }, [ids, limits])
          const child = useSession(s => s.subagent?.address?.mode ?? null)
          const allowed = useAccess('fileUploads/upload') !== false
          const blocked = !allowed || (child !== null && child !== 'continuable') || !['plain','claimed'].includes(phase)
          const selected = React.useSyncExternalStore(menus.active.subscribe, menus.active.getSnapshot)
          const expanded = selected?.kind === ns && selected.value?.id === id
          // Unmount (including a Session change) aborts both the request and the native picker.
          function closeOwnMenu() {
            const active = menus.active.getSnapshot()
            if (active?.kind === ns && active.value?.id === id) menus.close()
          }
          React.useLayoutEffect(() => () => {
            request.current?.abort(); request.current = null
            closeOwnMenu()
          }, [sessionId, id])
          React.useLayoutEffect(() => {
            if (blocked) {
              closeOwnMenu()
              if (request.current) { request.current.abort(); menus.notify(t('blocked')) }
            }
            async function start(mode, token) {
              if (blocked) { menus.notify(t('blocked')); return }
              if (request.current) return
              const editor = editorFor(button.current)
              if (!editor) { menus.notify(t('blocked')); return }
              const op = new AbortController()
              request.current = op
              setBusy(true)
              try {
                const res = await fetch(`/api/composer-capture/${mode}`, {
                  method:'POST', credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
                  headers:{'X-DSH-Composer-Capture':'1', 'X-DSH-Capture-Language':t('button') === messages.en.button ? 'en' : 'zh',
                    ...(desktop ? {'X-DSH-Capture-Client':'desktop'} : {}),
                     ...(token ? {'X-DSH-Capture-Token':token} : {})}, signal:op.signal,
                })
                if (op.signal.aborted) return
                if (res.status === 204) { menus.notify(t('cancelled'), true); return }
                if (!res.ok) {
                  const obj = await res.json().catch(() => null)
                  throw new Error(Object.hasOwn(messages.en, obj?.code) ? obj.code : 'failed')
                }
                const blob = await res.blob()
                if (op.signal.aborted) return
                if (blob.type !== 'image/png' || !blob.size) throw new Error('failed')
                if (res.headers.get('X-DSH-Capture-Copied') === '0') menus.notify(t('copyFailed'))
                if (editorFor(button.current) !== editor) throw new Error('blocked')
                try { attachImage(ctx.get('conversation'), sessionId, inputActions, intake.current, blob, mode) }
                catch (err) { throw new Error(Object.hasOwn(messages.en, err?.message) ? err.message : 'notAdded') }
                if (!token) editor.focus({preventScroll:true})
              } catch (err) {
                if (!op.signal.aborted) menus.notify(t(Object.hasOwn(messages.en, err?.message) ? err.message : 'failed'))
              } finally {
                if (request.current === op) { request.current = null; setBusy(false) }
              }
            }
            seats.set(id, { button:button.current, start })
            return () => { seats.delete(id) }
          }, [id, sessionId, blocked, inputActions])
          const onClick = e => {
            e.stopPropagation()
            if (expanded) { menus.close(); return }
            if (!editorFor(button.current)) { menus.notify(t('blocked')); return }
            e.currentTarget.focus({preventScroll:true})
            const rect = e.currentTarget.getBoundingClientRect()
            menus.open({kind:ns, value:{id}}, {x:rect.left, y:rect.bottom}, {button:id})
          }
          return h(React.Fragment, null, h('style', null, css), h('button', {
            ref:button, type:'button', className:'dsh-composer-capture', title:t(busy ? 'waiting' : 'menu'),
            'data-context-menu-trigger':'', 'aria-label':t(busy ? 'waiting' : 'menu'), 'aria-haspopup':'menu',
            'aria-expanded':expanded, 'aria-busy':busy, 'aria-keyshortcuts':'Meta+Shift+S', disabled:blocked || busy, onClick,
            onPointerDown:e => e.stopPropagation(),
          }, h(Icon), h('span', null,t(busy ? 'waiting' : 'button'))))
        }
        const local = ['127.0.0.1','localhost','[::1]'].includes(location.hostname) && /^https?:$/.test(location.protocol)
        const mac = /Mac/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '') && !(navigator.maxTouchPoints > 1 && /iPad|Mobile/.test(navigator.userAgent))
        if ((desktop || local) && mac) {
          ctx.slots.inject(slot, () => ctx.slots.register({name:slot,id:'composer-capture',order:39,locale:ns,label:() => t('button')},
            props => h(Button, {...props,key:props.sessionId})))
          ctx.effect(() => {
            const op = new AbortController()
            let retry = null
            let reader = null
            let warned = false
            function dispatch(event) {
              if (event?.type === 'ready') {
                if (event.error && !warned) { warned = true; menus.notify(t('shortcut_failed')) }
                if (event.registered) warned = false
                return
              }
              if (event?.type !== 'capture' || typeof event.token !== 'string' || !event.token) return
              const target = document.activeElement
              if (target?.closest?.('dialog[open],[aria-modal="true"]')) return
              const card = target?.closest?.('[data-composer-card]')
              const candidates = [...seats.values()].filter(({button}) => !button?.disabled && (!card || card.contains(button)) && editorFor(button))
              if (candidates.length !== 1) { menus.notify(t('blocked')); return }
              if (menus.active.getSnapshot()?.kind === ns) menus.close()
              void candidates[0].start('region', event.token)
            }
            async function subscribe() {
              try {
                const res = await fetch('/api/composer-capture/events', {
                  method:'POST', credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
                  headers:{'X-DSH-Composer-Capture':'1', ...(desktop ? {'X-DSH-Capture-Client':'desktop'} : {})}, signal:op.signal,
                })
                if (!res.ok || !res.body?.getReader) throw new Error('shortcut_stream')
                reader = res.body.getReader()
                const decoder = new TextDecoder()
                let buffer = ''
                while (!op.signal.aborted) {
                  const {value, done} = await reader.read()
                  if (done) break
                  buffer += decoder.decode(value, {stream:true})
                  if (buffer.length > 65536) throw new Error('shortcut_stream_limit')
                  let end
                  while ((end = buffer.indexOf('\n\n')) !== -1) {
                    const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2)
                    const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
                    if (data && !op.signal.aborted) {
                      try { dispatch(JSON.parse(data)) } catch { /* Ignore malformed stream frames. */ }
                    }
                  }
                }
              } catch { /* Host reloads disconnect the stream; reconnect without interrupting the draft. */ }
              finally {
                await reader?.cancel().catch(() => {})
                reader = null
                if (!op.signal.aborted) retry = setTimeout(subscribe, 1500)
              }
            }
            void subscribe()
            return () => { op.abort(); clearTimeout(retry); void reader?.cancel().catch(() => {}) }
          }, 'screenshot: global shortcut')
        }
      },
    }
  },
})
