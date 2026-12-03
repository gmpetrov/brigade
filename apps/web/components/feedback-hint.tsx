'use client'
// The sidebar's card that points at Give feedback: above Connect apps, until its ✕ or once it
// showed the way. A click on it opens the member's menu (the photo's) and a pointer glides from
// the click to the menu's Give feedback line, which lights up as if hovered, so they learn where
// it lives. Closing the menu after that, or giving feedback from anywhere, puts the card away for
// good in this browser.
import { MessageCircle, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { FEEDBACK_OPEN_EVENT } from '@/components/feedback'
import { Hint } from '@/components/ui/tooltip'
import { DEMO } from '@/lib/demo/flag'

const DISMISSED_KEY = 'brigade.feedbackHint.dismissed'

type Point = { x: number; y: number }

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Whether the card shows, and the pointer's start while it plays. `start` from the card's click,
 * `end` when the menu closes: once it played, the card is gone for good.
 */
export function useFeedbackHint(allowed: boolean) {
  // Hidden until the browser's choice is read, so a dismissed card never flashes.
  const [dismissed, setDismissed] = useState(true)
  const [from, setFrom] = useState<Point | null>(null)

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(DISMISSED_KEY) === '1')
    } catch {
      setDismissed(false)
    }
  }, [])

  const dismiss = useCallback(() => {
    setDismissed(true)
    setFrom(null)
    try {
      localStorage.setItem(DISMISSED_KEY, '1')
    } catch {}
  }, [])

  // Found Give feedback on their own: the card has nothing left to show.
  useEffect(() => {
    window.addEventListener(FEEDBACK_OPEN_EVENT, dismiss)
    return () => window.removeEventListener(FEEDBACK_OPEN_EVENT, dismiss)
  }, [dismiss])

  const end = useCallback(() => {
    if (from) dismiss()
  }, [from, dismiss])

  return { visible: allowed && !DEMO && !dismissed, from, start: setFrom, end, dismiss }
}

/** The card itself, at the foot of the sidebar; none when the sidebar is folded to icons. */
export function FeedbackHintCard({
  onShow,
  onDismiss,
}: {
  onShow: (from: Point) => void
  onDismiss: () => void
}) {
  return (
    <div className="relative mx-2 group-data-[collapsible=icon]:hidden">
      <button
        type="button"
        onClick={(e) => {
          // From the keyboard there is no pointer: start from the card's middle.
          const box = e.currentTarget.getBoundingClientRect()
          const keyboard = e.clientX === 0 && e.clientY === 0
          onShow(
            keyboard
              ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
              : { x: e.clientX, y: e.clientY },
          )
        }}
        className="bg-card hover:bg-accent/40 focus-visible:ring-sidebar-ring flex w-full flex-col gap-1 rounded-lg border p-3 pr-9 text-left text-sm transition-colors outline-none focus-visible:ring-2"
      >
        <span className="flex items-center gap-2 font-semibold">
          <MessageCircle className="text-primary size-4 shrink-0" aria-hidden />
          Tell us what you think
        </span>
        <span className="text-muted-foreground text-[0.8125rem] leading-snug">
          Ideas, bugs, frustrations: it goes straight to the team.
        </span>
      </button>
      <Hint label="Dismiss">
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-sidebar-ring absolute top-2 right-2 flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-2"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </Hint>
    </div>
  )
}

/** When the pointer leaves the click, how long it travels, and how long it stays on the line. */
const DEPART_MS = 350
const TRAVEL_MS = 900
const STAY_MS = 1500

/**
 * The pointer: from the card's click to the target (the menu's Give feedback line), where it
 * clicks and focuses the line, which highlights it as a hover would. With reduced motion, the
 * line is only focused.
 */
export function FeedbackPointer({
  from,
  target,
}: {
  from: Point
  target: RefObject<HTMLElement | null>
}) {
  const [at, setAt] = useState(from)
  const [phase, setPhase] = useState<'start' | 'travel' | 'press' | 'shown' | 'gone'>('start')
  const timers = useRef<number[]>([])

  useEffect(() => {
    const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms))
    const focus = () => target.current?.focus({ preventScroll: true })
    if (reducedMotion()) {
      setPhase('gone')
      later(focus, 150)
    } else {
      later(() => {
        const box = target.current?.getBoundingClientRect()
        if (!box) return setPhase('gone')
        setAt({ x: box.left + Math.min(box.width * 0.5, 120), y: box.top + box.height * 0.55 })
        setPhase('travel')
      }, DEPART_MS)
      later(() => {
        focus()
        setPhase('press')
      }, DEPART_MS + TRAVEL_MS)
      later(() => setPhase('shown'), DEPART_MS + TRAVEL_MS + 160)
      later(() => setPhase('gone'), DEPART_MS + TRAVEL_MS + STAY_MS)
    }
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [target])

  if (phase === 'gone') return null
  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 left-0 z-[60]"
      style={{
        transform: `translate(${at.x}px, ${at.y}px)`,
        transition:
          phase === 'travel' ? `transform ${TRAVEL_MS}ms cubic-bezier(0.6, 0, 0.3, 1)` : undefined,
      }}
    >
      {(phase === 'press' || phase === 'shown') && (
        <span className="border-primary absolute -top-3 -left-3 size-6 animate-ping rounded-full border-2 [animation-iteration-count:2]" />
      )}
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        className="origin-top-left drop-shadow transition-transform duration-150"
        style={{ transform: phase === 'press' ? 'scale(0.85)' : undefined }}
      >
        <path
          d="M4 2l16 11-7 1.5L9.5 21z"
          fill="white"
          stroke="black"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    </div>,
    document.body,
  )
}
