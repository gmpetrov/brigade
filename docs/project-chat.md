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
- The project's page opens on the chat. New thread starts independent work, and Back to project
  chat returns to the lead. The person chooses the teammate and computer. A runner older than
  `PROJECT_CHAT_PROTOCOL` cannot start a chat.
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
`end_turn`: the turn is **quiet** (`turn.completed.quiet`). Consecutive quiet turns fold into one
“2 background updates” line. Expand it for the reason and the work. They send no notification
and leave a read chat read. A news turn that ends with
neither is asked for a reply, as any turn (`ReplyWatch`); one with either is not.

## Requests and memory

The lead looks up the chat owner's messages with `project_requests` (12 at a time). It selects
the IDs for this particular job, including clarifications, in `start_child.requestIds`. A single
owner message is unambiguous. With several, the API refuses to pick one. It verifies those event
sequences in this chat and quotes them in order, marking excerpts for long requests. A report
cannot supply a request ID of its own. The lead can choose the thread's model and effort.

Each direct thread keeps its goal, expected result, dependencies, decisions, request IDs and
verified result in `Session.chatWork`. Follow-ups via `message_thread` can link further owner
messages. The lead records changes with `update_project_work`. These notes inform the lead's
planning. It decides when prerequisites are ready. Each prompt includes a bounded roster of
recent work (up to 40 rows), its state, notes, reports, open asks and pull requests. The lead can
retrieve full notes via `read_child` even after conversation compaction. Taking a thread back
clears the association and its chat notes. Its own conversation stays intact.

## Project work and decisions

The project page and chat both show a compact count of threads. Open it for Needs you, Working,
Done and Stopped. Both levels appear. A person can inspect results, send instructions directly,
stop a running thread or retry a failure. The panel shows pull requests waiting on a person
using the same rules as Today and the same review and merge controls as the thread.

The project page, chat and work panel show one request at a time. The answer goes straight to
the thread that asked. Approvals use the existing Tickets permissions, preview and resolution
endpoint. When an action requires the original thread, Open takes you there. Quoted requests,
reports and saved decisions never substitute for an approval.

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

An owner or admin can pause all project chats from Project work. This persists on the workspace,
blocks new chats, handovers, lead prompts and delegation, and requests an interrupt for active
leads. A disconnected computer may not receive the interrupt immediately. Runners check
`project_turn` before invoking a lead, including locally queued turns and retries. A turn blocked
there shows a retryable error. Existing threads continue independently. Reports stay pending.
Resume lets the next tick drain pending reports. Individual stops, errors and limits still apply.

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
| `GET /threads/:id/chat/work`    | Threads and their decisions, results and waiting pull requests    |
| `GET /projects/chat/hold`       | Read the workspace pause                                          |
| `PUT /projects/chat/hold`       | Pause or resume orchestration for this workspace (owner/admin)    |
| `GET /threads/:id/asks`         | What its threads wait on a person for                             |
| `POST /threads/:id/chat/resume` | Goes on after Stop                                                |
| `PUT /threads/:id/chat`         | Hands a thread to the chat (`on: true`), or takes it back (false) |

## Closing the experiment

Pause the workspace first to interrupt active leads. Removing the feature flag hides the entry
point and blocks further turns for existing chats as well. The flag alone does not interrupt an
already running model. Neither action deletes work. To end one chat, delete it. Its threads stay.
