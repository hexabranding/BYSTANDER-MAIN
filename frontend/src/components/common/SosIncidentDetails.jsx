import { CheckCircle2, Clock, ShieldAlert, UserCheck } from 'lucide-react'
import { StatusBadge } from '@/components/common/StatusBadge'
import { formatDateTime, formatShortId } from '@/utils/format'

export const getSosBadgeStatus = (status) => {
  if (status === 'Resolved' || status === 'False Alarm') return 'Completed'
  if (status === 'Under Investigation') return 'In Progress'
  return 'Critical'
}

export const getSosHeadline = (status) => {
  if (status === 'Resolved') return 'Incident Resolved by Operations Desk'
  if (status === 'False Alarm') return 'Closed as False Alarm'
  if (status === 'Under Investigation') return 'Under Investigation — Operations Desk Engaged'
  return 'Incident Active — Operations Desk Alerted'
}

export function SosTimelineList({ timeline = [] }) {
  if (!timeline.length) {
    return <p className="mt-2 text-xs text-muted">No updates recorded yet.</p>
  }

  return (
    <ol className="mt-2 space-y-2.5 border-l-2 border-line pl-4">
      {timeline.map((entry, index) => {
        const isLatest = index === timeline.length - 1
        const isAdminEntry = entry.byRole === 'admin'
        return (
          <li key={`${entry.id || entry.at}-${index}`} className="relative min-w-0">
            <span
              className="absolute -left-[22px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white"
              style={{
                background: isAdminEntry ? '#0F766E' : isLatest ? '#0F766E' : '#94A3B8',
              }}
              aria-hidden="true"
            />
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <p className="break-words text-sm font-semibold text-ink">{entry.action}</p>
              {isAdminEntry ? (
                <span className="inline-flex items-center rounded-full border border-primary-200 bg-primary-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary-800">
                  Admin / Operations Desk
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 break-words text-xs leading-relaxed text-muted">
              {formatDateTime(entry.at)} · {entry.by}
              {entry.notes ? ` — ${entry.notes}` : ''}
            </p>
          </li>
        )
      })}
    </ol>
  )
}

export function SosIncidentOverview({ incident }) {
  if (!incident) return null

  const isClosed = incident.status === 'Resolved' || incident.status === 'False Alarm'
  const statusBannerStyle = isClosed
    ? 'border-success-200 bg-success-50/70'
    : incident.status === 'Under Investigation'
    ? 'border-warning-200 bg-warning-50/80'
    : 'border-danger-200 bg-danger-50'
  const iconBgStyle = isClosed
    ? 'bg-success-600'
    : incident.status === 'Under Investigation'
    ? 'bg-warning-600'
    : 'bg-danger-600'
  const headlineStyle = isClosed
    ? 'text-success-800'
    : incident.status === 'Under Investigation'
    ? 'text-warning-900'
    : 'text-danger-700'

  return (
    <div className="space-y-3">
      <div className={`flex flex-col gap-3 rounded-xl border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4 ${statusBannerStyle}`}>
        <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg text-white ${iconBgStyle}`}>
            {isClosed ? <CheckCircle2 className="h-4.5 w-4.5" /> : <ShieldAlert className="h-4.5 w-4.5" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className={`break-words text-sm font-bold leading-snug ${headlineStyle}`}>{getSosHeadline(incident.status)}</p>
            <p className="mt-0.5 break-words text-xs leading-relaxed text-muted">
              {incident.incidentNumber}
              {incident.bookingId ? ` · Booking ${incident.bookingDetails?.ref || formatShortId(incident.bookingId)}` : ''}
              {incident.serviceName ? ` · ${incident.serviceName}` : ''}
              {` · Reported ${formatDateTime(incident.reportedAt || incident.createdAt)}`}
            </p>
          </div>
        </div>
        <div className="shrink-0 self-start sm:self-center">
          <StatusBadge status={getSosBadgeStatus(incident.status)} size="sm" dot={false} />
        </div>
      </div>

      {incident.assignedTo ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-slate-50 px-3.5 py-2.5 text-xs text-muted">
          <UserCheck className="h-4 w-4 shrink-0 text-primary-700" />
          <span className="break-words">
            Assigned Operations Handler: <strong className="text-ink">{incident.assignedTo}</strong>
          </span>
          {incident.assignedAt ? (
            <span className="inline-flex items-center gap-1 text-faint">
              · <Clock className="h-3 w-3 shrink-0" /> {formatDateTime(incident.assignedAt)}
            </span>
          ) : null}
        </div>
      ) : null}

      {incident.resolution?.resolutionNotes ? (
        <div className="rounded-xl border border-success-200 bg-success-50/70 px-3.5 py-3 text-xs sm:px-4">
          <p className="text-[10px] font-bold uppercase tracking-wider text-success-700">
            Admin Resolution Notes ({incident.status})
          </p>
          <p className="mt-1 break-words text-sm font-semibold text-ink">{incident.resolution.resolutionNotes}</p>
          <p className="mt-1 break-words text-muted">
            {incident.resolution.resolvedBy ? `Closed by ${incident.resolution.resolvedBy}` : 'Closed by Operations Desk'}
            {incident.resolution.resolvedAt ? ` · ${formatDateTime(incident.resolution.resolvedAt)}` : ''}
          </p>
        </div>
      ) : null}
    </div>
  )
}
