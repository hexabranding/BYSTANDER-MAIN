import { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  AlertTriangle,
  MapPin,
  Phone,
  RefreshCw,
  Send,
  ShieldAlert,
  Siren,
} from 'lucide-react'
import { toast } from 'sonner'
import { Modal } from '@/components/common/Modal'
import { Button } from '@/components/common/Button'
import { SosIncidentOverview, SosTimelineList } from '@/components/common/SosIncidentDetails'
import { useAuth } from '@/context/AuthContext'
import { useData } from '@/context/DataContext'
import { copyPhoneToClipboard, formatDate, formatShortId, formatTelHref } from '@/utils/format'
import { sosService, bookingService, isMongoObjectId } from '@/services'
import { onSosUpdated } from '@/services/socket'

const ELIGIBLE_STATUS_PRIORITY = {
  'In Progress': 1,
  Confirmed: 2,
  Pending: 3,
}

/**
 * Captures live browser GPS coordinates if granted.
 * In strict adherence to security rules, NEVER invents or fabricates coordinates.
 */
function captureLocation() {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({
        isAvailable: false,
        label: 'Location unavailable in this browser',
        latitude: null,
        longitude: null,
        accuracy: null,
      })
      return
    }

    const timer = setTimeout(() => {
      resolve({
        isAvailable: false,
        label: 'Location capture timed out — coordinates omitted',
        latitude: null,
        longitude: null,
        accuracy: null,
      })
    }, 4000)

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer)
        resolve({
          isAvailable: true,
          label: 'Live device location captured',
          latitude: Number(pos.coords.latitude.toFixed(5)),
          longitude: Number(pos.coords.longitude.toFixed(5)),
          accuracy: pos.coords.accuracy ? Number(pos.coords.accuracy.toFixed(1)) : null,
        })
      },
      () => {
        clearTimeout(timer)
        resolve({
          isAvailable: false,
          label: 'Location permission denied — coordinates omitted',
          latitude: null,
          longitude: null,
          accuracy: null,
        })
      },
      { timeout: 3500, maximumAge: 60000 },
    )
  })
}

