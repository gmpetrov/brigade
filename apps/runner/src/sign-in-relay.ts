// What a sign-in says to Brigade (its install step, its link, its outcome), kept while the runner
// is not connected and said once it is welcomed again. A connection that drops for a moment (a
// laptop's Wi-Fi, a sleep) no longer loses the link a member waits for, or a sign-in that
// succeeded meanwhile: its hello names the sign-ins it still runs or has yet to report
// (`waiting`), so the API keeps them (apps/api/src/logins.ts loginsLost).
import type { RunnerToApi } from '@brigade/contracts'

export type SignInMessage = Extract<
  RunnerToApi,
  { type: 'account.login.progress' | 'account.login.prompt' | 'account.login.done' }
>

export class SignInRelay {
  /** Each sign-in's latest word not yet said: only the latest matters (a link, then its outcome). */
  private unsent = new Map<string, SignInMessage>()

  /** `send`: true when taken now (connected and welcomed). */
  constructor(private readonly send: (message: SignInMessage) => boolean) {}

  post(message: SignInMessage) {
    // Said now: what was kept for it is older.
    if (this.send(message)) this.unsent.delete(message.loginId)
    // Nothing comes after its outcome.
    else if (this.unsent.get(message.loginId)?.type !== 'account.login.done')
      this.unsent.set(message.loginId, message)
  }

  /** Sign-ins with something left to say. */
  get waiting() {
    return [...this.unsent.keys()]
  }

  /** Welcomed again: what could not be said goes now. */
  flush() {
    for (const [loginId, message] of [...this.unsent])
      if (this.send(message)) this.unsent.delete(loginId)
  }
}
