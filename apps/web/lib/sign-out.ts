'use client'
import { authClient } from './auth-client'
import { clearBrowserData, markSignedOut } from './signed-in'

/**
 * Ends the session and leaves nothing of the account in this browser. The caller then forgets
 * what it keeps in memory for this person and leaves with a full load (`location`, not the
 * router): the dashboard's menu and onboarding's (components/workspace-switcher.tsx).
 */
export async function endSession() {
  await authClient.signOut()
  markSignedOut()
  await clearBrowserData()
}
