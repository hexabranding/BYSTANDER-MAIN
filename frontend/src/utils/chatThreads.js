const ALLOWED_CHAT_STATUSES = new Set(['Confirmed', 'In Progress', 'Completed'])
const ACTIVE_CHAT_STATUSES = new Set(['Confirmed', 'In Progress'])
const STATUS_PRIORITY = {
  'In Progress': 1,
  Confirmed: 2,
  Completed: 3,
}

const toTitleCase = (raw) =>
  String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ')

const resolveBookingServiceTitle = (b) =>
  b.serviceName ||
  (typeof b.service === 'string' ? b.service : b.service?.name) ||
  'Care Service'

const resolvePartnerName = (b, viewerRole) => {
  if (viewerRole === 'customer') {
    const raw =
      b.caregiverName ||
      b.caregiver?.user?.fullName ||
      b.caregiver?.fullName ||
      b.caregiverUser?.fullName ||
      (typeof b.caregiver === 'object' && b.caregiver?.name) ||
      'Caregiver'
    return toTitleCase(raw) || 'Caregiver'
  }

  const raw =
    (b.customerName && b.customerName !== 'Customer' && b.customerName !== 'Verified Client'
      ? b.customerName
      : null) ||
    (b.customer?.fullName && b.customer.fullName !== 'Customer' && b.customer.fullName !== 'Verified Client'
      ? b.customer.fullName
      : null) ||
    (b.customer?.name && b.customer.name !== 'Customer' && b.customer.name !== 'Verified Client'
      ? b.customer.name
      : null) ||
    b.patientDetails?.name ||
    b.patientName ||
    'Customer'
  return toTitleCase(raw) || 'Customer'
}

const resolvePartnerAvatar = (b, viewerRole) => {
  if (viewerRole === 'customer') {
    return b.caregiver?.avatar || b.caregiver?.user?.avatar || b.caregiverUser?.avatar || ''
  }
  return b.customer?.avatar || ''
}

const resolvePartnerKey = (b, viewerRole) => {
  if (viewerRole === 'customer') {
    return String(
      b.caregiverUser?._id ||
        b.caregiverUser?.id ||
        b.caregiverUser ||
        b.caregiver?._id ||
        b.caregiver?.id ||
        b.caregiver ||
        b.id,
    )
  }
  return String(b.customer?._id || b.customer?.id || b.customer || b.id)
}

const isAssignedCaregiverBooking = (b, currentUserId, caregiverProfileId) => {
  const cgUserId = String(b.caregiverUser?._id || b.caregiverUser?.id || b.caregiverUser || '')
  const cgId = String(b.caregiver?._id || b.caregiver?.id || b.caregiver || '')
  return Boolean(
    (cgUserId && cgUserId === currentUserId) ||
      (cgId && (cgId === currentUserId || (caregiverProfileId && cgId === String(caregiverProfileId)))),
  )
}

const isCustomerConnectedBooking = (b) =>
  Boolean(b.caregiverUser || (b.caregiver && b.caregiver !== 'unassigned'))

/**
 * Merges and deduplicates booking messages chronologically.
 */
export function mergeMessagesChronologically(existing = [], incoming = []) {
  const map = new Map()
  for (const m of [...existing, ...incoming]) {
    if (!m) continue
    const key = String(m._id || m.id || `${m.at}-${m.text}`)
    map.set(key, m)
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime(),
  )
}

/**
 * Groups bookings into a single conversation thread per participant pair.
 * Only Confirmed, In Progress, and Completed bookings appear in Messages:
 * - Unaccepted Pending bookings remain hidden (preventing masked "Verified Client" chats).
 * - If all bookings with a person are Completed, the single thread stays read-only.
 * - If the same two people confirm another booking, that same thread re-opens automatically.
 */
export function groupBookingsIntoPersonThreads(
  bookings = [],
  { viewerRole = 'customer', currentUserId = '', caregiverProfileId = '', unreadByBooking = {} } = {},
) {
  const eligible = (bookings || []).filter((b) => {
    if (!b || !ALLOWED_CHAT_STATUSES.has(b.status)) return false
    if (viewerRole === 'caregiver') {
      return isAssignedCaregiverBooking(b, String(currentUserId), caregiverProfileId)
    }
    return isCustomerConnectedBooking(b)
  })

  const grouped = new Map()
  for (const b of eligible) {
    const key = resolvePartnerKey(b, viewerRole)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(b)
  }

  const threads = []
  for (const [personId, groupBookings] of grouped.entries()) {
    const sortedBookings = [...groupBookings].sort((a, b) => {
      const pDiff = (STATUS_PRIORITY[a.status] || 9) - (STATUS_PRIORITY[b.status] || 9)
      if (pDiff !== 0) return pDiff
      const aTime = new Date(a.createdAt || a.startDateTime || a.date || 0).getTime()
      const bTime = new Date(b.createdAt || b.startDateTime || b.date || 0).getTime()
      return bTime - aTime
    })

    const primary = sortedBookings[0]
    const primaryId = String(primary.id || primary._id)
    const canSend = ACTIVE_CHAT_STATUSES.has(primary.status)
    const bookingIds = sortedBookings.map((b) => String(b.id || b._id))
    const bookingMetaMap = Object.fromEntries(
      sortedBookings.map((b) => [
        String(b.id || b._id),
        {
          id: String(b.id || b._id),
          ref: b.shortId || b.ref,
          serviceTitle: resolveBookingServiceTitle(b),
          status: b.status,
        },
      ]),
    )

    const unread = bookingIds.reduce((sum, bId) => sum + (Number(unreadByBooking[bId]) || 0), 0)
    const roleLabel = viewerRole === 'customer' ? '(Caregiver)' : '(Customer)'
    const serviceTitle = resolveBookingServiceTitle(primary)
    const fallbackNamed = sortedBookings.find((b) => {
      const n = resolvePartnerName(b, viewerRole)
      return n && n !== 'Customer' && n !== 'Caregiver'
    })
    const name = resolvePartnerName(fallbackNamed || primary, viewerRole)
    const avatar = resolvePartnerAvatar(fallbackNamed || primary, viewerRole)

    threads.push({
      id: personId,
      personId,
      bookingId: primaryId,
      bookingIds,
      bookingMetaMap,
      bookingRef: primary.shortId || primary.ref,
      bookingStatus: primary.status,
      bookingCount: sortedBookings.length,
      audience: [viewerRole],
      name,
      roleLabel,
      serviceTitle,
      role: `${roleLabel} · ${serviceTitle}`,
      avatar,
      unread,
      canSend,
      latestBookingAt: primary.createdAt || primary.startDateTime || primary.date || '',
      messages: [],
    })
  }

  // Show active (unlocked) chats first, then newest booking
  return threads.sort((a, b) => {
    if (a.canSend !== b.canSend) return a.canSend ? -1 : 1
    return new Date(b.latestBookingAt || 0).getTime() - new Date(a.latestBookingAt || 0).getTime()
  })
}
