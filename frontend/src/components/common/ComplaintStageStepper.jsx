import { Check } from 'lucide-react'
import { cn } from '@/utils/cn'
import { COMPLAINT_STATUSES } from '@/utils/constants'

const SHORT_STAGE_LABELS = {
  Submitted: 'Submitted',
  'Under Review': 'Review',
  Investigation: 'Investigate',
  Resolved: 'Resolved',
  Dismissed: 'Dismissed',
}

/**
 * Progress stepper for the 5-stage complaint workflow.
 * Dynamically spaces columns and track lines to match COMPLAINT_STATUSES length.
 */
export function ComplaintStageStepper({ status }) {
  const total = COMPLAINT_STATUSES.length
  const current = Math.max(0, COMPLAINT_STATUSES.indexOf(status))
  const last = Math.max(1, total - 1)
  const edgePct = 50 / total
  const spanPct = 100 - 100 / total
  const progressWidth = (current / last) * spanPct

  return (
    <div className="relative px-1">
      <span
        className="absolute top-[13px] h-0.5 bg-line"
        style={{ left: `${edgePct}%`, right: `${edgePct}%` }}
        aria-hidden="true"
      />
      <span
        className="absolute top-[13px] h-0.5 bg-primary-600 transition-all duration-500"
        style={{ left: `${edgePct}%`, width: `${progressWidth}%` }}
        aria-hidden="true"
      />
      <ol className="relative flex items-start">
        {COMPLAINT_STATUSES.map((stage, i) => {
          const done = i < current
          const active = i === current
          const label = SHORT_STAGE_LABELS[stage] || stage

          return (
            <li key={stage} className="flex min-w-0 flex-1 flex-col items-center gap-1.5 px-0.5 text-center" title={stage}>
              <span
                className={cn(
                  'grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 bg-white text-[11px] font-bold',
                  done
                    ? 'border-primary-600 bg-primary-600 text-white'
                    : active
                      ? 'border-accent-400 text-accent-600'
                      : 'border-line-strong text-faint',
                )}
              >
                {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
              </span>
              <span
                className={cn(
                  'max-w-full truncate text-[9px] font-bold uppercase tracking-tight leading-tight',
                  active ? 'text-primary-700' : done ? 'text-ink-soft' : 'text-faint',
                )}
              >
                {label}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export default ComplaintStageStepper
