import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  Clock,
  MessageSquare,
  Receipt,
  RefreshCw,
  ShieldAlert,
  Siren,
  Stethoscope,
  Star,
  UserRound,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/context/AuthContext'
import { useDocumentTitle } from '@/hooks/useUi'
import { formatCurrency, formatDate, formatShortId, formatTime, relativeTime } from '@/utils/format'
import { formatDuration } from '@/utils/duration'
import { PageHeader } from '@/components/common/PageHeader'
import { StatCard } from '@/components/common/StatCard'
import { Card, CardBody, CardHeader } from '@/components/common/Card'
import { Button } from '@/components/common/Button'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Avatar } from '@/components/common/Avatar'
import { ProgressBar } from '@/components/common/Tabs'
import { EmptyState } from '@/components/common/States'
import { RatingModal } from '@/components/booking/RatingModal'
import { SosIncidentOverview, SosTimelineList } from '@/components/common/SosIncidentDetails'
import { bookingService } from '@/services/bookingService'
import { getBookingSlug } from '@/services/adapters'
import { notificationService } from '@/services/notificationService'
import { reviewService } from '@/services/reviewService'
import { sosService } from '@/services/sosService'
import { onSosUpdated } from '@/services/socket'

const toneIcons = {
  success: CheckCircle2,
  warning: ShieldAlert,
  danger: ShieldAlert,
  info: MessageSquare,
}

const toneDots = {
  success: 'bg-success-500',
  warning: 'bg-warning-400',
  danger: 'bg-danger-500',
  info: 'bg-accent-400',
}

const QUICK_LINKS = [
  { to: '/customer/invoices', label: 'Invoices', hint: 'Download GST invoices', icon: Receipt },
  { to: '/customer/messages', label: 'Messages', hint: 'Chat with caretakers', icon: MessageSquare },
  { to: '/customer/complaints', label: 'Complaints', hint: 'Raise or track issues', icon: ShieldAlert },
  { to: '/customer/profile', label: 'Profile', hint: 'Personal details & preferences', icon: UserRound },
]

