'use client'
// The model a thread runs its teammate on instead of the teammate's own (threadModels): in the
// composer's + menu, and next to send once it is not the teammate's, as its name, which opens the
// list again. Only its harness's models on the same login, so the thread keeps its account and
// its conversation.
import {
  modelLabel,
  runModel,
  threadModel,
  threadModels,
  type TeammateHarness,
} from '@brigade/contracts'
import { Check } from 'lucide-react'
import type { ComposerSetting } from '@/components/attachments'
import { HarnessLogo } from '@/components/harness-logo'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** The thread's model (null: the teammate's own), whose it is, and a change to it. */
export type ModelPick = {
  value: string | null
  /** The teammate's name, harness and own model (null: its Default). */
  name: string
  harness: TeammateHarness
  own: string | null
  onPick: (model: string | null) => void
}

/** Radix can't hold null: this stands for the teammate's own model. */
const OWN = 'default'

/** What the thread runs on: its model, while the teammate can run it, else the teammate's own. */
export const pickedModel = (m: ModelPick) => threadModel(m.harness, m.own, m.value)

/** Off the teammate's own: shown next to send. */
export const modelChanged = (m: ModelPick) => pickedModel(m) !== m.own

/** The teammate's own model, as the Default option says it. */
function ownLine(m: ModelPick) {
  const run = runModel(m.harness, m.own)
  return `${m.name}’s model: ${run === null ? 'the account’s default' : modelLabel(m.harness, run)}`
}

/** The choices: Default (the teammate's own), then every other model it can run here. */
function options(m: ModelPick) {
  return [
    { id: OWN, label: 'Default', detail: ownLine(m) },
    ...threadModels(m.harness, m.own)
      .filter((model) => model.id !== m.own)
      .map((model) => ({ id: model.id, label: model.label, detail: model.description })),
  ]
}

const pickOf = (m: ModelPick) => (id: string) => m.onPick(id === OWN ? null : id)

/** The + menu's Model line; none when the teammate has no other model to run on. */
export function modelSetting(m: ModelPick): ComposerSetting | undefined {
  const choices = options(m)
  if (choices.length < 2) return undefined
  const picked = pickedModel(m)
  return {
    id: 'model',
    label: 'Model',
    icon: <HarnessLogo harness={m.harness} />,
    value: picked === m.own ? OWN : (picked ?? OWN),
    options: choices,
    onPick: pickOf(m),
  }
}

/** Next to send, off the teammate's own: the model's name, opening the list. */
export function ModelButton({
  model,
  later,
  className,
}: {
  model: ModelPick
  /** A turn is running: a new model waits for the next one. */
  later?: boolean
  className?: string
}) {
  if (!modelChanged(model)) return null
  const picked = pickedModel(model)
  const label = modelLabel(model.harness, picked)
  const onPick = pickOf(model)
  return (
    <DropdownMenu>
      <Hint label={`${label} in this thread${later ? ', from the next turn' : ''}`}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'flex h-8 max-w-36 min-w-0 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent',
              className,
            )}
          >
            <HarnessLogo harness={model.harness} className="size-3 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        </DropdownMenuTrigger>
      </Hint>
      <DropdownMenuContent side="top" align="end" className="max-w-80 min-w-56">
        {options(model).map((option) => (
          <DropdownMenuItem key={option.id} onSelect={() => onPick(option.id)}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{option.label}</span>
              <span className="truncate text-xs text-muted-foreground">{option.detail}</span>
            </span>
            {(option.id === OWN ? picked === model.own : option.id === picked) && (
              <Check aria-label="Picked" className="ml-auto" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
