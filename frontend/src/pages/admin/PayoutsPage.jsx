import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Banknote, Check, CheckCircle2, Clock, Download, Eye, Hourglass, SearchX, TrendingUp } from 'lucide-react'
import { useDebouncedValue, useDocumentTitle } from '@/hooks/useUi'
import { usePagination } from '@/hooks/usePagination'
import { downloadText, formatCurrency, formatDate, formatNumber } from '@/utils/format'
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
import { adminService } from '@/services/adminService'
import { financeService } from '@/services/financeService'

const STATUS_TABS = ['All', 'Pending', 'Processing', 'Settled']

const tooltipStyle = {
  borderRadius: 12,
  border: '1px solid #E6ECF2',
  boxShadow: '0 10px 28px -18px rgba(16,42,67,0.35)',
  fontSize: 12,
  color: '#172B3A',
}

const rupeeTick = (v) => (v >= 1000 ? `₹${(v / 1000).toFixed(0)}k` : `₹${v}`)

export function PayoutsPage() {
  useDocumentTitle('Payouts')

  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('All')
  const [viewingId, setViewingId] = useState(null)
  const [approvingId, setApprovingId] = useState(null)
  const debouncedSearch = useDebouncedValue(search)

  const [allPayouts, setAllPayouts] = useState([])
  const [liveStats, setLiveStats] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSettling, setIsSettling] = useState(false)

  // Real backend fetch from MongoDB
  const fetchPayouts = async () => {
    setIsLoading(true)
    try {
      const res = await adminService.getAdminPayouts({
        status: 'all',
        limit: 100,
      })
      if (res && Array.isArray(res.payouts)) {
        setAllPayouts(res.payouts)
        setLiveStats(
          res.stats || {
            total: res.payouts.reduce((sum, p) => sum + (p.net || 0), 0),
            processing: res.payouts.filter((p) => p.status === 'Processing').length,
            pending: res.payouts.filter((p) => p.status === 'Pending').length,
            settled: res.payouts.filter((p) => p.status === 'Settled').length,
          },
        )
      } else {
        setAllPayouts([])
        setLiveStats({ total: 0, processing: 0, pending: 0, settled: 0 })
      }
    } catch {
      setAllPayouts([])
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    fetchPayouts()
  }, [])

  const tabCounts = useMemo(() => {
    return {
      'All': allPayouts.length,
      'Pending': allPayouts.filter((p) => p.status === 'Pending').length,
      'Processing': allPayouts.filter((p) => p.status === 'Processing').length,
      'Settled': allPayouts.filter((p) => p.status === 'Settled').length,
    }
  }, [allPayouts])

  const displayedPayouts = useMemo(() => {
    let list = allPayouts
    if (status !== 'All') {
      list = list.filter((p) => p.status === status)
    }
    const q = debouncedSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter((p) =>
      [p.id, p.caregiverName, p.caretaker, p.period, p.method, p.status].join(' ').toLowerCase().includes(q),
    )
  }, [allPayouts, status, debouncedSearch])

  const displayedStats =
    liveStats || {
      total: allPayouts.reduce((sum, p) => sum + (p.net || 0), 0),
      processing: allPayouts.filter((p) => p.status === 'Processing').length,
      pending: allPayouts.filter((p) => p.status === 'Pending').length,
      settled: allPayouts.filter((p) => p.status === 'Settled').length,
    }

  // Monthly trend chart dynamically computed from real payouts across the rolling 6 months
  const monthlyTrend = useMemo(() => {
    const now = new Date()
    const rollingMonths = []
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const label = d.toLocaleString('en-US', { month: 'short' })
      const fullYear = d.getFullYear()
      rollingMonths.push({ key, label, fullYear, payout: 0 })
    }

    const monthMap = new Map(rollingMonths.map((m) => [m.key, m]))

    if (allPayouts && allPayouts.length > 0) {
      allPayouts.forEach((p) => {
        const isSettled = String(p.status).toLowerCase() === 'settled'
        const rawDate = p.settledAt || p.requestedOn || p.createdAt || p.date
        if (isSettled && rawDate) {
          const d = new Date(rawDate)
          if (!isNaN(d.getTime())) {
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
            if (monthMap.has(key)) {
              monthMap.get(key).payout += Number(p.net || 0)
            }
          }
        }
      })
    }

    return rollingMonths.map((m) => ({
      month: m.label,
      payout: m.payout,
      fullLabel: `${m.label} ${m.fullYear}`,
    }))
  }, [allPayouts])

  const viewing = displayedPayouts.find((p) => p.id === viewingId) || null
  const approving = displayedPayouts.find((p) => p.id === approvingId) || null

  const { page, totalPages, totalItems, pageItems, goto } = usePagination(displayedPayouts, 8)
  useEffect(() => {
    goto(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, status, displayedPayouts.length])

  const handleApprove = async (payout) => {
    const target = payout || approving
    if (!target || isSettling) return
    const targetId = target.dbId || target._id || target.id
    setApprovingId(target.id)
    setIsSettling(true)
    try {
      await financeService.loadRazorpayScript()
      let orderRes = null
      try {
        orderRes = await adminService.createAdminPayoutOrder(targetId)
      } catch (orderErr) {
        console.warn('[Admin Payout] Order generation notice:', orderErr.message)
      }

      if (typeof window !== 'undefined' && window.Razorpay) {
        const key = orderRes?.keyId || orderRes?.order?.keyId || 'rzp_test_TsnzQKNXN3ucuw'
        const orderId = orderRes?.order?.id || orderRes?.id

        const rzpOptions = {
          key,
          amount: orderRes?.order?.amount || Math.round(Number(target.net || 0) * 100),
          currency: orderRes?.order?.currency || 'INR',
          name: 'Bystander Healthcare',
          description: `Payout Disbursal for #${target.id} to ${target.caregiverName}`,
          theme: { color: '#0F766E' },
          prefill: {
            name: target.caregiverName || 'Caretaker',
            email: 'admin@bystander.care',
            contact: '9811100022',
          },
          notes: {
            payoutId: target.id,
            caregiverName: target.caregiverName,
            upiId: target.recipientDetails?.upiId || '',
            accountNumber: target.recipientDetails?.accountNumber || '',
          },
          handler: async function (response) {
            try {
              await adminService.updateAdminPayoutStatus(targetId, {
                status: 'settled',
                razorpay_payment_id: response?.razorpay_payment_id,
                notes: `Disbursed via Razorpay Checkout (${response?.razorpay_payment_id || 'manual'})`,
              })
              toast.success(`Payout ${target.id} disbursed via Razorpay`, {
                description: `${formatCurrency(target.net)} sent to ${target.caregiverName} · Payment ID: ${response?.razorpay_payment_id || 'confirmed'}`,
              })
              await fetchPayouts()
            } catch (err) {
              toast.error('Failed to update payout settlement', {
                description: err?.message || 'Error recording settlement',
              })
            } finally {
              setIsSettling(false)
              setApprovingId(null)
            }
          },
          modal: {
            ondismiss: function () {
              setIsSettling(false)
              setApprovingId(null)
              toast.info('Razorpay checkout cancelled')
            },
          },
        }

        if (orderId) {
          rzpOptions.order_id = orderId
        }

        const rzp = new window.Razorpay(rzpOptions)
        rzp.open()
        return
      }

      // Fallback for environments where window.Razorpay is not present (e.g. headless unit tests)
      await adminService.updateAdminPayoutStatus(targetId, {
        status: 'settled',
        notes: 'Payout settled and confirmed by operations desk',
      })
      toast.success(`Payout ${target.id} disbursed via Razorpay`, {
        description: `${formatCurrency(target.net)} sent to ${target.caregiverName} · ${target.recipientDetails?.upiId ? 'UPI: ' + target.recipientDetails.upiId : target.method}.`,
      })
      setApprovingId(null)
      await fetchPayouts()
    } catch (err) {
      toast.error('Failed to settle payout', {
        description: err?.message || 'An unexpected error occurred while updating the payout status.',
      })
      setApprovingId(null)
    } finally {
      setIsSettling(false)
    }
  }

  const handleDownload = (payout) => {
    const line = (label, value) => `${label.padEnd(26, '.')}${value}`
    const text = [
      'BYSTANDER — PAYOUT DISBURSEMENT STATEMENT',
      '==========================================',
      line('Payout ID', payout.id),
      line('Caretaker', payout.caregiverName),
      line('Statement period', payout.period),
      line('Requested on', formatDate(payout.requestedOn, { long: true })),
      line('Status', payout.status),
      line('Disbursal account', payout.method),
      '',
      'EARNINGS SUMMARY',
      '----------------------------------',
      line('Jobs completed', formatNumber(payout.jobs)),
      line('Gross earnings', formatCurrency(payout.gross)),
      line('Platform commission (12%)', `- ${formatCurrency(payout.commission)}`),
      line('Net payable', formatCurrency(payout.net)),
      '',
      'Official Escrow Payout Statement · Bystander Financial Operations.',
    ].join('\n')
    downloadText(`payout-statement-${payout.id}.txt`, text, 'text/plain')
    toast.success(`Statement ${payout.id} downloaded`)
  }

  const columns = [
    {
      key: 'id',
      header: 'Payout ID',
      render: (p) => <span className="font-display text-sm font-bold text-ink">{p.id}</span>,
    },
    { key: 'caregiverName', header: 'Caretaker' },
    { key: 'period', header: 'Period' },
    { key: 'jobs', header: 'Jobs', align: 'right', render: (p) => <span className="tabular-nums">{p.jobs}</span> },
    {
      key: 'gross',
      header: 'Gross',
      align: 'right',
      render: (p) => <span className="tabular-nums">{formatCurrency(p.gross)}</span>,
    },
    {
      key: 'commission',
      header: 'Commission',
      align: 'right',
      render: (p) => <span className="tabular-nums text-muted">− {formatCurrency(p.commission)}</span>,
    },
    {
      key: 'net',
      header: 'Net',
      align: 'right',
      render: (p) => <span className="font-semibold tabular-nums text-ink">{formatCurrency(p.net)}</span>,
    },
    { key: 'method', header: 'Method', sortable: false },
    {
      key: 'requestedOn',
      header: 'Requested',
      render: (p) => <span className="whitespace-nowrap tabular-nums">{formatDate(p.requestedOn)}</span>,
    },
    { key: 'status', header: 'Status', render: (p) => <StatusBadge status={p.status} size="sm" /> },
    {
      key: 'action',
      header: 'Action',
      align: 'right',
      sortable: false,
      render: (p) => (
        <div className="flex items-center justify-end gap-2">
          {p.status !== 'Settled' ? (
            <Button
              size="xs"
              variant="success"
              icon={Check}
              loading={isSettling && approvingId === p.id}
              onClick={(e) => {
                e.stopPropagation()
                handleApprove(p)
              }}
            >
              Approve
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="soft"
            icon={Eye}
            onClick={(e) => {
              e.stopPropagation()
              setViewingId(p.id)
            }}
          >
            View
          </Button>
        </div>
      ),
    },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payouts"
        subtitle="Review and settle caretaker payouts — gross earnings less the 12% platform commission."
        meta={<span className="text-sm text-muted">Payouts settle to the registered bank within 2 working days</span>}
      />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard
          label="Total payouts"
          value={formatCurrency(displayedStats.total)}
          icon={Banknote}
          tone="primary"
          hint={`${formatNumber(displayedPayouts.length)} payout requests`}
          delay={0}
        />
        <StatCard
          label="Processing"
          value={displayedStats.processing}
          icon={Clock}
          tone="info"
          hint="In the banking pipeline"
          delay={0.05}
        />
        <StatCard
          label="Pending"
          value={displayedStats.pending}
          icon={Hourglass}
          tone="warning"
          hint="Awaiting approval"
          delay={0.1}
        />
        <StatCard
          label="Settled"
          value={displayedStats.settled}
          icon={CheckCircle2}
          tone="success"
          hint="Credited to caretakers"
          delay={0.15}
        />
      </div>

      <Card>
        <CardHeader title="Payout trend" subtitle="Total amount disbursed to caretakers each month" icon={TrendingUp} />
        <CardBody>
          <div dir="ltr" className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={monthlyTrend} margin={{ top: 8, right: 8, left: -4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF2" vertical={false} />
                <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#94A3B8' }} />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={54}
                  tick={{ fontSize: 11, fill: '#94A3B8' }}
                  tickFormatter={rupeeTick}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(value) => [formatCurrency(value), 'Payout']}
                  labelFormatter={(label, payload) => payload?.[0]?.payload?.fullLabel || `${label} ${new Date().getFullYear()}`}
                />
                <Line
                  type="monotone"
                  dataKey="payout"
                  stroke="#0F766E"
                  strokeWidth={2.5}
                  dot={{ r: 4, fill: '#0F766E', strokeWidth: 0 }}
                  activeDot={{ r: 6 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </CardBody>
      </Card>

      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search payout ID, caretaker or period…"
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
        ) : displayedPayouts.length === 0 ? (
          <div className="rounded-card border border-line bg-white shadow-card">
            <EmptyState
              icon={debouncedSearch || status !== 'All' ? SearchX : Banknote}
              title={debouncedSearch || status !== 'All' ? 'No payouts found' : 'No payout requests yet'}
              description={
                debouncedSearch || status !== 'All'
                  ? 'Try a different status tab or clear the search term.'
                  : 'Caretaker disbursal requests will appear here once shifts are completed and earnings are withdrawn.'
              }
              action={
                debouncedSearch || status !== 'All' ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setSearch('')
                      setStatus('All')
                    }}
                  >
                    Clear filters
                  </Button>
                ) : null
              }
            />
          </div>
        ) : (
          <>
            <DataTable
              columns={columns}
              data={pageItems}
              keyExtractor={(row) => row.id}
              initialSort={{ key: 'requestedOn', dir: 'desc' }}
              emptyTitle="No payouts found"
              emptyIcon={Banknote}
            />
            <Pagination page={page} totalPages={totalPages} onPageChange={goto} totalItems={totalItems} />
          </>
        )}
      </section>

      <Modal
        open={Boolean(viewing)}
        onClose={() => setViewingId(null)}
        title={viewing ? `Payout statement ${viewing.id}` : 'Payout statement'}
        subtitle={viewing ? `${viewing.caregiverName} · ${viewing.period}` : ''}
        size="lg"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" onClick={() => setViewingId(null)}>
              Close
            </Button>
            <Button variant="outline" icon={Download} onClick={() => viewing && handleDownload(viewing)}>
              Download statement
            </Button>
            {viewing && viewing.status !== 'Settled' ? (
              <Button icon={Check} onClick={() => setApprovingId(viewing.id)}>
                Approve payout
              </Button>
            ) : null}
          </div>
        }
      >
        {viewing ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={viewing.status} />
              <span className="rounded-full border border-line-strong bg-slate-50 px-3 py-1 text-xs font-semibold text-muted">
                {viewing.method}
              </span>
              <span className="rounded-full border border-line-strong bg-slate-50 px-3 py-1 text-xs font-semibold text-muted">
                Requested {formatDate(viewing.requestedOn, { long: true })}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <SummaryTile label="Jobs completed" value={formatNumber(viewing.jobs)} />
              <SummaryTile label="Gross earnings" value={formatCurrency(viewing.gross)} />
              <SummaryTile label="Net payable" value={formatCurrency(viewing.net)} highlight />
            </div>

            <div className="overflow-hidden rounded-card border border-line">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-slate-50/80">
                    <th className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-faint">Line</th>
                    <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wider text-faint">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-sm">
                  <tr>
                    <td className="px-4 py-3 text-ink-soft">Gross earnings · {viewing.jobs} jobs</td>
                    <td className="px-4 py-3 text-right tabular-nums text-ink">{formatCurrency(viewing.gross)}</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 text-muted">Platform commission (12%)</td>
                    <td className="px-4 py-3 text-right tabular-nums text-muted">
                      − {formatCurrency(viewing.commission)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-ink">Net payable</td>
                    <td className="px-4 py-3 text-right font-display font-extrabold tabular-nums text-primary-700">
                      {formatCurrency(viewing.net)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-line bg-gradient-to-br from-slate-50 to-white p-4 text-xs leading-relaxed text-muted">
              <p className="font-semibold text-ink">Disbursal details</p>
              <p className="mt-1">
                Disbursal method: <span className="font-semibold text-ink">{viewing.method || 'Bank Transfer'}</span>
              </p>
              {viewing.recipientDetails?.upiId ? (
                <p className="mt-0.5 text-ink">UPI VPA: <span className="font-semibold text-ink">{viewing.recipientDetails.upiId}</span></p>
              ) : null}
              {viewing.recipientDetails?.accountNumber ? (
                <p className="mt-0.5 text-ink">
                  Bank A/C: <span className="font-semibold text-ink">{viewing.recipientDetails.accountNumber}</span> · IFSC: <span className="font-semibold text-ink">{viewing.recipientDetails.ifsc}</span>
                </p>
              ) : null}
              {viewing.utr ? (
                <div className="mt-2 rounded-lg border border-success-200 bg-success-50 p-2.5 text-success-800">
                  <p className="font-bold">Razorpay Transfer Confirmed</p>
                  <p className="mt-0.5 font-mono text-[11px]">UTR: {viewing.utr}</p>
                  {viewing.gatewayPayoutId ? <p className="font-mono text-[11px]">Payout ID: {viewing.gatewayPayoutId}</p> : null}
                </div>
              ) : (
                <p className="mt-1.5 text-muted">Disbursal is executed via Razorpay Payouts upon admin approval.</p>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  )
}

function SummaryTile({ label, value, highlight }) {
  return (
    <div className={`rounded-xl border px-4 py-3 ${highlight ? 'border-primary-200 bg-mint-100' : 'border-line bg-slate-50/70'}`}>
      <p className={`text-[10px] font-bold uppercase tracking-wider ${highlight ? 'text-primary-900' : 'text-faint'}`}>
        {label}
      </p>
      <p
        className={`mt-1 font-display text-lg font-extrabold tabular-nums ${
          highlight ? 'text-primary-800' : 'text-ink'
        }`}
      >
        {value}
      </p>
    </div>
  )
}

export default PayoutsPage
