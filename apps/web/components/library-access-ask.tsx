'use client'
import type { Ask, AskReply } from '@brigade/contracts'
import { useDashboard } from '@/components/dashboard'
import { Button } from '@/components/ui/button'
import { isAdmin } from '@/lib/api'

type LibraryAsk = Extract<Ask, { type: 'access' }>

/** Document library access ask in a ticket: whole library or a folder, granted in one click by an admin. */
export function LibraryAccessAsk({
  ask,
  askerName: asker,
  onReply,
}: {
  ask: LibraryAsk
  askerName: string
  onReply: (reply: AskReply) => void
}) {
  const { me, teammates } = useDashboard()
  const admin = isAdmin(me)
  const targetName = ask.library?.teammate
    ? (teammates.find((t) => t.id === ask.library?.teammate)?.name ?? ask.library.teammate)
    : asker
  const scope = ask.library?.scope ?? 'read_write'
  const access = scope === 'read' ? 'read' : 'read and write'
  const folder = ask.library?.path

  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-sm text-muted-foreground">
        {admin
          ? folder
            ? `Gives ${targetName} ${access} access to ${folder}/ across all threads.`
            : `Gives ${targetName} ${access} access to the document library across all threads.`
          : 'Only an owner or admin can change library access.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {admin &&
          (folder ? (
            <>
              <Button
                size="sm"
                onClick={() => onReply({ type: 'access', granted: true, libraryScope: 'folder' })}
              >
                Give access to folder
              </Button>
              {scope === 'read_write' && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onReply({ type: 'access', granted: true, libraryScope: 'library' })
                  }
                >
                  Allow whole library
                </Button>
              )}
            </>
          ) : (
            <Button
              size="sm"
              onClick={() => onReply({ type: 'access', granted: true, libraryScope: 'library' })}
            >
              Give {access} access
            </Button>
          ))}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onReply({ type: 'access', granted: false })}
        >
          Decline
        </Button>
      </div>
    </div>
  )
}
