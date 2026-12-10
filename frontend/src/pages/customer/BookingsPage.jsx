import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, CalendarDays, ClipboardList, CreditCard, Eye, MessageSquare, Plus, SearchX, ShieldCheck, Star } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/context/AuthContext'
import { useData } from '@/context/DataContext'
import { useDebouncedValue, useDocumentTitle } from '@/hooks/useUi'
import { usePagination } from '@/hooks/usePagination'
import { formatCurrency, formatDate, formatShortId } from '@/utils/format'
import { formatDuration } from '@/utils/duration'
import { PageHeader } from '@/components/common/PageHeader'
import { SearchBar } from '@/components/common/SearchBar'
import { Tabs } from '@/components/common/Tabs'
import { DataTable } from '@/components/common/DataTable'
import { Pagination } from '@/components/common/Pagination'
import { StatusBadge } from '@/components/common/StatusBadge'
import { BookingCard } from '@/components/booking/BookingCard'
import { BookingPaymentModal } from '@/components/booking/BookingPaymentModal'
import { Button } from '@/components/common/Button'
import { Chip } from '@/components/common/Tabs'
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/States'
import { RatingModal } from '@/components/booking/RatingModal'
import { bookingService, reviewService, isMongoObjectId, getBookingSlug } from '@/services'

const STATUS_TABS = ['All', 'Pending', 'Confirmed', 'In Progress', 'Completed', 'Cancelled', 'Expired']
const PHASES = ['All', 'Current', 'Upcoming', 'Previous']

const startOfToday = () => {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  return now
}

/** Time-based grouping: what is happening now, what is still to come, what is done. */
const phaseOf = (b) => {
  if (b.status === 'In Progress') return 'Current'
  if (b.status === 'Completed' || b.status === 'Cancelled' || b.status === 'Rejected' || b.status === 'Expired') return 'Previous'
  const when = new Date(`${b.date}T00:00:00`)
  if (Number.isNaN(when.getTime())) return 'Upcoming'
  return when >= startOfToday() ? 'Upcoming' : 'Previous'
}

