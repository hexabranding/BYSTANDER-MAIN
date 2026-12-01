import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import {
  BadgeCheck,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  Languages,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  SearchX,
  ShieldAlert,
  ShieldCheck,
  Star,
  Stethoscope,
  ThumbsUp,
  User,
  Users,
} from 'lucide-react'
import { cn } from '@/utils/cn'
import { useDebouncedValue, useDocumentTitle } from '@/hooks/useUi'
import { usePagination } from '@/hooks/usePagination'
import { downloadText, formatCurrency, formatDate, formatShortId, toCSV } from '@/utils/format'
import { formatDuration } from '@/utils/duration'
import { adminService } from '@/services/adminService'
import { bookingService } from '@/services/bookingService'
import { reviewService } from '@/services/reviewService'
import { PageHeader } from '@/components/common/PageHeader'
import { StatCard } from '@/components/common/StatCard'
import { SearchBar } from '@/components/common/SearchBar'
import { Tabs } from '@/components/common/Tabs'
import { DataTable } from '@/components/common/DataTable'
import { Pagination } from '@/components/common/Pagination'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Modal } from '@/components/common/Modal'
import { ConfirmationDialog } from '@/components/common/ConfirmationDialog'
import { Button } from '@/components/common/Button'
import { Avatar } from '@/components/common/Avatar'
import { RatingStars } from '@/components/common/RatingStars'
import { RatingHistogram } from '@/components/common/RatingHistogram'
import { Card, CardBody, CardHeader } from '@/components/common/Card'
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/States'
import { FormField, Input, Select, Textarea } from '@/components/forms/FormField'

const STATUS_TABS = ['All', 'Verified', 'Pending', 'Rejected']
const PENDING_STATUSES = ['Pending', 'Under Review']
const DEFAULT_CITIES = ['All', 'Kochi, KL', 'Thiruvananthapuram, KL', 'Kozhikode, KL', 'Thrissur, KL', 'Kollam, KL', 'Alappuzha, KL', 'Kottayam, KL', 'Palakkad, KL', 'Kannur, KL', 'Malappuram, KL']
const DEFAULT_QUALIFICATIONS = ['All', 'GNM', 'BSc Nursing', 'nursing_student', 'ANM', 'MBBS', 'Certified Elder Care Giver', 'Paramedic', 'other']

const SORTS = [
  { id: 'rating', label: 'Rating — high to low' },
  { id: 'experience', label: 'Experience — high to low' },
  { id: 'rate', label: 'Hourly rate — high to low' },
  { id: 'newest', label: 'Recently joined' },
]

