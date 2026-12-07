import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { AlertCircle, Download, IndianRupee, Lock, Percent, RotateCcw, SearchX, TrendingUp, XCircle } from 'lucide-react'
import { useDebouncedValue, useDocumentTitle } from '@/hooks/useUi'
import { usePagination } from '@/hooks/usePagination'
import { downloadText, formatCurrency, formatDate, formatShortId, toCSV } from '@/utils/format'
import { PageHeader } from '@/components/common/PageHeader'
import { StatCard } from '@/components/common/StatCard'
import { Card, CardBody, CardHeader } from '@/components/common/Card'
import { Button } from '@/components/common/Button'
import { SearchBar } from '@/components/common/SearchBar'
import { Tabs } from '@/components/common/Tabs'
import { DataTable } from '@/components/common/DataTable'
import { Pagination } from '@/components/common/Pagination'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Modal } from '@/components/common/Modal'
import { EmptyState, TableSkeleton } from '@/components/common/States'
import { PriceBreakdown } from '@/components/common/TimelinePrice'
import { FormField, Select } from '@/components/forms/FormField'
import { adminService } from '@/services/adminService'
import { bookingService } from '@/services'

const RANGES = [
  { id: 'all', label: 'All time' },
  { id: '7', label: 'Last 7 days' },
  { id: '30', label: 'Last 30 days' },
  { id: '90', label: 'Last 90 days' },
]

const STATUS_TABS = ['All', 'Payment Pending', 'Escrow Held', 'Released', 'Cancelled']

const tooltipStyle = {
  borderRadius: 12,
  border: '1px solid #E6ECF2',
  boxShadow: '0 10px 28px -18px rgba(16,42,67,0.35)',
  fontSize: 12,
  color: '#172B3A',
}

const rupeeTick = (v) => `₹${(v / 1000).toFixed(0)}k`

function splitFor(tx) {
  const subtotal = Math.max(0, Math.round(tx.amount / 1.18) - 49)
  const platformFee = 49
  const tax = Math.max(0, tx.amount - subtotal - platformFee)
  return { subtotal, platformFee, tax }
}

