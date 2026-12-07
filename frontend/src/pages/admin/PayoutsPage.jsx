import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Banknote, Check, CheckCircle2, Clock, Download, Eye, Hourglass, SearchX, TrendingUp, AlertTriangle, RotateCcw } from 'lucide-react'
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

const STATUS_TABS = ['All', 'Pending', 'Processing', 'Settled', 'Failed']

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
  const [settleMode, setSettleMode] = useState('manual') // 'manual' | 'razorpayx' | 'fail'
  const [utrInput, setUtrInput] = useState('')
  const [notesInput, setNotesInput] = useState('')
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
      'Failed': allPayouts.filter((p) => p.status === 'Failed').length,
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

  const openApproveModal = (payout) => {
    if (!payout) return
    setViewingId(null)
    setApprovingId(payout.id)
    setSettleMode(payout.status === 'Failed' ? 'retry' : 'manual')
    setUtrInput('')
    setNotesInput('')
  }

  const handleSubmitPayoutAction = async (event) => {
    event?.preventDefault()
    if (!approving || isSettling) return

    const targetId = approving.dbId || approving._id || approving.id
    const trimmedUtr = utrInput.trim()
    const trimmedNotes = notesInput.trim()

    if (settleMode === 'manual') {
      if (trimmedUtr.length < 6) {
        toast.error('Valid UTR / Reference ID required', {
          description: 'Enter the real bank IMPS/NEFT UTR or UPI transaction reference (at least 6 characters).',
        })
        return
      }
    } else if (settleMode === 'fail') {
      if (trimmedNotes.length < 5) {
        toast.error('Failure reason required', {
          description: 'Please enter an audit note of at least 5 characters explaining why this payout failed.',
        })
        return
      }
    }

    setIsSettling(true)
    try {
      let payload
      if (settleMode === 'retry') {
        payload = {
          status: 'processing',
          notes: trimmedNotes || 'Moved to processing for disbursal retry',
        }
      } else if (settleMode === 'fail') {
        payload = {
          status: 'failed',
          notes: trimmedNotes,
        }
      } else if (settleMode === 'razorpayx') {
        payload = {
          status: 'settled',
          disbursalMode: 'razorpayx',
          notes: trimmedNotes || 'Automated RazorpayX disbursal initiated by admin',
        }
      } else {
        const hasUpi = Boolean(approving.recipientDetails?.upiId)
        payload = {
          status: 'settled',
          utr: trimmedUtr,
          disbursalMethod: hasUpi
            ? `Manual UPI (${approving.recipientDetails.upiId})`
            : `Manual Bank Transfer (${approving.recipientDetails?.accountNumber ? '•••• ' + String(approving.recipientDetails.accountNumber).slice(-4) : 'Verified'})`,
          notes: trimmedNotes || `Confirmed manual bank/UPI transfer (UTR: ${trimmedUtr})`,
        }
      }

      const updated = await adminService.updateAdminPayoutStatus(targetId, payload)
      const finalStatus = updated?.status || (settleMode === 'fail' ? 'Failed' : settleMode === 'retry' ? 'Processing' : 'Settled')

      if (finalStatus === 'Processing' && settleMode === 'razorpayx') {
        toast.info(`Payout ${approving.id} is processing in RazorpayX`, {
          description: 'Bank transfer is queued/in progress and will be settled once RazorpayX confirms completion.',
        })
      } else if (finalStatus === 'Failed') {
        toast.warning(`Payout ${approving.id} marked as Failed`, {
          description: trimmedNotes,
        })
      } else if (finalStatus === 'Processing') {
        toast.success(`Payout ${approving.id} moved to Processing`, {
          description: 'Ready to settle via manual UTR confirmation or RazorpayX.',
        })
      } else {
        toast.success(`Payout ${approving.id} settled`, {
          description: `${formatCurrency(approving.net)} confirmed for ${approving.caregiverName}${updated?.utr ? ` · UTR: ${updated.utr}` : ''}.`,
        })
      }

      setApprovingId(null)
      setUtrInput('')
      setNotesInput('')
      await fetchPayouts()
    } catch (err) {
      toast.error('Payout action could not be completed', {
        description: err?.message || 'Transfer was not marked as settled. Verify bank/RazorpayX settings and try again.',
      })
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
              variant={p.status === 'Failed' ? 'outline' : 'success'}
              icon={p.status === 'Failed' ? RotateCcw : Check}
              onClick={(e) => {
                e.stopPropagation()
                openApproveModal(p)
              }}
            >
              {p.status === 'Failed' ? 'Retry' : 'Settle'}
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
              <Button icon={viewing.status === 'Failed' ? RotateCcw : Check} onClick={() => openApproveModal(viewing)}>
                {viewing.status === 'Failed' ? 'Retry payout' : 'Settle payout'}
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
                  <p className="font-bold">Transfer Confirmed</p>
                  <p className="mt-0.5 font-mono text-[11px]">UTR: {viewing.utr}</p>
                  {viewing.gatewayPayoutId ? <p className="font-mono text-[11px]">Payout ID: {viewing.gatewayPayoutId}</p> : null}
                </div>
              ) : (
                <p className="mt-1.5 text-muted">Awaiting confirmed bank / UPI transfer or RazorpayX payout execution.</p>
              )}
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(approving)}
        onClose={() => !isSettling && setApprovingId(null)}
        title={approving ? `${approving.status === 'Failed' ? 'Retry payout' : 'Settle payout'} · ${approving.id}` : 'Settle payout'}
        subtitle={approving ? `${approving.caregiverName} · Net payable ${formatCurrency(approving.net)}` : ''}
        size="md"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" onClick={() => setApprovingId(null)} disabled={isSettling}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="admin-payout-settle-form"
              loading={isSettling}
              variant={settleMode === 'fail' ? 'danger' : 'success'}
              icon={settleMode === 'fail' ? AlertTriangle : settleMode === 'retry' ? RotateCcw : Check}
            >
              {settleMode === 'fail'
                ? 'Mark Payout Failed'
                : settleMode === 'retry'
                  ? 'Move to Processing'
                  : settleMode === 'razorpayx'
                    ? 'Execute RazorpayX Payout'
                    : 'Confirm & Mark Settled'}
            </Button>
          </div>
        }
      >
        {approving ? (
          <form id="admin-payout-settle-form" onSubmit={handleSubmitPayoutAction} className="space-y-4">
            <div className="rounded-xl border border-line bg-slate-50 p-3.5 text-xs">
              <p className="font-semibold text-ink">Caretaker Bank / UPI Details</p>
              {approving.recipientDetails?.upiId ? (
                <p className="mt-1 text-ink">
                  UPI ID: <span className="font-mono font-semibold">{approving.recipientDetails.upiId}</span>
                </p>
              ) : null}
              {approving.recipientDetails?.accountNumber ? (
                <p className="mt-1 text-ink">
                  Account: <span className="font-mono font-semibold">{approving.recipientDetails.accountNumber}</span> · IFSC:{' '}
                  <span className="font-mono font-semibold">{approving.recipientDetails.ifsc || '—'}</span>
                </p>
              ) : null}
              {!approving.recipientDetails?.upiId && !approving.recipientDetails?.accountNumber ? (
                <p className="mt-1 text-warning-700">
                  No bank/UPI details found on this payout record. Verify caretaker profile before transferring.
                </p>
              ) : null}
            </div>

            {approving.status === 'Failed' ? (
              <div className="rounded-xl border border-warning-200 bg-warning-50 p-3 text-xs text-warning-900">
                This payout previously failed. Move it back to <strong>Processing</strong> first before retrying settlement.
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setSettleMode('manual')}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                    settleMode === 'manual'
                      ? 'border-primary-700 bg-mint-50 font-semibold text-primary-900 ring-1 ring-primary-700/20'
                      : 'border-line bg-white text-muted hover:bg-slate-50'
                  }`}
                >
                  <span className="block font-bold">Manual Bank / UPI</span>
                  <span className="mt-0.5 block text-[11px] opacity-80">Enter real UTR ref</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettleMode('razorpayx')}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                    settleMode === 'razorpayx'
                      ? 'border-primary-700 bg-mint-50 font-semibold text-primary-900 ring-1 ring-primary-700/20'
                      : 'border-line bg-white text-muted hover:bg-slate-50'
                  }`}
                >
                  <span className="block font-bold">RazorpayX API</span>
                  <span className="mt-0.5 block text-[11px] opacity-80">Auto bank payout</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSettleMode('fail')}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition cursor-pointer ${
                    settleMode === 'fail'
                      ? 'border-rose-600 bg-rose-50 font-semibold text-rose-800 ring-1 ring-rose-600/20'
                      : 'border-line bg-white text-muted hover:bg-slate-50'
                  }`}
                >
                  <span className="block font-bold">Mark Failed</span>
                  <span className="mt-0.5 block text-[11px] opacity-80">Record bank reject</span>
                </button>
              </div>
            )}

            {settleMode === 'manual' && approving.status !== 'Failed' ? (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-ink">
                  Bank UTR / UPI Transaction Reference *
                </label>
                <input
                  type="text"
                  value={utrInput}
                  onChange={(e) => setUtrInput(e.target.value)}
                  placeholder="e.g. 431298761234 or UPI ref"
                  className="w-full rounded-xl border border-line-strong bg-white px-3.5 py-2.5 text-sm text-ink outline-none focus:border-primary-600"
                  required
                />
                <p className="mt-1 text-[11px] text-muted">
                  Only confirm after completing the bank/UPI transfer to the caretaker.
                </p>
              </div>
            ) : null}

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-ink">
                {settleMode === 'fail' ? 'Failure Reason / Audit Note *' : 'Operations Note (optional)'}
              </label>
              <textarea
                rows={2}
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                placeholder={
                  settleMode === 'fail'
                    ? 'e.g. Invalid IFSC code or bank transfer rejected'
                    : 'Optional verification note'
                }
                className="w-full rounded-xl border border-line-strong bg-white px-3.5 py-2 text-sm text-ink outline-none focus:border-primary-600"
                required={settleMode === 'fail'}
              />
            </div>
          </form>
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