export function CaregiversPage() {
  useDocumentTitle('Caretakers')

  const navigate = useNavigate()

  const [caregivers, setCaregivers] = useState([])
  const [stats, setStats] = useState({ total: 0, verified: 0, pending: 0, avg: '5.0' })
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(null)

  const [search, setSearch] = useState('')
  const [tab, setTab] = useState('All')
  const [city, setCity] = useState('All')
  const [qualification, setQualification] = useState('All')
  const [sort, setSort] = useState('rating')
  const [viewingId, setViewingId] = useState(null)

  // Status mutation state
  const [suspendTarget, setSuspendTarget] = useState(null)
  const [suspendReason, setSuspendReason] = useState('')
  const [suspendReviewAfter, setSuspendReviewAfter] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [isUpdating, setIsUpdating] = useState(false)

  // Quick verification target
  const [approveTarget, setApproveTarget] = useState(null)

  const debouncedSearch = useDebouncedValue(search)

  const fetchCaregivers = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      let verificationFilter = undefined
      if (tab === 'Verified') verificationFilter = 'verified'
      else if (tab === 'Pending') verificationFilter = 'pending'
      else if (tab === 'Rejected') verificationFilter = 'rejected'

      const query = {
        search: debouncedSearch.trim() || undefined,
        verificationStatus: verificationFilter,
        city: city === 'All' ? undefined : city,
        qualification: qualification === 'All' ? undefined : qualification,
        sort,
      }

      const result = await adminService.getCaregivers(query)
      setCaregivers(result.caregivers || [])

      const total = result.stats?.total ?? result.caregivers.length
      const verified = result.stats?.verified ?? result.caregivers.filter((c) => c.verificationStatus === 'Verified').length
      const pending = result.stats?.pending ?? result.caregivers.filter((c) => PENDING_STATUSES.includes(c.verificationStatus)).length
      const avg = result.caregivers.length
        ? (result.caregivers.reduce((sum, c) => sum + (c.rating || 0), 0) / result.caregivers.length).toFixed(1)
        : '5.0'

      setStats({ total, verified, pending, avg })
    } catch (err) {
      setError(err.message || 'Failed to retrieve caretakers from server.')
    } finally {
      setIsLoading(false)
    }
  }, [debouncedSearch, tab, city, qualification, sort])

  useEffect(() => {
    fetchCaregivers()
  }, [fetchCaregivers])

  const cities = useMemo(() => {
    const fromData = caregivers.map((c) => c.city).filter((c) => c && c !== '—')
    return [...new Set([...DEFAULT_CITIES.slice(1), ...fromData])].sort()
  }, [caregivers])

  const qualifications = useMemo(() => {
    const fromData = caregivers.map((c) => c.qualification).filter(Boolean)
    return [...new Set([...DEFAULT_QUALIFICATIONS.slice(1), ...fromData])].sort()
  }, [caregivers])

  const filtered = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase()
    return caregivers.filter((c) => {
      const matchesTab =
        tab === 'All' ||
        (tab === 'Verified' && c.verificationStatus === 'Verified') ||
        (tab === 'Pending' && PENDING_STATUSES.includes(c.verificationStatus)) ||
        (tab === 'Rejected' && c.verificationStatus === 'Rejected')
      const matchesCity = city === 'All' || c.city === city
      const matchesQual = qualification === 'All' || c.qualification === qualification
      const matchesSearch =
        !q ||
        c.name.toLowerCase().includes(q) ||
        (c.regNo && c.regNo.toLowerCase().includes(q)) ||
        (c.city && c.city.toLowerCase().includes(q)) ||
        c.services.join(' ').toLowerCase().includes(q)
      return matchesTab && matchesCity && matchesQual && matchesSearch
    })
  }, [caregivers, debouncedSearch, tab, city, qualification])

  const { page, totalPages, totalItems, pageItems, goto } = usePagination(filtered, 8)

  useEffect(() => {
    goto(1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, tab, city, qualification, sort])

  const selected = viewingId ? caregivers.find((c) => c.id === viewingId) : null

  const [modalTab, setModalTab] = useState('overview')
  const [selectedBookings, setSelectedBookings] = useState([])
  const [selectedVerification, setSelectedVerification] = useState(null)
  const [selectedReviews, setSelectedReviews] = useState([])
  const [isLoadingDetails, setIsLoadingDetails] = useState(false)
  const [isLoadingReviews, setIsLoadingReviews] = useState(false)

  useEffect(() => {
    if (!selected) {
      setSelectedBookings([])
      setSelectedVerification(null)
      setSelectedReviews([])
      setModalTab('overview')
      return
    }
    let cancelled = false
    setIsLoadingDetails(true)
    setIsLoadingReviews(true)
    Promise.allSettled([
      bookingService.getBookings({ caregiverId: selected.id, limit: 10 }),
      adminService.getVerificationById(selected.id),
      reviewService.getCaregiverReviews(selected.id),
    ]).then(([bookingsRes, verifRes, reviewsRes]) => {
      if (cancelled) return
      if (bookingsRes.status === 'fulfilled') {
        setSelectedBookings(bookingsRes.value?.bookings || [])
      } else {
        setSelectedBookings([])
      }
      if (verifRes.status === 'fulfilled') {
        setSelectedVerification(verifRes.value)
      } else {
        setSelectedVerification(null)
      }
      if (reviewsRes.status === 'fulfilled') {
        setSelectedReviews(reviewsRes.value?.reviews || [])
      } else {
        setSelectedReviews([])
      }
      setIsLoadingDetails(false)
      setIsLoadingReviews(false)
    })

    return () => {
      cancelled = true
    }
  }, [selected])

  const handleExport = () => {
    const rows = filtered.map((c) => ({
      id: c.id,
      name: c.name,
      qualification: c.qualification,
      regNo: c.regNo,
      experienceYears: c.experienceYears,
      city: c.city,
      rating: c.rating,
      completedJobs: c.completedJobs,
      hourlyRate: c.hourlyRate,
      verificationStatus: c.verificationStatus,
      status: c.isSuspended ? 'Suspended' : 'Active',
    }))
    downloadText(`bystander-caregivers-${new Date().toISOString().slice(0, 10)}.csv`, toCSV(rows))
    toast.success(`Exported ${rows.length} caretaker${rows.length === 1 ? '' : 's'} to CSV`)
  }

  const handleOpenSuspend = (caregiver) => {
    setSuspendTarget(caregiver)
    setSuspendReason('')
    setSuspendReviewAfter('')
    setReasonError('')
  }

  const confirmSuspend = async () => {
    if (!suspendTarget) return
    const trimmedReason = suspendReason.trim()
    if (trimmedReason.length < 3) {
      setReasonError('An auditable reason of at least 3 characters is mandatory.')
      return
    }

    setIsUpdating(true)
    const isCurrentlyBanned =
      suspendTarget.isBlocked ||
      suspendTarget.isSuspended ||
      suspendTarget.status === 'blocked' ||
      suspendTarget.status === 'suspended'
    const nextStatus = isCurrentlyBanned ? 'active' : 'suspended'
    const targetUserId = suspendTarget.userId || suspendTarget.id

    try {
      await adminService.updateUserStatus(targetUserId, {
        status: nextStatus,
        reason: trimmedReason,
        reviewAfter: suspendReviewAfter || 'Permanent',
      })

      // Update local state with server-confirmed status
      setCaregivers((prev) =>
        prev.map((c) =>
          c.id === suspendTarget.id
            ? {
                ...c,
                isSuspended: nextStatus === 'suspended',
                isBlocked: nextStatus === 'blocked',
                status: nextStatus === 'active' ? 'Active' : (nextStatus === 'blocked' ? 'Blocked' : 'Suspended'),
                accountStatus: nextStatus,
                statusReason: trimmedReason,
                statusUpdatedAt: new Date().toISOString(),
              }
            : c,
        ),
      )

      toast.success(
        isCurrentlyBanned
          ? `${suspendTarget.name} reinstated and unblocked`
          : `${suspendTarget.name} suspended and blacklisted`,
        {
          description: isCurrentlyBanned
            ? 'Account restored and active across the platform.'
            : 'Account blocked in MongoDB and added to the blacklist.',
        },
      )
      setSuspendTarget(null)
      setSuspendReason('')
      setSuspendReviewAfter('')
    } catch (err) {
      toast.error(err.message || 'Failed to update caretaker account status', {
        description: 'Server rejected the status transition.',
      })
    } finally {
      setIsUpdating(false)
    }
  }

  const requestApprove = (caregiver) => {
    if (caregiver.verificationStatus === 'Verified') {
      toast.info(`${caregiver.name} is already verified`)
      return
    }
    setApproveTarget(caregiver)
  }

  const confirmApprove = async () => {
    if (!approveTarget) return
    try {
      await adminService.updateCaregiverVerificationStatus(approveTarget.id, {
        status: 'verified',
        reason: 'Application approved via admin caretakers directory review',
        trustScore: 85,
      })

      setCaregivers((prev) =>
        prev.map((c) =>
          c.id === approveTarget.id
            ? { ...c, verificationStatus: 'Verified', verified: true, trustScore: 85 }
            : c,
        ),
      )

      toast.success(`${approveTarget.name} approved`, {
        description: 'Profile marked Verified and live on the marketplace.',
      })
      setApproveTarget(null)
    } catch (err) {
      toast.error(err.message || 'Failed to approve caretaker verification', {
        description: 'Please review documents directly under Verifications.',
      })
    }
  }

  const columns = [
    {
      key: 'name',
      header: 'Caretaker',
      render: (c) => {
        const isBlacklisted = c.isBlocked || c.status === 'blocked'
        const isBanned = isBlacklisted || c.isSuspended || c.status === 'suspended'
        return (
          <div className="flex items-center gap-3">
            <Avatar src={c.photo} name={c.name} size="sm" verified={c.verified} />
            <div className="min-w-0">
              <p className="truncate font-semibold text-ink">{c.name}</p>
              <p className="truncate text-xs text-faint">{c.regNo}</p>
              {isBlacklisted ? (
                <span className="mt-0.5 inline-block rounded-full bg-danger-100 px-1.5 py-0.5 text-[10px] font-bold text-danger-700">
                  Blacklisted
                </span>
              ) : isBanned ? (
                <span className="mt-0.5 inline-block rounded-full bg-danger-50 px-1.5 py-0.5 text-[10px] font-bold text-danger-600">
                  Suspended
                </span>
              ) : null}
            </div>
          </div>
        )
      },
    },
    { key: 'qualification', header: 'Qualification' },
    {
      key: 'experienceYears',
      header: 'Experience',
      render: (c) => <span className="tabular-nums">{c.experienceYears} yrs</span>,
    },
    {
      key: 'services',
      header: 'Services',
      align: 'center',
      render: (c) => <span className="tabular-nums">{c.services?.length || 0}</span>,
    },
    { key: 'city', header: 'City' },
    {
      key: 'rating',
      header: 'Rating',
      render: (c) => <RatingStars value={c.rating} count={c.reviewCount ?? c.ratingCount} size={13} showValue />,
    },
    {
      key: 'completedJobs',
      header: 'Jobs done',
      align: 'right',
      render: (c) => <span className="tabular-nums">{c.completedJobs}</span>,
    },
    {
      key: 'verificationStatus',
      header: 'Verification',
      render: (c) => <StatusBadge status={c.verificationStatus} size="sm" />,
    },
    {
      key: 'accountStatus',
      header: 'Account status',
      render: (c) => {
        const isBlacklisted = c.isBlocked || c.status === 'blocked'
        const isSuspended = c.isSuspended || c.status === 'suspended'
        if (isBlacklisted) return <StatusBadge status="Blacklisted" size="sm" />
        if (isSuspended) return <StatusBadge status="Suspended" size="sm" />
        return <StatusBadge status="Active" size="sm" />
      },
    },
    {
      key: 'action',
      header: 'Action',
      align: 'right',
      sortable: false,
      render: (c) => {
        const isBanned = c.isBlocked || c.isSuspended || c.status === 'blocked' || c.status === 'suspended'
        return (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            <Button size="xs" variant="soft" icon={Eye} onClick={() => setViewingId(c.id)}>
              View
            </Button>
            {c.verificationStatus !== 'Verified' && !isBanned ? (
              <Button size="xs" variant="success" icon={BadgeCheck} onClick={() => requestApprove(c)}>
                Approve
              </Button>
            ) : (
              <Button
                size="xs"
                variant={isBanned ? 'successSoft' : 'dangerGhost'}
                onClick={() => handleOpenSuspend(c)}
              >
                {isBanned ? 'Reinstate' : 'Suspend'}
              </Button>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Caretakers"
        subtitle="Manage registered nurses, bedside attendants and verification statuses."
        action={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={Download} onClick={handleExport}>
              Export CSV
            </Button>
            <Button to="/admin/verifications" variant="primary" icon={ShieldCheck}>
              Verification queue
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="Total caretakers" value={stats.total} icon={Users} tone="primary" hint="Onboarded records" delay={0} />
        <StatCard label="Verified" value={stats.verified} icon={ShieldCheck} tone="success" trend={12} hint="Live on directory" delay={0.05} />
        <StatCard label="Pending review" value={stats.pending} icon={ShieldAlert} tone="warning" hint="Awaiting review" delay={0.1} />
        <StatCard label="Average rating" value={`${stats.avg} / 5`} icon={Star} tone="accent" hint="Across rated shifts" delay={0.15} />
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search by name, reg number, city or service…"
          className="lg:max-w-md lg:flex-1"
        />
        <Tabs
          tabs={STATUS_TABS.map((t) => ({
            id: t,
            label: t,
            count:
              t === 'All'
                ? caregivers.length
                : t === 'Verified'
                  ? caregivers.filter((c) => c.verificationStatus === 'Verified').length
                  : t === 'Pending'
                    ? caregivers.filter((c) => PENDING_STATUSES.includes(c.verificationStatus)).length
                    : caregivers.filter((c) => c.verificationStatus === 'Rejected').length,
          }))}
          active={tab}
          onChange={setTab}
          size="sm"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="w-44">
          <Select value={city} onChange={(e) => setCity(e.target.value)} aria-label="Filter by city">
            <option value="All">All cities</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </div>

        <div className="w-52">
          <Select
            value={qualification}
            onChange={(e) => setQualification(e.target.value)}
            aria-label="Filter by qualification"
          >
            <option value="All">All qualifications</option>
            {qualifications.map((q) => (
              <option key={q} value={q}>
                {q}
              </option>
            ))}
          </Select>
        </div>

        <div className="ml-auto w-56">
          <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort caretakers">
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {isLoading ? (
        <div className="rounded-card border border-line bg-white p-6 shadow-card">
          <TableSkeleton rows={6} cols={6} />
        </div>
      ) : error ? (
        <div className="rounded-card border border-line bg-white shadow-card">
          <ErrorState
            title="Unable to load caretakers"
            description={error}
            onRetry={fetchCaregivers}
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-card border border-line bg-white shadow-card">
          <EmptyState
            icon={SearchX}
            title="No caretakers match your filters"
            description="Try clearing the search query or adjusting your city and qualification filters."
            action={
              <Button
                variant="outline"
                onClick={() => {
                  setSearch('')
                  setTab('All')
                  setCity('All')
                  setQualification('All')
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
            onRowClick={(row) => setViewingId(row.id)}
            emptyTitle="No caretakers found"
            emptyIcon={Users}
          />
          <Pagination page={page} totalPages={totalPages} onPageChange={goto} totalItems={totalItems} />
        </>
      )}

      {/* Caretaker Dossier Drawer */}
      <Modal
        open={Boolean(selected)}
        onClose={() => setViewingId(null)}
        title={selected?.name || 'Caretaker details'}
        subtitle={
          selected
            ? `${selected.qualification} · ${[selected.city, selected.district, selected.state].filter(Boolean).join(', ')}`
            : ''
        }
        size="xl"
        footer={
          selected ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Button
                variant={selected.isBlocked || selected.isSuspended ? 'outline' : 'dangerGhost'}
                onClick={() => handleOpenSuspend(selected)}
              >
                {selected.isBlocked || selected.isSuspended ? 'Reinstate account' : 'Suspend account'}
              </Button>
              <div className="flex flex-col gap-2 sm:flex-row">
                {selected.verificationStatus !== 'Verified' && !selected.isBlocked && !selected.isSuspended ? (
                  <Button
                    variant="primary"
                    icon={BadgeCheck}
                    onClick={() => {
                      setViewingId(null)
                      navigate('/admin/verifications')
                    }}
                  >
                    Open in Verifications
                  </Button>
                ) : null}
                <Button onClick={() => setViewingId(null)}>Done</Button>
              </div>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <Avatar src={selected.photo} name={selected.name} size="xl" verified={selected.verified} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-lg font-bold text-ink">{selected.name}</h3>
                  <StatusBadge status={selected.verificationStatus} size="sm" />
                  {selected.isBlocked ? (
                    <StatusBadge status="Blacklisted" size="sm" />
                  ) : selected.isSuspended ? (
                    <StatusBadge status="Suspended" size="sm" />
                  ) : (
                    <StatusBadge status="Active" size="sm" />
                  )}
                </div>
                <p className="mt-1 text-sm text-muted">
                  Council Reg: <span className="font-mono font-medium text-ink">{selected.regNo}</span> · {selected.city}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                  <button
                    type="button"
                    onClick={() => setModalTab('reviews')}
                    className="group inline-flex items-center gap-1.5 transition hover:opacity-80"
                    title="Click to view verified customer reviews"
                  >
                    <RatingStars
                      value={selected.rating}
                      count={selectedReviews.length}
                      size={14}
                      showValue
                    />
                    {selectedReviews.length > 0 ? (
                      <span className="text-xs font-semibold text-primary-700 underline decoration-primary-300 underline-offset-2">
                        ({selectedReviews.length} {selectedReviews.length === 1 ? 'review' : 'reviews'})
                      </span>
                    ) : null}
                  </button>
                  <span className="text-muted">·</span>
                  <span className="font-semibold tabular-nums text-ink">{selected.completedJobs} shifts done</span>
                  <span className="text-muted">·</span>
                  <span className="font-semibold tabular-nums text-primary-700">
                    {formatCurrency(selected.hourlyRate)}/hr
                  </span>
                </div>
                {selected.statusReason ? (
                  <p className="mt-2 text-xs italic text-amber-700">
                    Account Status Note: "{selected.statusReason}" {selected.statusUpdatedAt ? `(${formatDate(selected.statusUpdatedAt)})` : ''}
                  </p>
                ) : null}
              </div>
            </div>

            {/* Sub-tab Navigation */}
            <div className="flex border-b border-line">
              <button
                type="button"
                onClick={() => setModalTab('overview')}
                className={cn(
                  'flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition',
                  modalTab === 'overview'
                    ? 'border-primary-600 text-primary-700'
                    : 'border-transparent text-muted hover:text-ink'
                )}
              >
                <User className="h-4 w-4" />
                <span>Overview & Dossier</span>
              </button>
              <button
                type="button"
                onClick={() => setModalTab('reviews')}
                className={cn(
                  'flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition',
                  modalTab === 'reviews'
                    ? 'border-primary-600 text-primary-700'
                    : 'border-transparent text-muted hover:text-ink'
                )}
              >
                <Star className={cn('h-4 w-4', modalTab === 'reviews' ? 'text-amber-500 fill-amber-500' : 'text-muted')} />
                <span>Customer Reviews</span>
                <span
                  className={cn(
                    'ml-1 rounded-full px-2 py-0.5 text-xs font-bold',
                    modalTab === 'reviews'
                      ? 'bg-primary-100 text-primary-800'
                      : 'bg-slate-100 text-slate-600'
                  )}
                >
                  {selectedReviews.length}
                </span>
              </button>
            </div>

            {modalTab === 'overview' ? (
              <div className="space-y-6">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Card>
                    <CardHeader title="Professional details" subtitle="Clinical registration" />
                    <CardBody className="space-y-3 text-sm">
                      <div className="flex justify-between gap-4">
                        <span className="text-muted">Qualification</span>
                        <span className="font-semibold text-ink">{selected.qualification}</span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-muted">Experience</span>
                        <span className="font-semibold tabular-nums text-ink">{selected.experienceYears} years</span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-muted">Care settings</span>
                        <span className="text-right font-semibold text-ink">
                          {selected.careSettings?.join(', ') || 'Home Care'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-muted">Availability</span>
                        <span className="font-semibold text-ink">{selected.availabilityStatus}</span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-muted">Trust score</span>
                        <span className="font-semibold tabular-nums text-primary-700">{selected.trustScore} / 100</span>
                      </div>
                    </CardBody>
                  </Card>

                  <Card>
                    <CardHeader title="Services offered" subtitle={`${selected.services?.length || 0} care competencies`} />
                    <CardBody className="space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {selected.services && selected.services.length ? (
                          selected.services.map((svc) => (
                            <span
                              key={svc}
                              className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700"
                            >
                              {svc}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-muted">No services listed</span>
                        )}
                      </div>
                    </CardBody>
                  </Card>

                  <Card className="sm:col-span-2">
                    <CardHeader
                      title="Full Residential Address & Contact"
                      subtitle="Doorstep location and direct contact details"
                      icon={MapPin}
                    />
                    <CardBody className="grid gap-4 text-sm sm:grid-cols-2 md:grid-cols-4">
                      <div>
                        <span className="block text-xs font-semibold uppercase tracking-wider text-muted">House / Street</span>
                        <span className="mt-1 block font-medium text-ink">
                          {selected.street || selected.address?.street || 'Not specified'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-semibold uppercase tracking-wider text-muted">Locality / Area</span>
                        <span className="mt-1 block font-medium text-ink">
                          {selected.area || selected.address?.area || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-semibold uppercase tracking-wider text-muted">City & District</span>
                        <span className="mt-1 block font-medium text-ink">
                          {selected.city || '—'}{selected.district ? `, ${selected.district}` : ''}
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs font-semibold uppercase tracking-wider text-muted">State & PIN Code</span>
                        <span className="mt-1 block font-medium text-ink">
                          {selected.state || 'Kerala'} {selected.pincode ? `— ${selected.pincode}` : ''}
                        </span>
                      </div>
                      {(selected.phone || selected.email) && (
                        <div className="sm:col-span-2 md:col-span-4 flex flex-wrap items-center gap-5 pt-3 border-t border-line text-xs">
                          {selected.phone && (
                            <span className="flex items-center gap-1.5 text-slate-700 font-medium">
                              <Phone className="h-3.5 w-3.5 text-primary-700" />
                              Phone: <span className="font-mono text-ink font-semibold">{selected.phone}</span>
                            </span>
                          )}
                          {selected.email && (
                            <span className="flex items-center gap-1.5 text-slate-700 font-medium">
                              <Mail className="h-3.5 w-3.5 text-primary-700" />
                              Email: <span className="text-ink font-medium">{selected.email}</span>
                            </span>
                          )}
                        </div>
                      )}
                    </CardBody>
                  </Card>
                </div>

                {selectedVerification?.documents?.length ? (
                  <Card>
                    <CardHeader
                      title="Verification documents"
                      subtitle={`${selectedVerification.documents.length} credentials registered`}
                      action={
                        <Button variant="link" size="sm" onClick={() => navigate('/admin/verifications')}>
                          View dossier
                        </Button>
                      }
                    />
                    <CardBody className="divide-y divide-line p-0">
                      {selectedVerification.documents.map((doc) => (
                        <div key={doc.id || doc.name} className="flex items-center justify-between gap-3 px-5 py-3">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-ink">{doc.name}</p>
                            <p className="text-xs text-muted">
                              {doc.type} {doc.uploadedAt ? `· uploaded ${formatDate(doc.uploadedAt)}` : ''}
                            </p>
                          </div>
                          <StatusBadge status={doc.status} size="sm" />
                        </div>
                      ))}
                    </CardBody>
                  </Card>
                ) : null}

                <Card>
                  <CardHeader
                    title="Recent bookings"
                    subtitle="Latest shifts assigned to this caretaker"
                    action={
                      <Button variant="link" size="sm" onClick={() => navigate('/admin/bookings')}>
                        View all
                      </Button>
                    }
                  />
                  <CardBody className="divide-y divide-line p-0">
                    {isLoadingDetails ? (
                      <div className="p-6 text-center text-sm text-muted">Loading live shift history...</div>
                    ) : selectedBookings.length ? (
                      selectedBookings.slice(0, 4).map((b) => (
                        <div key={b.id} className="flex items-center gap-3 px-5 py-3 transition hover:bg-mint-50/60">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-bold text-ink" title={b.id}>
                              {b.shortId || formatShortId(b.id)} · {b.service}
                            </p>
                            <p className="text-xs text-muted">
                              {formatDate(b.date)} · {b.startTime} · {formatDuration(b.hours, { short: true })}
                            </p>
                          </div>
                          <span className="hidden text-sm font-semibold tabular-nums text-ink sm:block">
                            {formatCurrency(b.total)}
                          </span>
                          <StatusBadge status={b.status} size="sm" />
                        </div>
                      ))
                    ) : (
                      <EmptyState
                        icon={Eye}
                        title="No bookings yet"
                        description="This caretaker has not been assigned a shift."
                        className="py-8"
                      />
                    )}
                  </CardBody>
                </Card>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Amazon / Flipkart Style Rating & 5-Star Distribution Histogram */}
                <RatingHistogram reviews={selectedReviews} totalRatings={selectedReviews.length} />

                {/* Reviews List */}
                {isLoadingReviews ? (
                  <div className="space-y-3 py-8 text-center text-sm text-muted">
                    <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-primary-600 border-t-transparent" />
                    <p>Loading verified customer reviews…</p>
                  </div>
                ) : selectedReviews.length > 0 ? (
                  <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                    {selectedReviews.map((r) => {
                      const customerName = r.customerName || r.customer?.fullName || r.customer?.name || 'Verified Family'
                      return (
                        <div
                          key={r._id || r.id}
                          className="rounded-xl border border-line bg-white p-4 shadow-xs transition hover:border-primary-200"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <div className="grid h-8 w-8 place-items-center rounded-full bg-primary-100 text-xs font-bold text-primary-800">
                                {customerName.charAt(0).toUpperCase()}
                              </div>
                              <div>
                                <div className="flex items-center gap-2">
                                  <p className="text-sm font-bold text-ink">{customerName}</p>
                                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                                    <CheckCircle2 className="h-3 w-3 text-emerald-600" /> Verified Booking
                                  </span>
                                </div>
                                <p className="text-[11px] text-faint">
                                  {r.date || r.createdAt ? formatDate(r.date || r.createdAt, { long: true }) : 'Recent shift'}
                                </p>
                              </div>
                            </div>
                            <RatingStars value={Number(r.rating || 5)} size={13} showValue />
                          </div>

                          {r.comment ? (
                            <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">
                              “{r.comment}”
                            </p>
                          ) : null}

                          {r.criteria && typeof r.criteria === 'object' && Object.keys(r.criteria).length > 0 ? (
                            <div className="mt-2.5 flex flex-wrap gap-2 text-xs">
                              {Object.entries(r.criteria).map(([criterion, score]) => (
                                <span
                                  key={criterion}
                                  className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 capitalize"
                                >
                                  {criterion.replace(/([A-Z])/g, ' $1')}: <span className="font-semibold text-ink">{score}/5</span>
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {r.reply ? (
                            <div className="mt-3 rounded-lg border border-mint-200 bg-mint-50/50 p-2.5 text-xs">
                              <p className="font-semibold text-primary-800">Caretaker Response:</p>
                              <p className="mt-0.5 text-muted">{r.reply}</p>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-line bg-slate-50/60 p-8 text-center">
                    <ThumbsUp className="mx-auto h-8 w-8 text-primary-500/70" />
                    <h4 className="mt-2 font-display text-sm font-bold text-ink">No customer reviews yet</h4>
                    <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted">
                      {selected.name} has not received any client reviews on Bystander yet. Completed shift reviews will appear here automatically.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      {/* Quick Approve Dialog */}
      <ConfirmationDialog
        open={Boolean(approveTarget)}
        onClose={() => setApproveTarget(null)}
        onConfirm={confirmApprove}
        tone="success"
        title="Approve this caretaker?"
        message={`${approveTarget?.name} will be marked Verified, appear in customer search results and can accept paid bookings immediately.`}
        confirmLabel="Approve application"
      />

      {/* Suspend / Reinstate Dialog with Mandatory Reason & Review Date */}
      <Modal
        open={Boolean(suspendTarget)}
        onClose={() => {
          if (!isUpdating) {
            setSuspendTarget(null)
            setSuspendReason('')
            setSuspendReviewAfter('')
            setReasonError('')
          }
        }}
        title={
          suspendTarget?.isBlocked || suspendTarget?.isSuspended
            ? 'Reinstate Caretaker Account'
            : 'Suspend Caretaker Account'
        }
        description={
          suspendTarget?.isBlocked || suspendTarget?.isSuspended
            ? `Reinstate ${suspendTarget?.name}. Their account will be unblocked and removed from the blacklist so they can accept bookings.`
            : `Suspend ${suspendTarget?.name}. They will be placed on the blacklist and hidden from customer discovery.`
        }
      >
        <div className="space-y-4">
          <FormField
            label="Reason for status change *"
            error={reasonError}
            hint="An auditable reason is required for caretaker status transitions (min 3 characters)."
          >
            <Textarea
              value={suspendReason}
              onChange={(e) => {
                setSuspendReason(e.target.value)
                if (e.target.value.trim().length >= 3) setReasonError('')
              }}
              placeholder="e.g. Disciplinary suspension due to complaint / Reinstated following review..."
              rows={3}
              disabled={isUpdating}
            />
          </FormField>

          {!suspendTarget?.isBlocked && !suspendTarget?.isSuspended && (
            <FormField
              label="Review after"
              htmlFor="suspend-review"
              hint="Leave empty for a permanent ban."
            >
              <Input
                id="suspend-review"
                type="date"
                value={suspendReviewAfter}
                onChange={(e) => setSuspendReviewAfter(e.target.value)}
                disabled={isUpdating}
              />
            </FormField>
          )}

          {!suspendTarget?.isBlocked && !suspendTarget?.isSuspended && (
            <p className="rounded-xl bg-mint-50 px-3.5 py-3 text-xs leading-relaxed text-primary-900">
              Blacklist actions are permanently recorded in MongoDB with your admin actor attribution and prevent login or job acceptance.
            </p>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="outline"
              onClick={() => {
                setSuspendTarget(null)
                setSuspendReason('')
                setSuspendReviewAfter('')
                setReasonError('')
              }}
              disabled={isUpdating}
            >
              Cancel
            </Button>
            <Button
              variant={suspendTarget?.isBlocked || suspendTarget?.isSuspended ? 'primary' : 'danger'}
              onClick={confirmSuspend}
              disabled={isUpdating || suspendReason.trim().length < 3}
            >
              {isUpdating
                ? 'Updating…'
                : suspendTarget?.isBlocked || suspendTarget?.isSuspended
                  ? 'Reinstate Caretaker'
                  : 'Suspend Caretaker'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

export default CaregiversPage
