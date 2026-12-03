// A Markdown file a thread names that is not in the library: in a teammate's working folder on
// its computer, or given to the thread. It opens in the document panel like a library document
// (components/document-panel.tsx), in the same editor, and saves back to the computer
// (components/thread-file-view.tsx).
import type { EditTarget, ThreadFile } from '@brigade/contracts'

export type ThreadFileTarget = {
  kind: 'thread_file'
  threadId: string
  /** Whose working folder it is in; unset for a file given to the thread. */
  teammateId?: string
  /** Relative to that folder, or as the thread names a file given to it. */
  path: string
}

/** What the document panel opens: a library or memory document, or a thread's file. */
export type DocumentTarget = EditTarget | ThreadFileTarget

export const isThreadFile = (target: DocumentTarget): target is ThreadFileTarget =>
  target.kind === 'thread_file'

/** Opens in the document panel rather than the file panel: a Markdown file read whole as text. */
export const opensAsDocument = (file: ThreadFile) =>
  file.contentType === 'text/markdown' &&
  file.text !== undefined &&
  (file.source === 'thread' || file.source === 'attachment')

/** The file's target, as read from `path` in `threadId`. */
export const threadFileTarget = (
  threadId: string,
  file: ThreadFile,
  path: string,
): ThreadFileTarget => ({
  kind: 'thread_file',
  threadId,
  ...(file.source === 'thread' && file.teammateId ? { teammateId: file.teammateId } : {}),
  path: file.source === 'thread' ? file.path : path,
})

/** Reads it as the file panel does: GET /threads/:id/file. */
export const threadFileQuery = (target: ThreadFileTarget) =>
  `/threads/${target.threadId}/file?${new URLSearchParams({
    path: target.path,
    ...(target.teammateId ? { teammateId: target.teammateId } : {}),
  })}`

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/

/**
 * A file's YAML front matter (a skill's name and description, say), which the editor has no
 * block for: kept aside while it is edited, and written back in front of it as it was.
 */
export function splitFrontMatter(text: string): { front: string; body: string } {
  const match = FRONT_MATTER.exec(text)
  if (!match) return { front: '', body: text }
  return {
    front: match[0].endsWith('\n') ? match[0] : `${match[0]}\n`,
    body: text.slice(match[0].length),
  }
}

/**
 * The text to write for what the editor holds: the front matter it was opened with, then the
 * body, ending with a newline when the file did.
 */
export function joinFrontMatter(front: string, body: string, endsWithNewline: boolean) {
  const text = front + body
  if (endsWithNewline && !text.endsWith('\n')) return `${text}\n`
  return text
}