export function SosButton({ bookingId: explicitBookingId, className }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const { sos: localSosList, createSos: localCreateSos } = useData()

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [noBookingOpen, setNoBookingOpen] = useState(false)
  const [statusOpen, setStatusOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [opening, setOpening] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [activeAlert, setActiveAlert] = useState(null)
  const [recentIncidents, setRecentIncidents] = useState([])
  const [eligibleBookings, setEligibleBookings] = useState([])
  const [resolvedBookingId, setResolvedBookingId] = useState(explicitBookingId || '')
  const [emergencyNote, setEmergencyNote] = useState('')
  const [timelineNote, setTimelineNote] = useState('')
  const [sendingNote, setSendingNote] = useState(false)

  // Fetch open SOS incidents for current user without stale closure loops
  const refreshActiveSos = useCallback(async () => {
    if (!user) {
      setActiveAlert(null)
      setRecentIncidents([])
      return null
    }
    try {
      const res = await sosService.getSosIncidents({ limit: 10 })
      const list = res.incidents || []
      setRecentIncidents(list)
      const open = list.find((i) => i.status === 'Open' || i.status === 'Under Investigation')
      const nextAlert = open || list[0] || null
      setActiveAlert(nextAlert)
      return nextAlert
    } catch {
      if (Array.isArray(localSosList) && localSosList.length > 0) {
        const raisedByMe = localSosList.filter((s) => s.raisedBy === user?.name)
        setRecentIncidents(raisedByMe)
        const open = raisedByMe.find((s) => s.status === 'Open' || s.status === 'Under Investigation')
        const nextAlert = open || null
        setActiveAlert(nextAlert)
        return nextAlert
      }
      return null
    }
  }, [user, localSosList])

  useEffect(() => {
    refreshActiveSos()
  }, [refreshActiveSos])

  useEffect(() => {
    if (!user) return undefined
    const unsubscribe = onSosUpdated((payload) => {
      refreshActiveSos()
      if (payload?.action && payload.action !== 'raised') {
        const refLabel = payload.incidentNumber || 'Emergency SOS'
        const desc =
          payload.resolutionNotes ||
          payload.latestNotes ||
          (payload.status ? `Status updated to ${payload.status}` : 'Operations Desk posted a new update.')
        toast.info(`SOS Update · ${refLabel}`, {
          description: desc,
          action: {
            label: 'View Updates',
            onClick: () => setStatusOpen(true),
          },
        })
      }
    })
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [user, refreshActiveSos])

  const hasOpenAlert = Boolean(
    activeAlert && (activeAlert.status === 'Open' || activeAlert.status === 'Under Investigation'),
  )

  useEffect(() => {
    if (!user || (!hasOpenAlert && !statusOpen)) return undefined
    const timer = setInterval(() => {
      refreshActiveSos()
    }, 15000)
    return () => clearInterval(timer)
  }, [user, hasOpenAlert, statusOpen, refreshActiveSos])

  const loadEligibleBookings = async () => {
    const match = location.pathname.match(/\/bookings\/([a-f0-9]{24})/i)
    const routeBookingId = match?.[1] || null
    const preferredId =
      (explicitBookingId && isMongoObjectId(explicitBookingId) && explicitBookingId) ||
      routeBookingId

    try {
      const bookingsRes = await bookingService.getBookings({ limit: 50 })
      const eligible = (bookingsRes.bookings || [])
        .filter((b) => ELIGIBLE_STATUS_PRIORITY[b.status] && isMongoObjectId(b.id))
        .sort((a, b) => (ELIGIBLE_STATUS_PRIORITY[a.status] || 9) - (ELIGIBLE_STATUS_PRIORITY[b.status] || 9))

      setEligibleBookings(eligible)

      if (preferredId && eligible.some((b) => b.id === preferredId)) {
        return { eligible, targetId: preferredId }
      }
      if (preferredId && isMongoObjectId(preferredId)) {
        return { eligible, targetId: preferredId }
      }
      return { eligible, targetId: eligible[0]?.id || '' }
    } catch {
      setEligibleBookings([])
      return { eligible: [], targetId: preferredId || '' }
    }
  }

  const handleOpen = async () => {
    setOpening(true)
    try {
      const latestAlert = await refreshActiveSos()
      const currentAlert = latestAlert || activeAlert

      if (currentAlert && (currentAlert.status === 'Open' || currentAlert.status === 'Under Investigation')) {
        setStatusOpen(true)
        return
      }

      const { targetId } = await loadEligibleBookings()
      if (!targetId || !isMongoObjectId(targetId)) {
        setNoBookingOpen(true)
        return
      }

      setResolvedBookingId(targetId)
      setEmergencyNote('')
      setConfirmOpen(true)
    } finally {
      setOpening(false)
    }
  }

  const handleTrigger = async (event) => {
    event?.preventDefault()
    if (!resolvedBookingId || !isMongoObjectId(resolvedBookingId)) {
      toast.error('Please select an active booking before raising an SOS alert.')
      return
    }

    setSending(true)
    try {
      const gpsLocation = await captureLocation()
      const customNote = emergencyNote.trim()
      const summary =
        customNote.length >= 5
          ? customNote
          : `Emergency SOS raised by ${user?.name || user?.role || 'user'}. Urgent assistance requested.`

      const incident = await sosService.raiseSos({
        bookingId: resolvedBookingId,
        summary,
        priority: 'Critical',
        location: gpsLocation,
      })

      setActiveAlert(incident)
      setConfirmOpen(false)
      setEmergencyNote('')
      setStatusOpen(true)
      toast.success(`SOS incident ${incident.incidentNumber} raised`, {
        description: 'Operations desk alerted and incident logged.',
      })

      if (typeof localCreateSos === 'function') {
        localCreateSos({
          id: incident.incidentNumber,
          bookingId: resolvedBookingId,
          raisedBy: user?.name || 'User',
          summary,
          location: gpsLocation,
        })
      }
    } catch (err) {
      toast.error(err.message || 'Failed to raise SOS emergency alert')
    } finally {
      setSending(false)
    }
  }

  const handleRefreshStatus = async () => {
    if (!activeAlert?.id || !isMongoObjectId(activeAlert.id)) {
      await refreshActiveSos()
      return
    }
    setRefreshing(true)
    try {
      const updated = await sosService.getSosById(activeAlert.id)
      setActiveAlert(updated)
    } catch (err) {
      toast.error(err.message || 'Could not refresh SOS status')
    } finally {
      setRefreshing(false)
    }
  }

  const handleSendTimelineNote = async (event) => {
    event.preventDefault()
    const clean = timelineNote.trim()
    if (!activeAlert?.id || !isMongoObjectId(activeAlert.id)) return
    if (clean.length < 3) {
      toast.error('Please enter at least 3 characters for your update.')
      return
    }

    setSendingNote(true)
    try {
      await sosService.addTimelineNote(activeAlert.id, {
        action: user?.role === 'caregiver' ? 'Caretaker Update' : 'Customer Update',
        notes: clean,
      })
      const refreshed = await sosService.getSosById(activeAlert.id)
      setActiveAlert(refreshed)
      setTimelineNote('')
      toast.success('Update added to SOS timeline')
    } catch (err) {
      toast.error(err.message || 'Failed to send update')
    } finally {
      setSendingNote(false)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        disabled={opening}
        className={
          className ||
          'fixed right-4 bottom-20 z-40 inline-flex items-center gap-2 rounded-full bg-danger-600 px-4 py-3 text-sm font-bold text-white shadow-[0_14px_30px_-10px_rgba(220,38,38,0.8)] transition hover:scale-105 hover:bg-danger-700 active:scale-95 focus:outline-none focus-visible:ring-4 focus-visible:ring-danger-500/40 sm:right-6 sm:bottom-6'
        }
        aria-label={hasOpenAlert ? 'View active SOS incident status' : 'Raise SOS emergency alert'}
      >
        <Siren className="h-4 w-4 shrink-0" />
        <span>{opening ? 'Checking…' : hasOpenAlert ? 'SOS Active' : 'SOS'}</span>
        {hasOpenAlert ? (
          <span className="absolute -top-1 -right-1 h-3 w-3 animate-ping rounded-full bg-white" aria-hidden="true" />
        ) : null}
      </button>

      {/* Raise Emergency SOS Confirmation Modal */}
      <Modal
        open={confirmOpen}
        onClose={() => !sending && setConfirmOpen(false)}
        title="Raise an emergency SOS?"
        subtitle="Alerts Bystander operations desk & counterpart participant immediately"
        size="md"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="ghost"
              className="w-full sm:w-auto"
              onClick={() => setConfirmOpen(false)}
              disabled={sending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="sos-raise-form"
              variant="danger"
              icon={Siren}
              loading={sending}
              className="w-full sm:w-auto"
            >
              {sending ? 'Raising SOS…' : 'Yes, raise SOS'}
            </Button>
          </div>
        }
      >
        <form id="sos-raise-form" onSubmit={handleTrigger} className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-danger-200 bg-danger-50 p-3.5 text-danger-800">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-danger-600" />
            <p className="min-w-0 flex-1 text-xs leading-relaxed">
              This alerts our on-call operations desk, shares your current GPS location (if permitted), and logs a high-priority safety incident on your booking.
            </p>
          </div>

          {activeAlert ? (
            <div className="flex flex-col gap-2.5 rounded-xl border border-primary-200 bg-primary-50/70 p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs font-bold text-ink">
                  Previous SOS · {activeAlert.incidentNumber} ({activeAlert.status})
                </p>
                <p className="mt-0.5 truncate text-[11px] text-muted">
                  {activeAlert.resolution?.resolutionNotes || activeAlert.summary || 'View Operations Desk timeline & updates'}
                </p>
              </div>
              <Button
                type="button"
                variant="soft"
                size="xs"
                className="w-full shrink-0 sm:w-auto"
                onClick={() => {
                  setConfirmOpen(false)
                  setStatusOpen(true)
                }}
              >
                View Updates
              </Button>
            </div>
          ) : null}

          {eligibleBookings.length > 0 ? (
            <div>
              <label htmlFor="sos-booking-select" className="block text-xs font-bold uppercase tracking-wider text-faint">
                Active booking
              </label>
              <select
                id="sos-booking-select"
                value={resolvedBookingId}
                onChange={(e) => setResolvedBookingId(e.target.value)}
                className="mt-1.5 w-full min-w-0 max-w-full truncate rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm font-medium text-ink shadow-xs transition focus:border-danger-500 focus:ring-2 focus:ring-danger-500/15 focus:outline-none"
              >
                {eligibleBookings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.shortId || formatShortId(b.id)} · {b.service} ({b.status} · {formatDate(b.date)})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div>
            <label htmlFor="sos-emergency-note" className="block text-xs font-bold uppercase tracking-wider text-faint">
              What is happening? (optional)
            </label>
            <textarea
              id="sos-emergency-note"
              rows={3}
              value={emergencyNote}
              onChange={(e) => setEmergencyNote(e.target.value)}
              placeholder="e.g. Patient needs urgent medical support, caretaker unresponsive, or safety concern…"
              maxLength={500}
              className="mt-1.5 w-full min-w-0 rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm text-ink shadow-xs transition placeholder:text-faint focus:border-danger-500 focus:ring-2 focus:ring-danger-500/15 focus:outline-none"
            />
          </div>
        </form>
      </Modal>

      {/* Dialog when no active booking exists */}
      <Modal
        open={noBookingOpen}
        onClose={() => setNoBookingOpen(false)}
        title="Active booking required for SOS"
        subtitle="SOS emergency alerts are linked to active care engagements"
        size="md"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" className="w-full sm:w-auto" onClick={() => setNoBookingOpen(false)}>
              Understood
            </Button>
            <Button
              variant="danger"
              icon={Siren}
              className="w-full sm:w-auto"
              onClick={() => {
                setNoBookingOpen(false)
                navigate(user?.role === 'caregiver' ? '/caregiver/ambulances' : '/customer/ambulances')
              }}
            >
              Call Local Ambulance
            </Button>
          </div>
        }
      >
        <div className="space-y-4 py-2">
          <div className="flex items-start gap-3 rounded-xl border border-warning-200 bg-warning-50 p-4 text-warning-900">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning-700" />
            <div className="text-sm">
              <p className="font-bold">No active care booking found</p>
              <p className="mt-1 leading-relaxed text-warning-800">
                In-app SOS alerts require an active booking with an assigned caretaker so operations can identify the participants and location.
              </p>
            </div>
          </div>
          <div className="rounded-xl border border-line bg-slate-50 p-4 text-xs text-muted">
            <p className="font-semibold text-ink">Need immediate emergency response?</p>
            <p className="mt-1">
              For life-threatening medical emergencies or immediate police assistance in India, please dial <strong>112</strong> directly or call a registered ambulance driver nearby.
            </p>
          </div>
        </div>
      </Modal>

      {/* Incident Status Modal */}
      <Modal
        open={statusOpen}
        onClose={() => setStatusOpen(false)}
        title="SOS Emergency Status"
        subtitle={activeAlert ? `Incident ${activeAlert.incidentNumber || activeAlert.id}` : 'No alert raised yet'}
        size="lg"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <Button
              variant="soft"
              icon={RefreshCw}
              loading={refreshing}
              className="w-full sm:w-auto"
              onClick={handleRefreshStatus}
            >
              Refresh status
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap">
              <Button variant="ghost" className="w-full sm:w-auto" onClick={() => setStatusOpen(false)}>
                Close
              </Button>
              <Button
                variant="outline"
                icon={Phone}
                className="w-full sm:w-auto"
                href={formatTelHref('+912248901100')}
                onClick={() => {
                  copyPhoneToClipboard('+912248901100')
                  toast.success('Calling Bystander Helpline: +91 22 4890 1100', {
                    description: 'Opening dialer & copied helpline number to clipboard.',
                  })
                }}
              >
                Call Helpline
              </Button>
              <Button
                variant="danger"
                icon={Siren}
                className="w-full sm:w-auto"
                onClick={() => {
                  setStatusOpen(false)
                  navigate(user?.role === 'caregiver' ? '/caregiver/ambulances' : '/customer/ambulances')
                }}
              >
                Call Local Ambulance
              </Button>
            </div>
          </div>
        }
      >
        {activeAlert ? (
          <div className="space-y-4">
            {recentIncidents.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {recentIncidents.slice(0, 4).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveAlert(item)}
                    className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                      item.id === activeAlert.id
                        ? 'border-primary-600 bg-primary-50 text-primary-800'
                        : 'border-line bg-white text-muted hover:text-ink'
                    }`}
                  >
                    {item.incidentNumber} · {item.status}
                  </button>
                ))}
              </div>
            ) : null}

            <SosIncidentOverview incident={activeAlert} />

            {hasOpenAlert ? (
              <form onSubmit={handleSendTimelineNote} className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={timelineNote}
                  onChange={(e) => setTimelineNote(e.target.value)}
                  placeholder="Send a live update to the operations desk…"
                  maxLength={300}
                  className="w-full min-w-0 flex-1 rounded-xl border border-line bg-white px-3.5 py-2 text-sm text-ink shadow-xs transition placeholder:text-faint focus:border-primary-500 focus:ring-2 focus:ring-primary-500/15 focus:outline-none"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="soft"
                  icon={Send}
                  loading={sendingNote}
                  disabled={timelineNote.trim().length < 3}
                  className="w-full shrink-0 sm:w-auto"
                >
                  Send update
                </Button>
              </form>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 rounded-xl border border-line bg-slate-50 p-3.5">
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-faint">
                  <MapPin className="h-3.5 w-3.5 shrink-0" /> Location
                </p>
                <p className="mt-1.5 break-words text-sm font-semibold text-ink">
                  {activeAlert.location?.label || 'Location not shared'}
                </p>
                <p className="break-words text-xs tabular-nums text-muted">
                  {activeAlert.location?.latitude && activeAlert.location?.longitude
                    ? `${activeAlert.location.latitude}, ${activeAlert.location.longitude}`
                    : 'Coordinates omitted (permission denied or unavailable)'}
                </p>
              </div>

              <div className="min-w-0 rounded-xl border border-line bg-slate-50 p-3.5">
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-faint">
                  <Siren className="h-3.5 w-3.5 shrink-0" /> External Dispatch Status
                </p>
                <p className="mt-1.5 break-words text-sm font-semibold text-ink">
                  {activeAlert.emergencyContactNotification?.status === 'not_configured'
                    ? 'Not Configured (In-App Only)'
                    : activeAlert.emergencyContactNotification?.status || 'Not Configured'}
                </p>
                <p className="break-words text-xs leading-relaxed text-muted">
                  {activeAlert.emergencyContactNotification?.notes ||
                    'Automated telephony/SMS emergency dispatch provider is not configured in this environment.'}
                </p>
              </div>
            </div>

            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-faint">
                Audit timeline & Admin updates
              </p>
              <SosTimelineList timeline={activeAlert.timeline || []} />
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-line bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-muted">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-faint" />
              <p>
                This incident is logged in the Bystander operational safety log. External emergency services (e.g., 112)
                are not automatically dispatched. In an immediate life-threatening emergency, always contact local authorities directly.
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">No active SOS alert has been recorded for this account.</p>
        )}
      </Modal>
    </>
  )
}

export default SosButton