export function DashboardPage() {
  useDocumentTitle('Dashboard')
  const { user } = useAuth()
  const [realBookings, setRealBookings] = useState([])
  const [realNotifications, setRealNotifications] = useState([])
  const [sosIncidents, setSosIncidents] = useState([])
  const [selectedSosId, setSelectedSosId] = useState('')
  const [rateTarget, setRateTarget] = useState(null)

  const firstName = (user?.name || user?.fullName || 'Customer').split(' ')[0]

  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'

  const loadDashboard = useCallback(async () => {
    try {
      const [bookingsRes, notificationsRes, sosRes] = await Promise.allSettled([
        bookingService.getBookings({ limit: 50 }),
        notificationService.getNotifications({ limit: 10 }),
        sosService.getSosIncidents({ limit: 5 }),
      ])

      if (bookingsRes.status === 'fulfilled') {
        setRealBookings(bookingsRes.value?.bookings || [])
      }
      if (notificationsRes.status === 'fulfilled') {
        setRealNotifications(notificationsRes.value?.notifications || [])
      }
      if (sosRes.status === 'fulfilled') {
        setSosIncidents(sosRes.value?.incidents || [])
      }
    } catch (err) {
      console.warn('[Customer Dashboard Load Error]', err)
    }
  }, [])

  useEffect(() => {
    loadDashboard()
  }, [loadDashboard])

  useEffect(() => {
    const unsubscribe = onSosUpdated(() => {
      loadDashboard()
    })
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [loadDashboard])

  const activeSosIncident = useMemo(() => {
    if (!sosIncidents.length) return null
    if (selectedSosId) {
      const match = sosIncidents.find((i) => i.id === selectedSosId)
      if (match) return match
    }
    return (
      sosIncidents.find((i) => i.status === 'Open' || i.status === 'Under Investigation') ||
      sosIncidents[0]
    )
  }, [sosIncidents, selectedSosId])

  const caregiverFor = useCallback((b) => {
    if (!b) return null
    if (b.caregiver && typeof b.caregiver === 'object') {
      return {
        name: b.caregiver.fullName || b.caregiver.name || b.caregiverName || 'Caretaker',
        photo: b.caregiver.photo || b.caregiver.avatar || null,
        qualification: b.caregiver.qualification || 'Certified Caretaker',
        verified: Boolean(b.caregiver.verified),
      }
    }
    if (b.caregiverName) {
      return {
        name: b.caregiverName,
        qualification: 'Certified Caretaker',
        verified: true,
      }
    }
    return null
  }, [])

  const { myBookings, active, upcoming, previous, completedCount } = useMemo(() => {
    const list = realBookings || []
    const today = new Date().toISOString().slice(0, 10)
    const inProgress = list.find((b) => b.status === 'In Progress') || list.find((b) => b.status === 'Confirmed') || null
    const upcomingList = list
      .filter((b) => (b.status === 'Pending' || b.status === 'Confirmed') && b.id !== inProgress?.id && (b.date >= today || !b.date))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''))
    const completed = list.filter((b) => b.status === 'Completed')
    const previousList = [...completed].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 3)

    return {
      myBookings: list,
      active: inProgress,
      upcoming: upcomingList,
      previous: previousList,
      completedCount: completed.length,
    }
  }, [realBookings])

  const pendingRequestsWithApplicants = useMemo(() => {
    return myBookings.filter(
      (b) => b.status === 'Pending' && !b.caregiverId && Array.isArray(b.applicants) && b.applicants.length > 0
    )
  }, [myBookings])

  const expiredUnacceptedRequests = useMemo(() => {
    return myBookings.filter(
      (b) =>
        ['Pending', 'Expired'].includes(b.status) &&
        !b.caregiverId &&
        (!Array.isArray(b.applicants) || b.applicants.length === 0) &&
        (b.status === 'Expired' ||
          b.isBroadcastExpired ||
          (b.broadcastExpiresAt && new Date(b.broadcastExpiresAt).getTime() <= Date.now()))
    )
  }, [myBookings])

  const totalApplicantsCount = useMemo(() => {
    return pendingRequestsWithApplicants.reduce((sum, b) => sum + (b.applicants?.length || 0), 0)
  }, [pendingRequestsWithApplicants])

  const activity = useMemo(() => {
    return (realNotifications || []).slice(0, 6)
  }, [realNotifications])

  const activeCaregiver = caregiverFor(active)
  const activeStepsDone = active?.timeline?.filter((t) => t.status === 'completed').length || 1
  const activeStepsTotal = active?.timeline?.length || 5

  const handleSubmitRating = async (b, { average, comment }) => {
    try {
      await reviewService.submitReview({
        bookingId: b.id || b._id,
        rating: average,
        comment: comment || 'Great service, thank you!',
      })
      toast.success('Thank you for your review!', {
        description: `${caregiverFor(b)?.name || 'Your caretaker'} received your ${average}-star rating.`,
      })
      setRateTarget(null)
      loadDashboard()
    } catch (err) {
      toast.error('Review submission failed', {
        description: err?.message || 'Unable to submit review. Please try again.',
      })
    }
  }

  const handleMarkRead = async (id) => {
    try {
      await notificationService.markOneAsRead(id)
      setRealNotifications((prev) =>
        prev ? prev.map((n) => (n.id === id ? { ...n, read: true } : n)) : []
      )
    } catch {
      setRealNotifications((prev) =>
        prev ? prev.map((n) => (n.id === id ? { ...n, read: true } : n)) : []
      )
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${greeting}, ${firstName}`}
        subtitle="Here's what is happening with your care bookings today."
        action={
          <Button to="/customer/book-caregiver" icon={CalendarPlus}>
            Book a caretaker
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label="Active bookings"
          value={active ? 1 : 0}
          icon={Stethoscope}
          tone="primary"
          hint={active ? active.service : 'None in progress'}
          delay={0}
        />
        <StatCard
          label="Upcoming bookings"
          value={upcoming.length}
          icon={CalendarClock}
          tone="accent"
          hint={upcoming[0] ? `Next on ${formatDate(upcoming[0].date)}` : 'Nothing scheduled'}
          delay={0.05}
        />
        <StatCard
          label="Completed services"
          value={completedCount}
          icon={CheckCircle2}
          tone="success"
          trend={12}
          hint="Across all time"
          delay={0.1}
        />
      </div>

      {pendingRequestsWithApplicants.length > 0 ? (
        <div className="relative overflow-hidden rounded-2xl border-2 border-primary-500/40 bg-gradient-to-r from-mint-50/90 via-white to-mint-50/50 p-5 shadow-sm">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-primary-600 to-mint-600 text-white shadow-xs">
                <Users className="h-6 w-6" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-base font-bold text-ink">
                    {totalApplicantsCount} Caretaker{totalApplicantsCount === 1 ? '' : 's'} Accepted Your Care Request!
                  </h3>
                  <span className="inline-flex items-center rounded-full bg-primary-100 px-2.5 py-0.5 text-xs font-bold text-primary-800">
                    Action Required
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted leading-relaxed max-w-2xl">
                  Verified caretakers have submitted offers for your care booking{pendingRequestsWithApplicants.length > 1 ? 's' : ''}. Review their profiles, ratings, verified badges, and hourly rates to confirm your caretaker.
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                to="/customer/accepted-caretakers"
                variant="primary"
                size="sm"
                iconRight={ArrowRight}
              >
                Review & Choose Caretaker
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {expiredUnacceptedRequests.length > 0 ? (
        <div className="relative overflow-hidden rounded-2xl border-2 border-amber-300 bg-gradient-to-r from-amber-50/90 via-white to-amber-50/50 p-5 shadow-sm">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-amber-100 text-amber-700 shadow-xs">
                <Clock className="h-6 w-6" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-base font-bold text-ink">
                    1-Hour Window Elapsed — Choose Any Caretaker Directly
                  </h3>
                  <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-900">
                    {expiredUnacceptedRequests.length} Request{expiredUnacceptedRequests.length > 1 ? 's' : ''}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted leading-relaxed max-w-2xl">
                  No caretaker accepted within 1 hour. Browse the full verified caretakers list and send your request directly to the caretaker you prefer.
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                to={`/customer/bookings/${getBookingSlug(expiredUnacceptedRequests[0])}`}
                variant="primary"
                size="sm"
                iconRight={ArrowRight}
              >
                Pick Caretaker & Send Request
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {activeSosIncident ? (
            <Card className="border-danger-200/80 shadow-sm">
              <CardHeader
                title="Emergency SOS & Operations Desk Updates"
                subtitle="Live updates from Operations Desk & Admin triage"
                icon={Siren}
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" size="xs" icon={RefreshCw} onClick={loadDashboard}>
                      Refresh
                    </Button>
                    {activeSosIncident.bookingId ? (
                      <Button to={`/customer/bookings/${activeSosIncident.bookingId}`} variant="outline" size="xs">
                        Booking {formatShortId(activeSosIncident.bookingId)}
                      </Button>
                    ) : null}
                  </div>
                }
              />
              <CardBody className="space-y-4">
                {sosIncidents.length > 1 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {sosIncidents.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedSosId(item.id)}
                        className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                          item.id === activeSosIncident.id
                            ? 'border-primary-600 bg-primary-50 text-primary-800'
                            : 'border-line bg-white text-muted hover:text-ink'
                        }`}
                      >
                        {item.incidentNumber} · {item.status}
                      </button>
                    ))}
                  </div>
                ) : null}
                <SosIncidentOverview incident={activeSosIncident} />
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-faint">
                    All Admin & Incident Updates
                  </p>
                  <SosTimelineList timeline={activeSosIncident.timeline || []} />
                </div>
              </CardBody>
            </Card>
          ) : null}

          {active ? (
            <Card>
              <CardHeader
                title="Active booking"
                subtitle={`${active.service} · ${active.careType}`}
                action={<StatusBadge status={active.status} />}
              />
              <CardBody className="space-y-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <Avatar src={activeCaregiver?.photo} name={activeCaregiver?.name || 'Caretaker'} size="lg" verified={activeCaregiver?.verified} />
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-base font-bold text-ink">
                      {activeCaregiver?.name || 'Caretaker being assigned'}
                    </p>
                    <p className="mt-0.5 text-sm text-muted">
                      {activeCaregiver?.qualification} · {formatCurrency(active.hourlyRate)}/hr
                    </p>
                    <p className="mt-1 text-xs text-faint">
                      Patient {active.patient?.name} · {active.startTime} start ·{' '}
                      {formatDuration(active.hours, { short: true })} on {formatDate(active.date, { long: true })}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button to={`/customer/bookings/${getBookingSlug(active)}`} variant="outline" size="sm">
                      View booking
                    </Button>
                    <Button to="/customer/messages" size="sm" icon={MessageSquare}>
                      Message
                    </Button>
                  </div>
                </div>
                <div>
                  <div className="mb-2 flex items-center justify-between text-xs font-semibold text-muted">
                    <span>
                      Step {Math.min(activeStepsDone + 1, activeStepsTotal)} of {activeStepsTotal}
                    </span>
                    <span>{Math.round((activeStepsDone / activeStepsTotal) * 100)}% complete</span>
                  </div>
                  <ProgressBar value={activeStepsDone} max={activeStepsTotal} tone="primary" />
                </div>
              </CardBody>
            </Card>
          ) : (
            <Card>
              <EmptyState
                icon={Stethoscope}
                title="No active booking right now"
                description="When you book a caretaker, the live status will appear here."
                action={
                  <Button to="/customer/book-caregiver" icon={CalendarPlus}>
                    Book a caretaker
                  </Button>
                }
              />
            </Card>
          )}

          <Card>
            <CardHeader
              title="Upcoming bookings"
              subtitle="Your next scheduled visits"
              action={
                <Button to="/customer/bookings" variant="link" size="sm" iconRight={ArrowRight}>
                  View all
                </Button>
              }
            />
            <CardBody className="divide-y divide-line p-0">
              {upcoming.length ? (
                upcoming.slice(0, 3).map((b) => {
                  const cg = caregiverFor(b)
                  return (
                    <Link
                      key={b.id}
                      to={`/customer/bookings/${getBookingSlug(b)}`}
                      className="flex items-center gap-4 px-5 py-4 transition hover:bg-mint-50/60"
                    >
                      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-mint-100 text-primary-700">
                        <CalendarClock className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-ink">{b.service}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" /> {formatDate(b.date)} · {b.startTime}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <UserRound className="h-3 w-3" /> {cg?.name || 'Assigning caretaker'}
                          </span>
                        </p>
                      </div>
                      <div className="hidden text-right sm:block">
                        <p className="text-sm font-bold tabular-nums text-ink">{formatCurrency(b.total)}</p>
                        <StatusBadge status={b.status} size="sm" />
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-faint" />
                    </Link>
                  )
                })
              ) : (
                <EmptyState
                  icon={CalendarClock}
                  title="Nothing upcoming"
                  description="Schedule a visit and it will show up here."
                  action={
                    <Button to="/customer/book-caregiver" variant="secondary" size="sm" icon={CalendarPlus}>
                      Book a caretaker
                    </Button>
                  }
                  className="py-10"
                />
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Previous bookings"
              subtitle="Completed visits — revisit or rate them"
              action={
                <Button to="/customer/bookings" variant="link" size="sm" iconRight={ArrowRight}>
                  View all
                </Button>
              }
            />
            <CardBody className="divide-y divide-line p-0">
              {previous.length ? (
                previous.map((b) => {
                  const cg = caregiverFor(b)
                  return (
                    <div key={b.id} className="flex items-center gap-4 px-5 py-4">
                      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-success-50 text-success-700">
                        <CheckCircle2 className="h-5 w-5" />
                      </span>
                      <Link to={`/customer/bookings/${getBookingSlug(b)}`} className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-ink">{b.service}</p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" /> {formatDate(b.date)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <UserRound className="h-3 w-3" /> {cg?.name || 'Caretaker'}
                          </span>
                        </p>
                      </Link>
                      <div className="hidden text-right sm:block">
                        <p className="text-sm font-bold tabular-nums text-ink">{formatCurrency(b.total)}</p>
                        {b.customerRating ? (
                          <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-amber-600">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-400" /> {b.customerRating.average}
                          </p>
                        ) : (
                          <StatusBadge status={b.status} size="sm" />
                        )}
                      </div>
                      {!b.customerRating ? (
                        <Button size="xs" variant="outline" icon={Star} onClick={() => setRateTarget(b)}>
                          Rate
                        </Button>
                      ) : null}
                      <ArrowRight className="h-4 w-4 shrink-0 text-faint" />
                    </div>
                  )
                })
              ) : (
                <EmptyState
                  icon={CheckCircle2}
                  title="No previous bookings"
                  description="Completed visits will appear here once your first service finishes."
                  className="py-10"
                />
              )}
            </CardBody>
          </Card>


        </div>

        <div className="space-y-6">
          <Card>
            <CardBody className="flex items-center gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-success-50 text-success-700">
                <CheckCircle2 className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <p className="font-display text-2xl font-extrabold tabular-nums text-ink">{completedCount}</p>
                <p className="text-sm text-muted">Completed services</p>
              </div>
              <Button to="/customer/bookings" variant="ghost" size="sm" className="ml-auto shrink-0">
                History
              </Button>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Quick access" />
            <CardBody className="space-y-2">
              {QUICK_LINKS.map((q) => (
                <Link
                  key={q.to}
                  to={q.to}
                  className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-3 transition hover:border-primary-200 hover:bg-mint-50/60"
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-mint-100 text-primary-700">
                    <q.icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-ink">{q.label}</p>
                    <p className="truncate text-xs text-muted">{q.hint}</p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-faint" />
                </Link>
              ))}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Recent activity" subtitle="Updates on your account" />
            <CardBody className="divide-y divide-line p-0">
              {activity.length ? (
                activity.map((n) => {
                  const Icon = toneIcons[n.tone] || MessageSquare
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => !n.read && handleMarkRead(n.id)}
                      className="flex w-full items-start gap-3 px-5 py-3.5 text-left transition hover:bg-mint-50/60"
                    >
                      <span className="relative mt-0.5 shrink-0">
                        <span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-muted">
                          <Icon className="h-4 w-4" />
                        </span>
                        {!n.read ? (
                          <span className={`absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-white ${toneDots[n.tone] || 'bg-accent-400'}`} />
                        ) : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm ${n.read ? 'text-muted' : 'font-bold text-ink'}`}>{n.title}</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{n.body}</span>
                        <span className="mt-1 block text-[11px] text-faint">{relativeTime(n.time)}</span>
                      </span>
                    </button>
                  )
                })
              ) : (
                <EmptyState icon={MessageSquare} title="No activity yet" description="Booking and payment updates will appear here." className="py-10" />
              )}
            </CardBody>
          </Card>

          <Card className="bg-mint-50/60">
            <CardBody className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white text-primary-700 shadow-card">
                <Stethoscope className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm font-bold text-ink">Need help choosing?</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Our care coordinators can help you pick the right service for {user?.patientInfo?.name || 'your loved one'}.
                </p>
                {myBookings.length ? (
                  <p className="mt-2 text-xs text-faint">
                    Last visit: {formatDate(myBookings[myBookings.length - 1]?.createdAt || myBookings[myBookings.length - 1]?.date)}
                  </p>
                ) : null}
              </div>
            </CardBody>
          </Card>
        </div>
      </div>

      <RatingModal
        open={Boolean(rateTarget)}
        onClose={() => setRateTarget(null)}
        subjectName={rateTarget ? caregiverFor(rateTarget)?.name || '' : ''}
        onSubmit={(rating) => rateTarget && handleSubmitRating(rateTarget, rating)}
      />
    </div>
  )
}

export default DashboardPage
