'use client'
// What a project's chat asks and offers its owner about its tasks (docs/project-chat.md): the
// question a paused task waits on, answered in a line, and the goals its lead suggests, started in
// one click. Either is a message of theirs in the chat, which its lead reads like any other.
import type { SuggestedGoal } from '@brigade/contracts'
import { Lightbulb, X } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'

/** Write in the chat about one of its tasks; the same id when tried again, so it goes once. */
function useTaskMessage(chatId: string) {
  const sending = useRef<{ key: string; id: string } | undefined>(undefined)
  return (taskId: string, text: string) => {
    const key = `${taskId}:${text}`
    if (sending.current?.key !== key)
      sending.current = { key, id: `task-${Date.now().toString(36)}` }
    return api(`/threads/${chatId}/messages`, {
      body: { text, projectTask: taskId, messageId: sending.current.id },
    })
  }
}

/** The answer to what a task waits on, or its question set aside: the task is then on hold. */
export function TaskAnswer({
  chatId,
  task,
  onSent,
  onSetAside,
}: {
  chatId: string
  task: { id: string; goal: string }
  onSent: () => unknown
  onSetAside: () => unknown
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const send = useTaskMessage(chatId)
  const run = async (action: () => Promise<unknown>, then?: () => unknown) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      await then?.()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const answer = text.trim()
    // Which question it answers: read in the chat, a bare "yes" says nothing.
    if (answer) void run(() => send(task.id, `About “${task.goal}”: ${answer}`), onSent)
  }
  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label={`Answer about ${task.goal}`}
          className="h-8 min-w-40 flex-1 rounded-lg bg-muted px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
          placeholder="Your answer"
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
        />
        <Button size="sm" disabled={busy || !text.trim()}>
          Send
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          tooltip="Put the task on hold until you ask for it"
          onClick={() => void run(async () => onSetAside())}
        >
          Not now
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      )}
    </form>
  )
}

/** The goals the chat's lead suggests, above its box: nothing is done on one before Start. */
export function SuggestedGoals({
  chatId,
  goals,
  held,
  onChange,
}: {
  chatId: string
  goals: SuggestedGoal[]
  held?: boolean
  onChange: () => unknown
}) {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState('')
  const send = useTaskMessage(chatId)
  if (!goals.length) return null
  const run = async (id: string, action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(id)
    setError('')
    try {
      await action()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      await onChange()
      setBusy(undefined)
    }
  }
  return (
    <section aria-label="Suggested goals" className="mb-2 flex flex-col gap-1">
      <p className="flex items-center gap-2 px-2 text-sm font-medium">
        <Lightbulb aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        Suggested next
      </p>
      <ul className="flex max-h-[30vh] flex-col gap-1 overflow-y-auto">
        {goals.map((g) => (
          <li key={g.id} className="flex items-center gap-2 rounded-xl bg-muted/60 py-2 pr-2 pl-3">
            <span className="min-w-0 flex-1" title={`Expected: ${g.expected}`}>
              <span className="block text-sm font-medium wrap-anywhere">{g.goal}</span>
              <span className="line-clamp-2 text-xs text-muted-foreground">{g.why}</span>
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!!busy || held}
              aria-label={`Start ${g.goal}`}
              onClick={() =>
                void run(g.id, () =>
                  send(g.id, `Start the goal you suggested: “${g.goal}”. Expected: ${g.expected}`),
                )
              }
            >
              Start
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={!!busy || held}
              tooltip="Not interested"
              aria-label={`Decline ${g.goal}`}
              onClick={() =>
                void run(g.id, () =>
                  api(`/threads/${chatId}/chat/tasks/${g.id}`, {
                    body: { version: g.version, action: 'decline' },
                  }),
                )
              }
            >
              <X aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="px-2 text-sm text-destructive-text">
          {error}
        </p>
      )}
    </section>
  )
}
