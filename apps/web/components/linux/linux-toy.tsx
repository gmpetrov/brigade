'use client'
import '@xterm/xterm/css/xterm.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator } from '@/components/ui/activity-indicator'
import { c, Icon } from '@/components/landing/parts'
import s from './linux.module.css'

// A real Linux kernel in the visitor's tab (unkernel: Linux compiled to WebAssembly, its own
// software CPU running unmodified aarch64 programs), booted on its base shell (busybox), with
// nothing to download but the kernel. Nothing leaves the tab: no network, no disk, so every
// load boots a fresh machine. The game: break it. Once the shell can no longer run programs
// (`rm -rf /`) or the kernel stops (a panic, `poweroff`), the page says how long it lasted and
// offers to post that on X.

const ROWS = 20
const FONT_SIZE = 13
const PAGE_URL = 'https://www.brigade.lol/linux'

/** The commands under the terminal, typed for whoever cannot or will not (on a phone). */
const COMMANDS = ['uname -a', 'ls /', 'cat /proc/cpuinfo', 'ps', 'rm -rf /'] as const

type Phase =
  | { kind: 'checking' }
  | { kind: 'unsupported'; problems: string[] }
  | { kind: 'booting'; loaded: number; total: number }
  | { kind: 'running' }
  | { kind: 'broken'; how: 'deleted' | 'panic' | 'halt'; seconds: number }
  | { kind: 'failed'; message: string }

/** What a broken machine's card and post say, by how it broke. */
const ENDINGS = {
  deleted: {
    title: 'You deleted Linux.',
    post: (t: string) =>
      `I just ran rm -rf / on a real Linux kernel inside my browser tab. It lasted ${t}. Your turn:`,
  },
  panic: {
    title: 'Kernel panic.',
    post: (t: string) =>
      `I made a real Linux kernel panic inside my browser tab in ${t}. Your turn:`,
  },
  halt: {
    title: 'You shut Linux down.',
    post: (t: string) =>
      `I shut down a real Linux kernel running inside my browser tab after ${t}. Your turn:`,
  },
} as const

const seconds = (n: number) => `${n.toFixed(1)} seconds`

/** How many columns of the terminal's font fit in `width` pixels. */
function columnsFor(width: number) {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return 80
  ctx.font = `${FONT_SIZE}px "IBM Plex Mono", monospace`
  const cell = ctx.measureText('M').width || 7.8
  return Math.max(36, Math.min(110, Math.floor((width - 24) / cell)))
}

/** The kernel said a program is gone: what `exec` rejects with once /bin is deleted. */
const isMissingProgram = (e: unknown) =>
  e instanceof Error && /No such file|not found/i.test(e.message)

export function LinuxToy() {
  const host = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  const send = useRef<((text: string) => void) | null>(null)

  useEffect(() => {
    let disposed = false
    let term: import('@xterm/xterm').Terminal | undefined
    let vm: import('unkernel/web').KernelInstance | undefined
    let poll: ReturnType<typeof setInterval> | undefined
    let observer: ResizeObserver | undefined
    let startedAt = 0
    let over = false

    const end = (how: 'deleted' | 'panic' | 'halt') => {
      if (over || disposed) return
      over = true
      clearInterval(poll)
      setPhase({ kind: 'broken', how, seconds: (performance.now() - startedAt) / 1000 })
    }

    void (async () => {
      const [{ checkSupport, createKernel }, { Terminal }] = await Promise.all([
        import('unkernel/web'),
        import('@xterm/xterm'),
      ])
      const support = await checkSupport()
      if (disposed) return
      if (!support.ok) return setPhase({ kind: 'unsupported', problems: support.problems })

      setPhase({ kind: 'booting', loaded: 0, total: 0 })
      vm = await createKernel({
        memoryMiB: 256,
        onProgress: (p) => {
          if (p.stage === 'download' && !disposed)
            setPhase({ kind: 'booting', loaded: p.done ? 0 : p.loaded, total: p.total })
        },
      })
      if (disposed) return void vm.stop()
      void vm.exited.then((r) => end(r.kind === 'halt' ? 'halt' : 'panic'))

      const cols = columnsFor(host.current!.clientWidth)
      term = new Terminal({
        cols,
        rows: ROWS,
        fontSize: FONT_SIZE,
        fontFamily: '"IBM Plex Mono", monospace',
        cursorBlink: true,
        theme: { background: '#0b0b0f', foreground: '#e7e7ea', cursor: '#a78bfa' },
      })
      term.open(host.current!)

      // An interactive shell, not a login one: the base system's profile would set its own prompt.
      const sh = await vm.spawn('/bin/sh', ['-i'], {
        cols,
        rows: ROWS,
        cwd: '/root',
        env: { PS1: '\x1b[1;35myou\x1b[0m@\x1b[1mlinux\x1b[0m:\\w# ' },
      })
      if (disposed) return
      const decoder = new TextDecoder()
      void sh.output.pipeTo(
        new WritableStream({
          write: (bytes) => term!.write(decoder.decode(bytes, { stream: true })),
        }),
      )
      term.onData((data) => void sh.write(data))
      send.current = (text) => {
        term!.focus()
        void sh.write(`${text}\r`)
      }

      observer = new ResizeObserver(() => {
        if (!host.current || !term) return
        const next = columnsFor(host.current.clientWidth)
        if (next === term.cols) return
        term.resize(next, ROWS)
        sh.resize(next, ROWS)
      })
      observer.observe(host.current!)

      term.write(
        '\x1b[2mA real Linux kernel, running in this tab. Nothing you do leaves it.\x1b[0m\r\n' +
          '\x1b[2mTry to break it.\x1b[0m\r\n\r\n',
      )
      startedAt = performance.now()
      setPhase({ kind: 'running' })
      term.focus()

      // Once /bin is gone, the guest can start no program: that is the machine deleted.
      poll = setInterval(() => {
        if (over || document.hidden) return
        vm!.exec('ls', ['/']).catch((e: unknown) => {
          if (isMissingProgram(e)) end('deleted')
        })
      }, 1500)
    })().catch((e: unknown) => {
      if (!disposed)
        setPhase({ kind: 'failed', message: e instanceof Error ? e.message : String(e) })
    })

    return () => {
      disposed = true
      clearInterval(poll)
      observer?.disconnect()
      send.current = null
      vm?.stop()
      term?.dispose()
    }
  }, [])

  const run = useCallback((command: string) => send.current?.(command), [])

  return (
    <div className={s.toy}>
      <div className={s.window}>
        <div className={s.bar}>
          <span className={s.dots} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className={s.title}>root@linux</span>
          <Timer phase={phase} />
        </div>
        <div className={s.screen}>
          <div ref={host} className={s.term} data-keyboard />
          <Overlay phase={phase} />
        </div>
      </div>
      <div className={s.commands} aria-label="Commands to try">
        {COMMANDS.map((command) => (
          <button
            key={command}
            type="button"
            className={`${s.command} ${command === 'rm -rf /' ? s.danger : ''}`}
            disabled={phase.kind !== 'running'}
            onClick={() => run(command)}
          >
            {command}
          </button>
        ))}
      </div>
    </div>
  )
}

