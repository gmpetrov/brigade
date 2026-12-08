'use client'
import { DemoMachine } from '@/components/demo-machine'
import { DEMO } from '@/lib/demo/flag'
import '@xterm/xterm/css/xterm.css'
import { ApiToBrowser } from '@brigade/contracts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepAlive, liveSocket } from '@/lib/live-socket'

/** Its size inside the computer view, and before a filling one is measured. */
const COLS = 110
const ROWS = 28
/** What the API takes (TerminalCols, TerminalRows in @brigade/contracts). */
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(n)))

/**
 * A shell in the thread's directory: on the workspace computer as the teammate's user, on the
 * member's own computer as them.
 */
function LiveTerminal({
  sessionId,
  onExit,
  actions,
  fill = false,
  title = 'Terminal',
}: {
  sessionId: string
  /** The shell ended (`exit`, or the computer closed it). */
  onExit?: () => void
  /** At the end of its title row: a close button, say. */
  actions?: ReactNode
  /**
   * Fill its parent, which gives it its size: no title row, and the shell takes the size it
   * shows, again whenever it changes. Read once, as it opens.
   */
  fill?: boolean
  /** Its title row's text. */
  title?: string
}) {
  const host = useRef<HTMLDivElement>(null)
  const exited = useRef(onExit)
  exited.current = onExit
  const fills = useRef(fill)
  const [state, setState] = useState<'connecting' | 'open' | 'closed'>('connecting')

  useEffect(() => {
    let disposed = false
    let socket: WebSocket | undefined
    let alive: (() => void) | undefined
    let term: import('@xterm/xterm').Terminal | undefined
    let observer: ResizeObserver | undefined
    let frame = 0
    const terminalId = crypto.randomUUID()
    /** The size the shell was last given; set once it answered, so a resize finds it open. */
    let sent = { cols: COLS, rows: ROWS }
    let live = false

    const send = (message: object) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    /** Tell the shell the size shown, once it is open and when it changed. */
    const sync = () => {
      if (!term || !live || (term.cols === sent.cols && term.rows === sent.rows)) return
      sent = { cols: term.cols, rows: term.rows }
      send({ type: 'terminal.resize', terminalId, ...sent })
    }

    void Promise.all([
      import('@xterm/xterm'),
      fills.current ? import('@xterm/addon-fit') : Promise.resolve(null),
    ]).then(([{ Terminal: XTerm }, addon]) => {
      if (disposed || !host.current) return
      term = new XTerm({
        cols: COLS,
        rows: ROWS,
        convertEol: false,
        fontSize: 13,
        cursorBlink: true,
      })
      term.open(host.current)
      const fit = addon ? new addon.FitAddon() : undefined
      /** The size its box holds, within what the API takes. */
      const measure = () => {
        // Hidden (another tab in front, or its thread away): its size stays as it was.
        if (!host.current?.offsetWidth || !host.current.offsetHeight) return
        const size = fit?.proposeDimensions()
        if (!term || !size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return
        const cols = clamp(size.cols, 20, 400)
        const rows = clamp(size.rows, 5, 200)
        if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows)
      }
      if (fit) {
        term.loadAddon(fit)
        measure()
        // At most once a frame, however often its box changes while dragged.
        observer = new ResizeObserver(() => {
          if (frame) return
          frame = requestAnimationFrame(() => {
            frame = 0
            measure()
            sync()
          })
        })
        observer.observe(host.current)
      }
      sent = { cols: term.cols, rows: term.rows }
      socket = liveSocket()
      alive = keepAlive(socket)
      socket.onopen = () => send({ type: 'terminal.open', terminalId, sessionId, ...sent })
      socket.onmessage = (event) => {
        const parsed = ApiToBrowser.safeParse(JSON.parse(String(event.data)))
        if (!parsed.success) return
        const message = parsed.data
        if (message.type === 'terminal.output' && message.terminalId === terminalId) {
          setState('open')
          term!.write(message.data)
          // The shell answers: a size changed meanwhile reaches it now.
          if (!live) {
            live = true
            sync()
          }
        } else if (message.type === 'terminal.exit' && message.terminalId === terminalId) {
          live = false
          setState('closed')
          term!.write('\r\n[terminal closed]\r\n')
          exited.current?.()
        }
      }
      socket.onclose = () => {
        live = false
        setState('closed')
      }
      term.onData((data) => send({ type: 'terminal.input', terminalId, data }))
    })

    return () => {
      disposed = true
      observer?.disconnect()
      if (frame) cancelAnimationFrame(frame)
      send({ type: 'terminal.close', terminalId })
      alive?.()
      socket?.close()
      term?.dispose()
    }
  }, [sessionId])

  if (fill)
    return (
      <div className="relative flex h-full w-full min-h-0 min-w-0 flex-col bg-black">
        {/* Its keys go to the shell, Escape included: no panel closes on it. */}
        <div ref={host} data-keyboard className="min-h-0 min-w-0 flex-1 overflow-hidden p-1.5" />
        {state === 'connecting' && (
          <div className="pointer-events-none absolute left-3 top-2 text-xs text-neutral-400">
            Starting the computer if needed…
          </div>
        )}
      </div>
    )

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center gap-2 text-sm text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {title}{' '}
          {state === 'connecting'
            ? '(starting the computer if needed…)'
            : state === 'closed'
              ? '(closed)'
              : ''}
        </span>
        {actions}
      </div>
      {/* Black to match xterm's own default background. */}
      {/* Its keys go to the shell, Escape included: no panel closes on it. */}
      <div ref={host} data-keyboard className="overflow-x-auto rounded-lg bg-black p-1.5" />
    </div>
  )
}

/** In the demo, what it would show: there is no computer behind it (components/demo-machine.tsx). */
export function Terminal(props: Parameters<typeof LiveTerminal>[0]) {
  return DEMO ? <DemoMachine what="terminal" /> : <LiveTerminal {...props} />
}
