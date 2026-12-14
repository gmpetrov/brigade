// Calls Brigade keeps waiting for a person's approval (the API's HeldCall) whose tool returned
// without their result: the connection dropped while the call waited (STILL_WAITING). A new
// session that carries the thread on (a switch of account, of harness, a lost conversation) is
// told only what was said, never the calls made: told none of these, it made the same call again
// in its own words, and the person had two emails to approve for one reply (Dec 14).

/**
 * What the teammate's tool says of a call that waited on a person when the connection dropped:
 * the API keeps it with its ticket, makes it once someone decides, and tells the thread.
 */
export const STILL_WAITING =
  'This is still waiting for a person to approve it (its ticket is open). Do not make the call again: ' +
  'once they decide, Brigade makes it and its result comes to this thread as a message. End your turn, ' +
  'or go on with work that does not depend on it.'

/** A call kept waiting for a person, as a new session is told it. */
export type HeldNote = { toolCallId: string; toolName: string; input: unknown; at: string }

/** The newest kept: older ones were decided long ago or will not be. */
export const HELD_KEPT = 10
/** Kept this long: a ticket left open longer is unlikely to be the work under way. */
export const HELD_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** The most of a call's input a handoff quotes. */
const INPUT_CHARS = 400

/** Whether a tool's result says its call waits for a person, kept by Brigade. */
export function stillWaiting(output: unknown) {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? '')
  return !!text && text.includes(STILL_WAITING.slice(0, STILL_WAITING.indexOf('(')).trim())
}

/** `held` with `note` added (once per call), only the newest HELD_KEPT within HELD_MAX_AGE_MS. */
export function keepHeld(
  held: HeldNote[] | undefined,
  note: HeldNote | undefined,
  now = Date.now(),
) {
  const all = [
    ...(held ?? []).filter((h) => h.toolCallId !== note?.toolCallId),
    ...(note ? [note] : []),
  ]
  return all.filter((h) => now - Date.parse(h.at) < HELD_MAX_AGE_MS).slice(-HELD_KEPT)
}

/** The call's input in a line: what it was, enough to know it again (who to, what about). */
function quote(input: unknown) {
  let text: string
  try {
    text = JSON.stringify(input) ?? ''
  } catch {
    text = String(input)
  }
  text = text.replace(/\s+/g, ' ')
  return text.length > INPUT_CHARS ? `${text.slice(0, INPUT_CHARS)} [cut]` : text
}

/** What a new session is told of the calls still waiting, or nothing when there are none. */
export function heldSection(held: HeldNote[] | undefined, now = Date.now()) {
  const kept = keepHeld(held, undefined, now)
  if (!kept.length) return undefined
  return [
    'Calls of the previous session still waiting for a person to approve them, each with its ' +
      'ticket open: once they decide, Brigade makes the call and its result comes to this thread ' +
      'as a message (a message above may already give it). Do not make any of them again, not even ' +
      'reworded or as a new draft: to change one, say so in your reply and let the person edit or ' +
      'deny its ticket.',
    ...kept.map((h) => `- ${h.toolName} (${h.at}): ${quote(h.input)}`),
  ].join('\n')
}