/** How long the machine has been up, in the window's bar. */
function Timer({ phase }: { phase: Phase }) {
  const [now, setNow] = useState(0)
  const started = useRef(0)
  useEffect(() => {
    if (phase.kind !== 'running') return
    started.current = performance.now()
    const id = setInterval(() => setNow(performance.now() - started.current), 100)
    return () => clearInterval(id)
  }, [phase.kind])
  if (phase.kind === 'broken') return <span className={s.timer}>{phase.seconds.toFixed(1)} s</span>
  if (phase.kind !== 'running') return <span className={s.timer} />
  return <span className={s.timer}>up {(now / 1000).toFixed(1)} s</span>
}

/** Over the terminal: the boot, a browser that cannot run it, or the end of the machine. */
function Overlay({ phase }: { phase: Phase }) {
  if (phase.kind === 'running') return null
  if (phase.kind === 'checking' || phase.kind === 'booting') {
    const mb = (n: number) => (n / 1e6).toFixed(1)
    return (
      <div className={s.overlay}>
        <p className={s.status}>
          <ActivityIndicator label="Booting Linux" />
          {phase.kind !== 'booting' || phase.loaded === 0 || phase.loaded === phase.total
            ? 'Booting Linux'
            : phase.total > 0
              ? `Downloading Linux · ${mb(phase.loaded)} of ${mb(phase.total)} MB`
              : `Downloading Linux · ${mb(phase.loaded)} MB`}
        </p>
      </div>
    )
  }
  if (phase.kind === 'unsupported')
    return (
      <div className={s.overlay}>
        <div className={s.card}>
          <h2>This browser can’t run Linux yet.</h2>
          <p>
            It needs WebAssembly’s JavaScript Promise Integration: Chrome or Edge 137+, Firefox 153+
            or Safari 27+.
          </p>
        </div>
      </div>
    )
  if (phase.kind === 'failed')
    return (
      <div className={s.overlay}>
        <div className={s.card}>
          <h2>Linux didn’t boot.</h2>
          <p>{phase.message}</p>
          <button type="button" className={c('btn ink')} onClick={() => location.reload()}>
            Try again
          </button>
        </div>
      </div>
    )
  const ending = ENDINGS[phase.how]
  const lasted = seconds(phase.seconds)
  const post = new URL('https://x.com/intent/post')
  post.searchParams.set('text', ending.post(lasted))
  post.searchParams.set('url', PAGE_URL)
  return (
    <div className={`${s.overlay} ${s.dim}`}>
      <div className={s.card}>
        <h2>{ending.title}</h2>
        <p>
          It lasted <strong>{lasted}</strong>.
        </p>
        <div className={s.actions}>
          <a className={c('btn pri')} href={post.toString()} target="_blank" rel="noopener">
            Post your time on X
          </a>
          <button type="button" className={c('btn')} onClick={() => location.reload()}>
            <Icon name="refresh" />
            Boot it again
          </button>
        </div>
      </div>
    </div>
  )
}