export function PaymentsPage() {
  useDocumentTitle('Payments')

  const [range, setRange] = useState('all')
  const [status, setStatus] = useState('All')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const debouncedSearch = useDebouncedValue(search)

  const [rangeTransactions, setRangeTransactions] = useState([])
  const [unpaidBookingRows, setUnpaidBookingRows] = useState([])
  const [liveStats, setLiveStats] = useState(null)
  const [revenueSplit, setRevenueSplit] = useState([])

  // Load real continuous rolling 6-month revenue split from MongoDB
  useEffect(() => {
    adminService
      .getAdminMetrics()
      .then((res) => {
        if (res?.revenueSplit && Array.isArray(res.revenueSplit)) {
          setRevenueSplit(res.revenueSplit)
        }
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    let mounted = true
    setIsLoading(true)
    Promise.allSettled([
      adminService.getAdminPayments({
        status: 'all',
        range,
        limit: 100,
      }),
      bookingService.getBookings({ limit: 100 }),
    ])
      .then(([payRes, bookingsRes]) => {
        if (!mounted) return
        const txList =
          payRes.status === 'fulfilled' ? payRes.value?.transactions || [] : []
        const statsObj = payRes.status === 'fulfilled' ? payRes.value?.stats : null
        setRangeTransactions(txList)
        if (statsObj) setLiveStats(statsObj)

        const existingTxBookingIds = new Set(
          txList
            .flatMap((t) => [t.rawBookingId, t.bookingId])
            .filter(Boolean)
            .map((idVal) => String(idVal)),
        )
        const allBookingsList =
          bookingsRes.status === 'fulfilled' ? bookingsRes.value?.bookings || [] : []

        const cutoffMs = range === 'all' ? 0 : Date.now() - Number(range || 30) * 86400000
        const pendingRows = allBookingsList
          .filter((b) => {
            if (['Cancelled', 'Rejected', 'Expired'].includes(b.status)) return false
            if (['Paid', 'Settled', 'Released', 'Escrow Held', 'Refunded', 'Cancelled', 'Expired', 'Rejected'].includes(b.paymentStatus)) {
              return false
            }
            const shortRef = b.shortId || formatShortId(b.id)
            if (existingTxBookingIds.has(String(b.id)) || existingTxBookingIds.has(shortRef)) return false
            if (range === 'all') return true
            const createdMs = new Date(b.createdAt || b.date || Date.now()).getTime()
            return Number.isNaN(createdMs) || createdMs >= cutoffMs
          })
          .map((b) => ({
            id: `PENDING-${(b.shortId || formatShortId(b.id)).replace('BK-', '')}`,
            bookingId: b.shortId || formatShortId(b.id),
            rawBookingId: b.id,
            date: b.createdAt || b.date,
            customerName: b.customerName || b.customer?.fullName || 'Customer',
            caregiverName: b.caregiverName || b.caregiver?.user?.fullName || 'Unassigned',
            service: b.service,
            method: 'Awaiting Payment',
            amount: Number(b.total || 0),
            commission: Number(b.commission || 0),
            payout: Math.max(0, Number(b.subtotal || 0) - Number(b.commission || 0)),
            status: 'Payment Pending',
            type: `Unpaid Booking (${b.status})`,
          }))

        setUnpaidBookingRows(pendingRows)
      })
      .finally(() => {
        if (mounted) setIsLoading(false)
      })

    return () => {
      mounted = false
    }
  }, [range])

  const combinedRecords = useMemo(() => {
    return [...unpaidBookingRows, ...rangeTransactions]
  }, [unpaidBookingRows, rangeTransactions])

  const tabCounts = useMemo(() => {
    return {
      'All': combinedRecords.length,
      'Payment Pending': combinedRecords.filter((t) => t.status === 'Payment Pending').length,
      'Escrow Held': rangeTransactions.filter((t) => t.status === 'Escrow Held').length,
      'Released': rangeTransactions.filter((t) => t.status === 'Released').length,
      'Cancelled': rangeTransactions.filter((t) => t.status === 'Cancelled').length,
    }
  }, [combinedRecords, rangeTransactions])

  const displayedTransactions = useMemo(() => {
    let list = combinedRecords
    if (status !== 'All') {
      list = list.filter((t) => t.status === status)
    }
    const q = debouncedSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter((t) =>
      [t.id, t.bookingId, t.customerName, t.caregiverName, t.service, t.method]
        .join(' ')
        .toLowerCase()
        .includes(q),
    )
  }, [combinedRecords, status, debouncedSearch])

  const pendingAmount = useMemo(
    () =>
      combinedRecords
        .filter((r) => r.status === 'Payment Pending')
        .reduce((s, r) => s + (r.amount || 0), 0),
    [combinedRecords],
  )

  const displayedStats = useMemo(() => {
    if (liveStats) return liveStats
    return {
      gross: rangeTransactions.filter((t) => t.status !== 'Cancelled').reduce((s, t) => s + (t.amount || 0), 0),
      commission: rangeTransactions.filter((t) => t.status !== 'Cancelled').reduce((s, t) => s + (t.commission || 0), 0),
      cancelled: rangeTransactions.filter((t) => t.status === 'Cancelled').reduce((s, t) => s + (t.amount || 0), 0),
      escrow: rangeTransactions.filter((t) => t.status === 'Escrow Held').reduce((s, t) => s + (t.amount || 0), 0),
    }
  }, [liveStats, rangeTransactions])

  const { page, totalPages, totalItems, pageItems, goto } = usePagination(displayedTransactions, 8)
  useEffect(() => {
    goto(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, status, range, displayedTransactions.length])

  const handleExport = () => {
    const rows = displayedTransactions.map((t) => ({
      transactionId: t.id,
      date: t.date,
      booking: t.bookingId,
      customer: t.customerName,
      caregiver: t.caregiverName,
      service: t.service,
      method: t.method,
      amount: t.amount,
      commission: t.commission,
      payout: t.payout,
      status: t.status,
    }))
    downloadText(`bystander-transactions-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(rows))
    toast.success(`Exported ${rows.length} transaction${rows.length === 1 ? '' : 's'} to CSV`)
  }

  const columns = [
    {
      key: 'id',
      header: 'Transaction ID',
      render: (t) => (
        <div>
          <p className="font-display text-sm font-bold text-ink">{t.id}</p>
          <p className="text-xs text-faint">{t.type}</p>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Date',
      render: (t) => <span className="whitespace-nowrap tabular-nums">{formatDate(t.date, { long: true })}</span>,
    },
    { key: 'bookingId', header: 'Booking', render: (t) => <span className="text-primary-700">{t.bookingId}</span> },
    { key: 'customerName', header: 'Customer' },
    { key: 'caregiverName', header: 'Caretaker' },
    { key: 'service', header: 'Service' },
    { key: 'method', header: 'Method', sortable: false },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (t) => <span className="font-semibold tabular-nums text-ink">{formatCurrency(t.amount)}</span>,
    },
    {
      key: 'commission',
      header: 'Commission',
      align: 'right',
      render: (t) => (
        <span className="tabular-nums text-muted">{t.commission ? formatCurrency(t.commission) : '—'}</span>
      ),
    },
    {
      key: 'payout',
      header: 'Payout',
      align: 'right',
      render: (t) => <span className="tabular-nums text-muted">{t.payout ? formatCurrency(t.payout) : '—'}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (t) => <StatusBadge status={t.status} size="sm" />,
    },
  ]

  const split = selected ? splitFor(selected) : null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payments"
        subtitle="Every rupee moving through Bystander — escrow holdings, releases, refunds and commission."
        action={
          <Button variant="outline" icon={Download} onClick={handleExport} disabled={!displayedTransactions.length}>
            Export CSV
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard
          label="Gross transaction value"
          value={formatCurrency(displayedStats.gross)}
          icon={IndianRupee}
          tone="primary"
          hint={`${RANGES.find((r) => r.id === range)?.label} · ${displayedTransactions.length} transactions`}
          delay={0}
        />
        <StatCard
          label="Platform commission earned"
          value={formatCurrency(displayedStats.commission)}
          icon={Percent}
          tone="success"
          trend={9}
          hint="12% of gross value"
          delay={0.05}
        />
        <StatCard
          label="Cancelled orders"
          value={formatCurrency(displayedStats.cancelled || 0)}
          icon={XCircle}
          tone="danger"
          hint="Orders cancelled before payment"
          delay={0.1}
        />
        <StatCard
          label="Escrow held"
          value={formatCurrency(displayedStats.escrow)}
          icon={Lock}
          tone="info"
          hint="Awaiting service completion"
          delay={0.15}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="Revenue & commission"
            subtitle="Monthly gross revenue against platform commission collected (live continuous time-series)"
            icon={TrendingUp}
          />
          <CardBody>
            <div dir="ltr" className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={revenueSplit} margin={{ top: 8, right: 8, left: -4, bottom: 0 }}>
                  <defs>
                    <linearGradient id="payRevenueFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0F766E" stopOpacity={0.26} />
                      <stop offset="100%" stopColor="#0F766E" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="payCommissionFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#38BDF8" stopOpacity={0.32} />
                      <stop offset="100%" stopColor="#38BDF8" stopOpacity={0.03} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF2" vertical={false} />
                  <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#94A3B8' }} />
                  <YAxis
                    yAxisId="left"
                    tickLine={false}
                    axisLine={false}
                    width={54}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    tickFormatter={rupeeTick}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    tickLine={false}
                    axisLine={false}
                    width={54}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    tickFormatter={rupeeTick}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value, name) => [
                      formatCurrency(value),
                      name === 'revenue' ? 'Gross revenue' : 'Commission',
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: 12, color: '#64748B' }} />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="revenue"
                    name="revenue"
                    stroke="#0F766E"
                    strokeWidth={2.5}
                    fill="url(#payRevenueFill)"
                  />
                  <Area
                    yAxisId="right"
                    type="monotone"
                    dataKey="commission"
                    name="commission"
                    stroke="#38BDF8"
                    strokeWidth={2.5}
                    fill="url(#payCommissionFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Filters" subtitle="Narrow the ledger before exporting" icon={RotateCcw} />
          <CardBody className="space-y-4">
            <FormField label="Date range" htmlFor="pay-range">
              <Select id="pay-range" value={range} onChange={(e) => setRange(e.target.value)}>
                {RANGES.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <div className="rounded-xl border border-line bg-gradient-to-br from-slate-50 to-white p-4 text-xs leading-relaxed text-muted">
              <p className="font-semibold text-ink">Ledger snapshot</p>
              <p className="mt-1.5">
                {displayedTransactions.length} transactions · {formatCurrency(displayedStats.gross)} gross ·{' '}
                {formatCurrency(displayedStats.commission)} platform commission.
              </p>
            </div>
            <Button variant="secondary" className="w-full" onClick={handleExport} disabled={!displayedTransactions.length} icon={Download}>
              Export filtered rows
            </Button>
          </CardBody>
        </Card>
      </div>

      <section className="space-y-4">
        {unpaidBookingRows.length > 0 ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-warning-300 bg-warning-50/80 p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-warning-500 text-white">
                <AlertCircle className="h-5 w-5" />
              </span>
              <div>
                <p className="font-display text-sm font-bold text-warning-900">
                  {unpaidBookingRows.length} {unpaidBookingRows.length === 1 ? 'Booking' : 'Bookings'} Awaiting Customer Payment ·{' '}
                  {formatCurrency(pendingAmount)}
                </p>
                <p className="mt-0.5 text-xs text-warning-800">
                  Unpaid customer bookings are listed under the Payment Pending tab for follow-up.
                </p>
              </div>
            </div>
            <Button
              size="xs"
              variant={status === 'Payment Pending' ? 'primary' : 'outline'}
              className="shrink-0"
              onClick={() =>
                setStatus((prev) => (prev === 'Payment Pending' ? 'All' : 'Payment Pending'))
              }
            >
              {status === 'Payment Pending'
                ? 'Show All Records'
                : `View Payment Pending (${unpaidBookingRows.length})`}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search by transaction ID, booking or caretaker…"
            className="sm:max-w-sm sm:flex-1"
          />
          <Tabs
            tabs={STATUS_TABS.map((s) => ({
              id: s,
              label: s,
              count: tabCounts[s] || 0,
            }))}
            active={status}
            onChange={setStatus}
            size="sm"
          />
        </div>

        {isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : displayedTransactions.length === 0 ? (
          <div className="rounded-card border border-line bg-white shadow-card">
            <EmptyState
              icon={SearchX}
              title="No transactions found"
              description="Try a wider date range, a different status tab or a new search term."
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch('')
                    setStatus('All')
                    setRange('90')
                  }}
                >
                  Reset filters
                </Button>
              }
            />
          </div>
        ) : (
          <>
            <DataTable
              columns={columns}
              data={pageItems}
              keyExtractor={(row) => row.id}
              onRowClick={(row) => setSelected(row)}
              initialSort={{ key: 'date', dir: 'desc' }}
              emptyTitle="No transactions found"
              emptyIcon={SearchX}
            />
            <Pagination page={page} totalPages={totalPages} onPageChange={goto} totalItems={totalItems} />
          </>
        )}
      </section>

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `Transaction ${selected.id}` : 'Transaction'}
        subtitle={selected ? `${selected.type} · ${formatDate(selected.date, { long: true })}` : ''}
        size="lg"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setSelected(null)}>
              Close
            </Button>
          </div>
        }
      >
        {selected && split ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={selected.status} />
              <span className="rounded-full border border-line-strong bg-slate-50 px-3 py-1 text-xs font-semibold text-muted">
                {selected.method}
              </span>
              <span className="rounded-full border border-line-strong bg-slate-50 px-3 py-1 text-xs font-semibold text-muted">
                {selected.status === 'Cancelled'
                  ? `Cancelled on ${formatDate(selected.date, { long: true })}`
                  : selected.status === 'Payment Pending'
                    ? `Payment Pending · Booked ${formatDate(selected.date, { long: true })}`
                    : `Paid on ${formatDate(selected.date, { long: true })}`}
              </span>
            </div>

            <dl className="grid gap-x-6 sm:grid-cols-2">
              <DetailRow label="Booking" value={selected.bookingId} />
              <DetailRow label="Service" value={selected.service} />
              <DetailRow label="Customer" value={selected.customerName} />
              <DetailRow label="Caretaker" value={selected.caregiverName} />
              <DetailRow label="Transaction type" value={selected.type} />
              <DetailRow label="Reference" value={selected.id} />
            </dl>

            <PriceBreakdown
              items={[
                {
                  label: selected.service,
                  meta: `${selected.type} · ${selected.customerName} → ${selected.caregiverName}`,
                  amount: split.subtotal,
                },
              ]}
              subtotal={split.subtotal}
              platformFee={split.platformFee}
              tax={split.tax}
              commission={selected.commission}
              total={selected.amount}
              currencyNote={
                selected.status === 'Payment Pending'
                  ? 'Customer payment has not been received yet for this booking.'
                  : '18% GST applies to service and platform charges. Platform commission is deducted before caretaker payout release.'
              }
            />
          </div>
        ) : null}
      </Modal>
    </div>
  )
}

function DetailRow({ label, value }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line py-2.5">
      <dt className="text-xs font-semibold uppercase tracking-wider text-faint">{label}</dt>
      <dd className="text-right text-sm font-semibold text-ink">{value || '—'}</dd>
    </div>
  )
}

export default PaymentsPage
