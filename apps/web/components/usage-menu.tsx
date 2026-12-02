'use client'
import { ChevronDown, Gauge } from 'lucide-react'
import { useState } from 'react'
import { machineName, resetLabel, UsageMeters } from '@/components/account-card'
import { HarnessLogo } from '@/components/harness-logo'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { useIsMobile } from '@/hooks/use-mobile'
import { harnessLabel, type Account } from '@/lib/api'
import { openSettings } from '@/lib/settings-dialog'
import {
  currentUsage,
  defaultSubscription,
  subscriptions,
  type Subscription,
} from '@/lib/usage-subscriptions'
import { cn } from '@/lib/utils'

const PROVIDERS = ['claude_code', 'codex', 'antigravity', 'openrouter', 'endpoint'] as const

const isOut = (s: Subscription) => !!s.exhaustedUntil && new Date(s.exhaustedUntil) > new Date()

/** Its most used window now, as a whole percent: the limit it meets first. */
const highest = (s: Subscription) => {
  if (!s.usage?.length) return null
  const usage = currentUsage(s.usage)
  return Math.min(100, Math.round(Math.max(...usage.map((l) => l.utilization)) * 100))
}

/**
 * The avatar menu's Usage row: for each harness, its default subscription's most used limit at a
 * glance; hovered or tapped, every subscription's limits and when they reset, the member's own
 * first, then those other members shared. A subscription signed in on several computers shows
 * once. On a phone the sidebar fills the screen and leaves no room beside it for a submenu, so the
 * details unfold in the menu.
 */
export function UsageMenu({ accounts }: { accounts: Account[] | undefined }) {
  const shown = subscriptions(accounts ?? [])
  const summary = PROVIDERS.flatMap((provider) => {
    const s = defaultSubscription(accounts ?? [], provider, shown)
    if (!s) return []
    const out = isOut(s)
    const percent = highest(s)
    return out || percent !== null ? [{ provider, out, percent }] : []
  })

  const mobile = useIsMobile()
  const [open, setOpen] = useState(false)

  const row = (
    <>
      <Gauge />
      <span className="flex-1">Usage</span>
      {summary.map(({ provider, out, percent }) => (
        <span
          key={provider}
          className={cn(
            'flex items-center gap-1 text-xs tabular-nums',
            out || (percent ?? 0) >= 80 ? 'text-warning' : 'text-muted-foreground',
          )}
        >
          <HarnessLogo harness={provider} className="size-3.5" />
          <span className="sr-only">{harnessLabel(provider)}</span>
          {out ? 'Out' : `${percent}%`}
        </span>
      ))}
    </>
  )

  if (mobile)
    return (
      <>
        <DropdownMenuItem
          aria-expanded={open}
          onSelect={(e) => {
            e.preventDefault()
            setOpen((o) => !o)
          }}
          className="gap-2"
        >
          {row}
          <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
        </DropdownMenuItem>
        {open && <UsageDetails shown={shown} />}
      </>
    )

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="gap-2">{row}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-64 p-1">
        <UsageDetails shown={shown} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** Every subscription's limits and when they reset, then where to see more. */
function UsageDetails({ shown }: { shown: Subscription[] }) {
  const mine = shown.filter((s) => s.mine)
  const others = new Map<string, Subscription[]>()
  for (const s of shown.filter((s) => !s.mine))
    others.set(s.addedBy, [...(others.get(s.addedBy) ?? []), s])
  return (
    <>
      {shown.length === 0 && (
        <p className="text-muted-foreground px-2 py-1.5 text-sm">
          No usage reported yet. It shows after a teammate&apos;s next turn.
        </p>
      )}
      {mine.map((s) => (
        <SubscriptionUsage key={s.key} subscription={s} />
      ))}
      {[...others].map(([addedBy, list]) => (
        <div key={addedBy}>
          <p className="text-muted-foreground truncate px-2 pt-2 text-xs">Shared by {addedBy}</p>
          {list.map((s) => (
            <SubscriptionUsage key={s.key} subscription={s} />
          ))}
        </div>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => openSettings('/app/usage')}>
        See what used it
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => openSettings('/app/accounts')}>
        Manage accounts
      </DropdownMenuItem>
    </>
  )
}

/** One subscription: who it is, the computers it is signed in on, its limits. */
function SubscriptionUsage({ subscription: s }: { subscription: Subscription }) {
  const where = s.computers.map(machineName)
  return (
    <div className="flex flex-col gap-2 px-2 py-1.5">
      <div className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <HarnessLogo harness={s.provider} className="size-3.5" />
          <span className="truncate">{s.email ?? where.join(' · ')}</span>
          {s.plan && (
            <span className="text-muted-foreground ml-auto shrink-0 text-xs capitalize">
              {s.plan}
            </span>
          )}
        </span>
        {s.email && (
          <span className="text-muted-foreground truncate pl-5.5 text-xs">{where.join(' · ')}</span>
        )}
      </div>
      {isOut(s) ? (
        <span className="text-warning text-xs">
          Out of usage until {resetLabel(s.exhaustedUntil)}
        </span>
      ) : (
        s.usage && (
          <>
            <UsageMeters usage={s.usage} className="sm:w-full" />
            <ResetLine usage={s.usage} />
          </>
        )
      )}
    </div>
  )
}

/** When the most used window resets: what the member wants to know once it runs high. */
function ResetLine({ usage }: { usage: NonNullable<Account['lastUsage']> }) {
  const top = currentUsage(usage).reduce((a, b) => (b.utilization > a.utilization ? b : a))
  if (!top.resetsAt) return null
  return <span className="text-muted-foreground text-xs">Resets {resetLabel(top.resetsAt)}</span>
}