export function BookingsPage() {
  useDocumentTitle('My bookings')
  const navigate = useNavigate()
  const { user } = useAuth()
  const { caregivers, updateBooking, addTransaction, addReview, ensureConversation } = useData()

  const [realBookings, setRealBookings] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const [search, setSearch] = useState('')
  const [phase, setPhase] = useState('All')
  const [status, setStatus] = useState('All')
  const [onlyUnpaid, setOnlyUnpaid] = useState(false)
  const [payTarget, setPayTarget] = useState(null)
  const [rateTarget, setRateTarget] = useState(null)
  const [isMandatoryRating, setIsMandatoryRating] = useState(false)
  const debouncedSearch = useDebouncedValue(search)

  const fetchBookings = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await bookingService.getBookings()
      setRealBookings(res.bookings || [])
    } catch (err) {
      setError(err.message || 'Unable to load bookings from server')
      setRealBookings([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchBookings()
  }, [fetchBookings])

  const myBookings = useMemo(() => {
    return realBookings || []
  }, [realBookings])

  const caregiverName = (cgId, row) => {
    if (row?.caregiverName) return row.caregiverName
    if (row?.caregiver?.user?.fullName) return row.caregiver.user.fullName
    if (row?.caregiver?.fullName) return row.caregiver.fullName
    if (row?.caregiver?.name) return row.caregiver.name
    return 'Assigning…'
  }

  const counts = useMemo(() => {
    const c = { All: myBookings.length, Current: 0, Upcoming: 0, Previous: 0 }
    myBookings.forEach((b) => {
      c[phaseOf(b)] += 1
    })
    return c
  }, [myBookings])

  const canPay = (b) =>
    ['In Progress', 'Completed'].includes(b.status) &&
    !['Paid', 'Settled', 'Released', 'Escrow Held', 'Refunded', 'Cancelled'].includes(b.paymentStatus)
  const canRate = (b) =>
    b.status === 'Completed' &&
    ['Paid', 'Released', 'Settled'].includes(b.paymentStatus) &&
    !b.customerRating &&
    Boolean(b.caregiverId)

  const unpaidBookings = useMemo(() => myBookings.filter(canPay), [myBookings])
  const unpaidTotal = useMemo(
    () => unpaidBookings.reduce((sum, b) => sum + (Number(b.total) || 0), 0),
    [unpaidBookings],
  )

  const filtered = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase()
    return myBookings.filter((b) => {
      const matchesPhase = phase === 'All' || phaseOf(b) === phase
      const matchesStatus = status === 'All' || b.status === status
      const matchesUnpaid = !onlyUnpaid || canPay(b)
      const matchesSearch =
        !q ||
        b.id.toLowerCase().includes(q) ||
        (b.shortId || formatShortId(b.id)).toLowerCase().includes(q) ||
        b.ref?.toLowerCase().includes(q) ||
        b.service.toLowerCase().includes(q) ||
        b.patient?.name?.toLowerCase().includes(q)
      return matchesPhase && matchesStatus && matchesUnpaid && matchesSearch
    })
  }, [myBookings, debouncedSearch, phase, status, onlyUnpaid])

  const { page, totalPages, totalItems, pageItems, goto } = usePagination(filtered, 6)
  useEffect(() => {
    goto(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, phase, status, onlyUnpaid])

  const handlePaymentSuccess = async ({ booking: paidBooking, paymentStatus, methodLabel, txId }) => {
    const customerId = user?.id
    updateBooking(paidBooking.id, { paymentStatus })
    addTransaction({
      bookingId: paidBooking.id,
      ref: paidBooking.ref,
      customerId,
      caregiverId: paidBooking.caregiverId,
      amount: paidBooking.total,
      status: paymentStatus,
      method: methodLabel || 'UPI / Net Banking',
    })
    await fetchBookings()
    if (paidBooking.status === 'Completed' && !paidBooking.customerRating && paidBooking.caregiverId && !txId) {
      setRateTarget({ ...paidBooking, paymentStatus })
      setIsMandatoryRating(true)
    } else if (paidBooking.status === 'Completed' && !paidBooking.customerRating && paidBooking.caregiverId) {
      setRateTarget({ ...paidBooking, paymentStatus })
      setIsMandatoryRating(true)
    }
  }

  const handleSubmitRating = async (b, { criteria, average, comment }) => {
    const targetBookingId = b.dbId || b.id

    if (isMongoObjectId(targetBookingId)) {
      try {
        await reviewService.submitReview({
          bookingId: targetBookingId,
          rating: average,
          criteria,
          comment,
        })
      } catch (err) {
        console.error('[Review Submission Error]', err)
        toast.error('Unable to submit review', {
          description: err.message || 'Please check that the booking is completed and try again.',
        })
        return
      }
    }

    addReview({
      bookingId: b.id,
      caregiverId: b.caregiverId,
      customerId: b.customerId,
      customerName: user?.name || 'Customer',
      rating: average,
      criteria,
      comment: comment || 'Great service, thank you!',
    })
    updateBooking(b.id, { customerRating: { ...criteria, average, at: new Date().toISOString() } })
    toast.success('Thank you for your review!', {
      description: `${caregiverName(b.caregiverId)} received your ${average}-star rating.`,
    })
  }

  const handleMessage = (b) => {
    const cg = caregivers.find((c) => c.id === b.caregiverId)
    const threadId = ensureConversation({
      bookingRef: b.ref,
      audienceRole: 'customer',
      name: cg?.name || 'Care Coordinator',
      roleLabel: cg?.qualification || 'Bystander support',
      avatar: cg?.photo || '',
      firstMessage: `Hi, I'm reaching out regarding booking ${b.shortId || formatShortId(b.id)} (${b.service} on ${formatDate(b.date)}).`,
    })
    navigate(`/customer/messages?thread=${threadId}`)
  }

  const columns = [
    {
      key: 'id',
      header: 'Booking ID',
      render: (b) => (
        <div title={b.id}>
          <p className="font-display text-sm font-bold text-ink">{b.shortId || formatShortId(b.id)}</p>
          <p className="text-xs text-faint">{b.ref}</p>
        </div>
      ),
    },
    {
      key: 'patient',
      header: 'Patient',
      sortable: false,
      render: (b) => (
        <div>
          <p className="font-medium text-ink">{b.patient?.name}</p>
          <p className="text-xs text-faint">
            {b.patient?.age} yrs · {b.patient?.relation}
          </p>
        </div>
      ),
    },
    { key: 'service', header: 'Service' },
    { key: 'caregiver', header: 'Caretaker', sortKey: 'caregiverName', render: (b) => caregiverName(b.caregiverId) },
    {
      key: 'date',
      header: 'Date & duration',
      render: (b) => (
        <div>
          <p className="font-medium text-ink">{formatDate(b.date, { long: true })}</p>
          <p className="text-xs text-faint">
            {b.startTime} · {formatDuration(b.hours, { short: true })}
          </p>
        </div>
      ),
    },
    {
      key: 'total',
      header: 'Total price',
      align: 'right',
      render: (b) => <span className="font-semibold tabular-nums text-ink">{formatCurrency(b.total)}</span>,
    },
    {
      key: 'paymentStatus',
      header: 'Payment',
      render: (b) => <StatusBadge status={b.paymentStatus} size="sm" />,
    },
    {
      key: 'status',
      header: 'Status',
      render: (b) => <StatusBadge status={b.status} size="sm" />,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      sortable: false,
      render: (b) => (
        <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          {canPay(b) ? (
            <Button size="xs" variant="success" icon={CreditCard} onClick={() => setPayTarget(b)}>
              Pay Now
            </Button>
          ) : null}
          {canRate(b) ? (
            <Button size="xs" variant="warning" icon={Star} onClick={() => setRateTarget(b)}>
              Rate
            </Button>
          ) : null}
          {b.status !== 'Cancelled' ? (
            <Button size="xs" variant="info" icon={MessageSquare} onClick={() => handleMessage(b)}>
              Message
            </Button>
          ) : null}
          <Button size="xs" variant="soft" icon={Eye} onClick={() => navigate(`/customer/bookings/${getBookingSlug(b)}`)}>
            View
          </Button>
        </div>
      ),
    },
  ]

  const rows = pageItems.map((b) => ({ ...b, caregiverName: caregiverName(b.caregiverId) }))

  const hasFilters = Boolean(search) || phase !== 'All' || status !== 'All' || onlyUnpaid

  return (
    <div className="space-y-6">
      <PageHeader
        title="My bookings"
        subtitle="Track every care visit — from request to completion."
        action={
          <Button to="/customer/book-caregiver" icon={Plus}>
            New booking
          </Button>
        }
      />

      {unpaidBookings.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-warning-300 bg-warning-50/80 p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-warning-500 text-white">
              <AlertCircle className="h-5 w-5" />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-warning-900">
                {unpaidBookings.length} {unpaidBookings.length === 1 ? 'Service' : 'Services'} with Payment Pending ·{' '}
                {formatCurrency(unpaidTotal)}
              </p>
              <p className="mt-0.5 text-xs text-warning-800">
                Complete payment using UPI, Card, or Net Banking for unpaid services below.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              size="xs"
              variant={onlyUnpaid ? 'primary' : 'outline'}
              onClick={() => setOnlyUnpaid((v) => !v)}
            >
              {onlyUnpaid ? 'Show all' : `Filter Payment Pending (${unpaidBookings.length})`}
            </Button>
            <Button
              size="xs"
              variant="success"
              icon={ShieldCheck}
              onClick={() => setPayTarget(unpaidBookings[0])}
            >
              Pay {unpaidBookings[0].shortId || formatShortId(unpaidBookings[0].id)} ({formatCurrency(unpaidBookings[0].total)})
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by time period">
        {PHASES.map((p) => (
          <Chip key={p} selected={phase === p && !onlyUnpaid} onClick={() => { setOnlyUnpaid(false); setPhase(p) }}>
            {`${p} · ${counts[p]}`}
          </Chip>
        ))}
        {unpaidBookings.length > 0 ? (
          <Chip selected={onlyUnpaid} onClick={() => setOnlyUnpaid((v) => !v)}>
            {`Payment Pending · ${unpaidBookings.length}`}
          </Chip>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search by booking ID, patient or service…"
          className="sm:max-w-sm sm:flex-1"
        />
        <Tabs
          tabs={STATUS_TABS.map((s) => ({
            id: s,
            label: s,
            count: s === 'All' ? myBookings.length : myBookings.filter((b) => b.status === s).length,
          }))}
          active={status}
          onChange={setStatus}
          size="sm"
        />
      </div>

      {loading ? (
        <TableSkeleton rows={5} cols={5} />
      ) : error ? (
        <div className="rounded-card border border-line bg-white shadow-card">
          <ErrorState
            title="Unable to load bookings"
            description={error}
            onRetry={fetchBookings}
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-card border border-line bg-white shadow-card">
          <EmptyState
            icon={SearchX}
            title="No bookings found"
            description={
              hasFilters
                ? 'Try clearing the search or switching the period and status filters.'
                : 'You have not booked a caretaker yet.'
            }
            action={
              hasFilters ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch('')
                    setPhase('All')
                    setStatus('All')
                    setOnlyUnpaid(false)
                  }}
                >
                  Clear filters
                </Button>
              ) : (
                <Button to="/customer/book-caregiver" icon={CalendarDays}>
                  Book a caretaker
                </Button>
              )
            }
          />
        </div>
      ) : (
        <>
          <div className="hidden lg:block">
            <DataTable
              columns={columns}
              data={rows}
              keyExtractor={(row) => row.id}
              onRowClick={(row) => navigate(`/customer/bookings/${getBookingSlug(row)}`)}
              initialSort={{ key: 'date', dir: 'desc' }}
              emptyTitle="No bookings found"
              emptyIcon={ClipboardList}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:hidden">
            {pageItems.map((b) => (
              <BookingCard
                key={b.id}
                booking={b}
                caregiverName={caregiverName(b.caregiverId, b)}
                to={`/customer/bookings/${getBookingSlug(b)}`}
                actions={
                  <>
                    {canPay(b) ? (
                      <Button size="xs" variant="success" icon={CreditCard} onClick={() => setPayTarget(b)}>
                        Pay Now
                      </Button>
                    ) : null}
                    {canRate(b) ? (
                      <Button size="xs" variant="warning" icon={Star} onClick={() => setRateTarget(b)}>
                        Rate
                      </Button>
                    ) : null}
                    {b.status !== 'Cancelled' ? (
                      <Button size="xs" variant="info" icon={MessageSquare} onClick={() => handleMessage(b)}>
                        Message
                      </Button>
                    ) : null}
                    <Button size="xs" variant="soft" icon={Eye} onClick={() => navigate(`/customer/bookings/${getBookingSlug(b)}`)}>
                      View
                    </Button>
                  </>
                }
              />
            ))}
          </div>

          <Pagination page={page} totalPages={totalPages} onPageChange={goto} totalItems={totalItems} />
        </>
      )}

      <BookingPaymentModal
        open={Boolean(payTarget)}
        onClose={() => setPayTarget(null)}
        booking={payTarget}
        customerName={user?.name}
        customerEmail={user?.email}
        customerPhone={user?.phone}
        onPaymentSuccess={handlePaymentSuccess}
      />

      <RatingModal
        open={Boolean(rateTarget)}
        mandatory={isMandatoryRating}
        onClose={() => {
          if (!isMandatoryRating) setRateTarget(null)
        }}
        subjectName={rateTarget ? caregiverName(rateTarget.caregiverId) : ''}
        onSubmit={(rating) => {
          if (rateTarget) {
            handleSubmitRating(rateTarget, rating)
            setIsMandatoryRating(false)
            setRateTarget(null)
          }
        }}
      />
    </div>
  )
}

export default BookingsPage
