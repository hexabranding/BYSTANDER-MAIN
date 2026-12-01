import { useCallback, useEffect, useMemo, useState } from 'react'
import { Briefcase, Eye, MapPin, RotateCw, SearchX, Send, Users } from 'lucide-react'
import { toast } from 'sonner'
import { formatCurrency } from '@/utils/format'
import { Card, CardBody, CardHeader } from '@/components/common/Card'
import { Button } from '@/components/common/Button'
import { Avatar } from '@/components/common/Avatar'
import { RatingStars } from '@/components/common/RatingStars'
import { SearchBar } from '@/components/common/SearchBar'
import { ConfirmationDialog } from '@/components/common/ConfirmationDialog'
import { CardSkeleton, EmptyState } from '@/components/common/States'
import { CaregiverProfileModal } from '@/components/caregiver/CaregiverProfileModal'
import { fetchPublicCaregivers } from '@/services/caregiversService'
import { bookingService, isMongoObjectId } from '@/services'

/**
 * Displays all verified caretakers when a broadcast booking reaches 1 hour with no acceptance,
 * allowing the customer to pick any caretaker directly and send the care request to them.
 */
export function DirectCaregiverPicker({ booking, onRequestSent, className = '' }) {
  const [caregivers, setCaregivers] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [genderFilter, setGenderFilter] = useState('All')
  const [profileTarget, setProfileTarget] = useState(null)
  const [confirmTarget, setConfirmTarget] = useState(null)
  const [sending, setSending] = useState(false)

  const loadAllCaregivers = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchPublicCaregivers({ limit: 50 })
      const list = res?.data?.caregivers || res?.caregivers || []
      setCaregivers(list)
    } catch (err) {
      toast.error('Could not load caretakers list', {
        description: err.message || 'Please try again.',
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadAllCaregivers()
  }, [loadAllCaregivers])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return caregivers
      .filter((c) => {
        if (genderFilter !== 'All' && c.gender && c.gender.toLowerCase() !== genderFilter.toLowerCase()) {
          return false
        }
        if (!q) return true
        return [c.name, c.qualification, c.city, c.area, ...(c.services || [])]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q)
      })
      .sort((a, b) => Number(b.verified) - Number(a.verified) || (b.rating || 0) - (a.rating || 0))
  }, [caregivers, search, genderFilter])

  const handleSendRequest = async () => {
    if (!confirmTarget || !booking?.id) return
    setSending(true)
    try {
      let updatedBooking = null
      if (isMongoObjectId(booking.id)) {
        updatedBooking = await bookingService.requestCaregiver(booking.id, confirmTarget.id)
      }
      toast.success(`Request sent to ${confirmTarget.name}!`, {
        description: 'The caretaker has been notified and can now accept your booking.',
      })
      setConfirmTarget(null)
      onRequestSent?.(updatedBooking, confirmTarget)
    } catch (err) {
      toast.error('Failed to send care request', {
        description: err.message || 'Please choose another caretaker or try again.',
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <Card className={`border-2 border-primary-200 bg-white shadow-card ${className}`}>
        <div className="h-1 w-full bg-gradient-to-r from-primary-600 via-primary-400 to-accent-400" aria-hidden="true" />
        <CardHeader
          icon={Users}
          title={`All Verified Caretakers (${filtered.length})`}
          subtitle="No caretaker accepted within 1 hour — choose any verified caretaker below and send your booking request directly."
          action={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              icon={RotateCw}
              loading={loading}
              onClick={loadAllCaregivers}
            >
              Refresh
            </Button>
          }
        />
        <CardBody className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <SearchBar
              value={search}
              onChange={setSearch}
              placeholder="Search caretaker by name, city, qualification…"
              className="flex-1"
            />
            <div className="flex items-center gap-1.5">
              {['All', 'Female', 'Male'].map((g) => (
                <Button
                  key={g}
                  type="button"
                  size="xs"
                  variant={genderFilter === g ? 'primary' : 'outline'}
                  onClick={() => setGenderFilter(g)}
                >
                  {g === 'All' ? 'All' : g}
                </Button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="grid gap-3 md:grid-cols-2">
              <CardSkeleton count={2} />
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={SearchX}
              title="No matching caretakers"
              description="Try clearing your search or gender filter to see all verified caretakers."
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="soft"
                  onClick={() => {
                    setSearch('')
                    setGenderFilter('All')
                  }}
                >
                  Show all caretakers
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {filtered.map((cg) => {
                const ratingVal =
                  typeof cg.rating === 'object' && cg.rating !== null
                    ? Number(cg.rating.average ?? 5.0)
                    : Number(cg.rating || 4.8)
                const reviewsCount =
                  typeof cg.rating === 'object' && cg.rating !== null
                    ? Number(cg.rating.count ?? 0)
                    : Number(cg.reviewCount || 0)

                return (
                  <div
                    key={cg.id}
                    className="flex flex-col justify-between gap-3.5 rounded-2xl border border-line bg-slate-50/40 p-4 transition hover:border-primary-300 hover:bg-white hover:shadow-card"
                  >
                    <div className="flex items-start gap-3">
                      <Avatar src={cg.photo || cg.avatar} name={cg.name} size="lg" verified={cg.verified !== false} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h4 className="truncate font-display text-sm font-bold text-ink">{cg.name}</h4>
                          {cg.gender ? (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                              {cg.gender}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-xs font-medium text-primary-700">
                          {cg.qualification || 'Verified Caregiver'}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                          <RatingStars value={ratingVal} count={reviewsCount} showValue size={12} />
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[11px] text-muted">
                          <span className="inline-flex items-center gap-1">
                            <Briefcase className="h-3 w-3 text-primary-600" />
                            {cg.experienceYears ?? 2} yrs exp
                          </span>
                          {cg.city || cg.area ? (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3 w-3 text-primary-600" />
                              {[cg.area, cg.city].filter(Boolean).join(', ')}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-line/70 pt-3">
                      <div>
                        <span className="font-display text-base font-extrabold text-ink">
                          {formatCurrency(cg.hourlyRate || 200)}
                        </span>
                        <span className="text-xs text-muted">/hr</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="xs"
                          variant="soft"
                          icon={Eye}
                          onClick={() => setProfileTarget(cg)}
                        >
                          Profile
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="primary"
                          icon={Send}
                          onClick={() => setConfirmTarget(cg)}
                        >
                          Send Request
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardBody>
      </Card>

      <CaregiverProfileModal
        open={Boolean(profileTarget)}
        onClose={() => setProfileTarget(null)}
        offer={
          profileTarget
            ? {
                applicant: {
                  ...profileTarget,
                  caregiverId: profileTarget.id,
                },
                booking,
                hours: Number(booking?.hours || booking?.totalHours || 2),
                shiftTotal: Math.round(
                  (profileTarget.hourlyRate || 200) * Number(booking?.hours || booking?.totalHours || 2),
                ),
              }
            : null
        }
        onChoose={() => {
          const target = profileTarget
          setProfileTarget(null)
          if (target) setConfirmTarget(target)
        }}
      />

      <ConfirmationDialog
        open={Boolean(confirmTarget)}
        onClose={() => !sending && setConfirmTarget(null)}
        onConfirm={handleSendRequest}
        tone="primary"
        loading={sending}
        title="Send direct request to this caretaker?"
        message={
          confirmTarget && booking
            ? `Send your ${booking.serviceName || booking.service || 'care'} request directly to ${confirmTarget.name} (${formatCurrency(confirmTarget.hourlyRate || 200)}/hr). They will be notified immediately to accept and confirm your booking.`
            : ''
        }
        confirmLabel={sending ? 'Sending request…' : 'Yes, send request'}
      />
    </>
  )
}

export default DirectCaregiverPicker
