// TEMPORARY STUB, to be replaced by the AI engine's own src/included-ai.ts when both branches are
// put together: only the two exports billing calls, with the agreed signatures. Off until then,
// so AI included cannot be subscribed (src/billing.ts includedHooks).

/** Whether AI included can be offered on this server (its AI engine is configured). */
export function includedAvailable(): boolean {
  return false
}

/**
 * Gives the workspace its included AI for its current paid period (src/billing.ts
 * includedPeriod): called by billing when an AI included subscription starts and at each
 * renewal, once per period while it succeeds, again after it threw. Must be idempotent.
 */
export async function ensureIncludedAI(_workspaceId: string): Promise<void> {}
