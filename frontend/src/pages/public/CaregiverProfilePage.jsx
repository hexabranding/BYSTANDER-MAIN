import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  BadgeCheck,
  Briefcase,
  Building2,
  CalendarPlus,
  Clock,
  Languages,
  MapPin,
  MessageSquare,
  ShieldCheck,
} from 'lucide-react'
import { useAuth } from '@/context/AuthContext'
import { useDocumentTitle } from '@/hooks/useUi'
import { formatCurrency, formatDate } from '@/utils/format'
import { Container } from '@/components/common/Container'
import { Card, CardBody, CardHeader } from '@/components/common/Card'
import { Button } from '@/components/common/Button'
import { Avatar } from '@/components/common/Avatar'
import { RatingStars } from '@/components/common/RatingStars'
import { RatingHistogram } from '@/components/common/RatingHistogram'
import { EmptyState, PageSkeleton } from '@/components/common/States'
import { caregiversService } from '@/services/caregiversService'
import { reviewService } from '@/services/reviewService'

export function CaregiverProfilePage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()

  const [caregiver, setCaregiver] = useState(null)
  const [reviews, setReviews] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useDocumentTitle(caregiver ? `${caregiver.name} · Caretaker Profile` : 'Caretaker Profile')

  useEffect(() => {
    let active = true
    const loadProfile = async () => {
      if (!id) return
      setLoading(true)
      setError(null)
      try {
        const [profileRes, reviewsRes] = await Promise.allSettled([
          caregiversService.fetchPublicCaregiverById(id),
          reviewService.getCaregiverReviews(id),
        ])

        if (!active) return

        if (profileRes.status === 'fulfilled' && profileRes.value?.data) {
          setCaregiver(profileRes.value.data)
        } else {
          setError(profileRes.reason?.message || 'Caretaker profile not found')
        }

        if (reviewsRes.status === 'fulfilled' && reviewsRes.value?.reviews) {
          setReviews(reviewsRes.value.reviews)
        }
      } catch (err) {
        if (active) setError(err?.message || 'Unable to load caretaker profile')
      } finally {
        if (active) setLoading(false)
      }
    }

    loadProfile()
    return () => {
      active = false
    }
  }, [id])

  const bookPath =
    user?.role === 'customer'
      ? `/customer/book-caregiver?caregiver=${caregiver?.id || id}`
      : `/book-caregiver?caregiver=${caregiver?.id || id}`

  return (
    <div className="bg-canvas py-10">
      <Container className="max-w-5xl space-y-6">
        <div>
          <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={() => navigate(-1)}>
            Back
          </Button>
        </div>

        {loading ? (
          <PageSkeleton />
        ) : error || !caregiver ? (
          <Card>
            <CardBody>
              <EmptyState
                icon={BadgeCheck}
                title="Caretaker profile unavailable"
                description={error || 'We could not find details for this caretaker.'}
                action={
                  <Button to="/book-caregiver" icon={CalendarPlus}>
                    Browse verified caretakers
                  </Button>
                }
              />
            </CardBody>
          </Card>
        ) : (
          <>
            <Card className="overflow-hidden">
              <div className="bg-gradient-to-r from-primary-900 to-primary-700 px-6 py-7 text-white sm:px-8">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-4">
                    <Avatar
                      src={caregiver.photo}
                      name={caregiver.name}
                      size="xl"
                      verified={caregiver.verified}
                      className="ring-4 ring-white/20"
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1 className="font-display text-2xl font-extrabold text-white">{caregiver.name}</h1>
                        {caregiver.verified ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-mint-200">
                            <ShieldCheck className="h-3.5 w-3.5" /> Verified
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-sm font-medium text-mint-200">{caregiver.qualification}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-white/80">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5" /> {[caregiver.area, caregiver.city].filter(Boolean).join(', ')}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Briefcase className="h-3.5 w-3.5" /> {caregiver.experienceYears} yrs experience
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" /> {caregiver.availability}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col items-start gap-2 sm:items-end">
                    <div>
                      <p className="font-display text-2xl font-extrabold tabular-nums text-white">
                        {formatCurrency(caregiver.hourlyRate)}
                      </p>
                      <p className="text-[11px] uppercase tracking-wider text-white/70">per hour</p>
                    </div>
                    <Button to={bookPath} size="sm" variant="secondary" icon={CalendarPlus}>
                      Book this caretaker
                    </Button>
                  </div>
                </div>
              </div>

              <CardBody className="space-y-6 p-6 sm:p-8">
                <div className="grid gap-4 sm:grid-cols-4">
                  <div className="rounded-xl border border-line bg-canvas p-3.5">
                    <p className="text-xs text-muted">Rating</p>
                    <div className="mt-1">
                      <RatingStars value={caregiver.rating} count={reviews.length || caregiver.reviewCount} showValue />
                    </div>
                  </div>
                  <div className="rounded-xl border border-line bg-canvas p-3.5">
                    <p className="text-xs text-muted">Completed jobs</p>
                    <p className="mt-1 font-display text-lg font-bold text-ink">{caregiver.completedJobs || 0}</p>
                  </div>
                  <div className="rounded-xl border border-line bg-canvas p-3.5">
                    <p className="text-xs text-muted">Response rate</p>
                    <p className="mt-1 font-display text-lg font-bold text-ink">{caregiver.responseRate || 96}%</p>
                  </div>
                  <div className="rounded-xl border border-line bg-canvas p-3.5">
                    <p className="text-xs text-muted">Trust score</p>
                    <p className="mt-1 font-display text-lg font-bold text-ink">{caregiver.trustScore || 95}%</p>
                  </div>
                </div>

                {caregiver.bio ? (
                  <div>
                    <h2 className="text-sm font-bold text-ink">About</h2>
                    <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{caregiver.bio}</p>
                  </div>
                ) : null}

                <div className="grid gap-6 sm:grid-cols-3">
                  <div>
                    <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-faint">
                      <Building2 className="h-3.5 w-3.5" /> Care settings
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(caregiver.careSettings || ['Home Care']).map((setting) => (
                        <span key={setting} className="rounded-md bg-mint-50 px-2.5 py-1 text-xs font-semibold text-primary-800">
                          {setting}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-faint">
                      <Languages className="h-3.5 w-3.5" /> Languages
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(caregiver.languages || ['English', 'Hindi']).map((lang) => (
                        <span key={lang} className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-ink-soft">
                          {lang}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-faint">Specialities</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(caregiver.specialities || caregiver.services || []).map((skill) => (
                        <span key={skill} className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-ink-soft">
                          {skill}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHeader
                title="Verified Family Reviews"
                subtitle={`${reviews.length} review${reviews.length === 1 ? '' : 's'} submitted by families`}
                icon={MessageSquare}
              />
              <CardBody className="space-y-6">
                <RatingHistogram
                  reviews={reviews}
                  averageRating={caregiver.rating || 0}
                  totalRatings={reviews.length || caregiver.reviewCount || 0}
                />
                {reviews.length > 0 ? (
                  <div className="space-y-3">
                    {reviews.map((r) => {
                      const reviewerName = r.customerName || r.customer?.fullName || r.customer?.name || 'Verified Family'
                      return (
                        <div key={r._id || r.id} className="rounded-xl border border-line bg-canvas p-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5">
                              <Avatar name={reviewerName} size="sm" />
                              <div>
                                <p className="text-xs font-bold text-ink">{reviewerName}</p>
                                <p className="text-[11px] text-faint">
                                  {r.createdAt ? formatDate(r.createdAt) : 'Recent Booking'}
                                </p>
                              </div>
                            </div>
                            <RatingStars value={Number(r.rating || 5)} size={13} />
                          </div>
                          <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">
                            "{r.comment || r.review || 'Reliable and compassionate care.'}"
                          </p>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <EmptyState
                    icon={MessageSquare}
                    title="No reviews yet"
                    description={`${caregiver.name} has no written family reviews yet.`}
                  />
                )}
              </CardBody>
            </Card>
          </>
        )}
      </Container>
    </div>
  )
}

export default CaregiverProfilePage
