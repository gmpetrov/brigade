# Project chat

One conversation per person and project, whose teammate **leads** the work there. The person talks
with it about everything; it hands the work to threads of its own, hears all they report in one
inbox, and writes to the person only when it matters. Behind the `project_chat` feature
([feature-flags.md](feature-flags.md)): an experiment, tried by the team first.

Everything here applies to a project chat only. Each place it changes asks `isChat(thread)` first
(`Session.chatOfProjectId` is set), so any other thread, with sub-threads or not, works as in
[sub-threads.md](sub-threads.md).

Code: `packages/contracts/src/project-chat.ts` (limits, the inbox's prompt, the roster),
`apps/api/src/project-chat.ts` (the inbox, pausing, handing over, questions), the runner's
`chatTools` (`apps/runner/src/harness/tools.ts`), `lead` (`apps/runner/src/instructions.ts`) and
`quietTurn` (`apps/runner/src/threads.ts`), and in the dashboard `components/project-chat.tsx` and
`lib/project-chat.ts`.

## The chat

- A thread like any other (`Session`), with `chatOfProjectId`: one per member and project, named
  “<project> chat”. A second one is refused (409). It stays in its project and is never done.
- It starts from the project's page (Project chat beside New thread), on the teammate and computer
  the person picks. A computer whose runner is older than `PROJECT_CHAT_PROTOCOL` is refused.
- Its threads are sub-threads (`origin` child) on two levels, as elsewhere.

## The inbox

What comes for the lead (a report, a wake-up it set, a merge, a reply) is kept as wake-ups. In an
ordinary thread each goes in a prompt of its own; here, `flushInbox` sends **all that is due in one
prompt**, once the lead is at rest: at its turn's end, or at the minute's tick.

- One group at a time (`Wakeup.batchId`, claimed under a lock), sent again under the same id when
  its computer was offline, for a week at most.
- Of a thread that reported twice, only the latest report. A report the lead already read
  (`read_child`) is not sent.
- No report waits for the others: a chat's threads are never `awaited` (reviews it asked for are).
- Chief's and goals' wake-ups go alone, as before.

## Speaking

In a turn the person started, the lead replies as usual. In one its news started, the person reads
only what it sends with `message_user`; the rest folds into “Worked…”. With nothing to tell, it calls
`end_turn`: the turn is **quiet** (`turn.completed.quiet`). It folds to one line, “2 updates, nothing
for you · why”, notifies nobody, and does not make the thread unread. A news turn that ends with
neither is asked for a reply, as any turn (`ReplyWatch`); one with either is not.

Each turn starts with the **roster**: every thread the chat leads, its state, what it asks and its
pull requests, read from the database then. The lead goes by it, not by memory.

A brief it writes (`start_child`) comes with the person's latest message, word for word, so a detail
the lead left out is not lost. It may pick a thread's `model` and `effort`.

## Questions

Questions and tickets its threads open show in the chat, above the message box, one at a time (`GET
/threads/:id/asks`). An answer goes straight to the thread that asked, without a turn of the lead.
Approvals and other tickets show by title, to open in their thread.

## Limits

| Limit                         | Value | Constant               |
| ----------------------------- | ----- | ---------------------- |
| At work right under the chat  | 12    | `CHAT_THREADS_AT_WORK` |
| At work under each of those   | 8     | `CHAT_HELPERS_AT_WORK` |
| At work in all                | 24    | `CHAT_TREE_AT_WORK`    |
| Threads started in 24 hours   | 40    | `CHAT_THREADS_A_DAY`   |
| News turns without the person | 100   | `CHAT_NEWS_TURNS`      |

They replace `WAKEUPS_IN_A_ROW` and `SUBTHREADS_AT_WORK` there.

## Pausing

The inbox is held, and nothing is lost, while (`chatPaused`):

- `stopped`: the person stopped the lead's turn. Their next message, or Resume above the message box,
  goes on. Its threads work on; the lead may start none.
- `failed`: its last turn failed, until it is tried again or the person writes.
- `limit`: `CHAT_NEWS_TURNS` was reached, until the person writes.

## Handing over and taking back

- “Hand to the project chat” in a thread's menu puts it under the member's chat of its project: the
  lead hears of it at once, and its reports from then on. Only a thread of the member's own, at the
  top, whose sub-threads have none.
- “Take back from the project chat” makes it a thread of its own again.
- Deleting a chat **deletes none of its threads**: each stands on its own again.

## API

| Route                           | What it does                                                      |
| ------------------------------- | ----------------------------------------------------------------- |
| `POST /threads` (`projectChat`) | Starts the member's chat of `projectId`                           |
| `GET /projects/:id/chat`        | Its state for the project's page, or null                         |
| `GET /threads/:id/asks`         | What its threads wait on a person for                             |
| `POST /threads/:id/chat/resume` | Goes on after Stop                                                |
| `PUT /threads/:id/chat`         | Hands a thread to the chat (`on: true`), or takes it back (false) |

## Closing the experiment

Turning the flag off hides the way in (the page's tab, the menu, the start); chats already started go
on as they are. To end one, delete it: its threads stay.
