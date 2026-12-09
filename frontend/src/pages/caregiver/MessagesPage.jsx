import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, ChevronDown, MessageSquare, Send, Trash2 } from 'lucide-react'
import { ConfirmationDialog } from '@/components/common/ConfirmationDialog'
import { useData } from '@/context/DataContext'
import { useAuth } from '@/context/AuthContext'
import { useDocumentTitle } from '@/hooks/useUi'
import { cn } from '@/utils/cn'
import { formatTime, relativeTime } from '@/utils/format'
import { Button } from '@/components/common/Button'
import { Card } from '@/components/common/Card'
import { PageHeader } from '@/components/common/PageHeader'
import { SearchBar } from '@/components/common/SearchBar'
import { Avatar } from '@/components/common/Avatar'
import { Chip } from '@/components/common/Tabs'
import { EmptyState } from '@/components/common/States'
import {
  bookingService,
  messageService,
  isMongoObjectId,
  adaptMessage,
  initSocketConnection,
  joinBookingRoom,
  leaveBookingRoom,
  emitTyping,
  onNewMessage,
  onTyping,
  onMessagesRead,
} from '@/services'
import { groupBookingsIntoPersonThreads, groupMessagesByLocalDate, mergeMessagesChronologically } from '@/utils/chatThreads'

export function MessagesPage() {
  useDocumentTitle('Messages')
  const { user } = useAuth()
  const { conversations: localConversations, sendMessage: localSendMessage, markConversationRead: localMarkRead } = useData()

  const [searchParams, setSearchParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState(() => searchParams.get('thread'))
  const [showThread, setShowThread] = useState(() => Boolean(searchParams.get('thread')))
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [apiThreads, setApiThreads] = useState([])
  const [threadMessages, setThreadMessages] = useState({})
  const [unreadMap, setUnreadMap] = useState({})
  const [partnerTyping, setPartnerTyping] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [])

  const currentUserId = String(user?._id || user?.id || 'guest')
  const storageKey = `bystander.deleted_chats_caregiver_${currentUserId}`

  const [deletedChatIds, setDeletedChatIds] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      return saved ? JSON.parse(saved) : []
    } catch {
      return []
    }
  })

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      setDeletedChatIds(saved ? JSON.parse(saved) : [])
    } catch {
      setDeletedChatIds([])
    }
  }, [storageKey])

  const [menuOpenId, setMenuOpenId] = useState(null)
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false)
  const [deleteDialog, setDeleteDialog] = useState(null)

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (!e.target.closest('[data-chat-menu]')) {
        setMenuOpenId(null)
        setHeaderMenuOpen(false)
      }
    }
    window.addEventListener('click', handleOutsideClick)
    return () => window.removeEventListener('click', handleOutsideClick)
  }, [])
  const threadRef = useRef(null)
  const typingTimeoutRef = useRef(null)
  const apiThreadsRef = useRef([])
  const activeIdRef = useRef(activeId)

  useEffect(() => {
    apiThreadsRef.current = apiThreads
  }, [apiThreads])

  useEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])

  // 1. Load caregiver booking threads and unread counts (grouped 1 chat thread per customer)
  const loadCaregiverThreads = useCallback(async () => {
    if (!user) return
    try {
      const [bookingsRes, unreadRes] = await Promise.all([
        bookingService.getBookings({ assignedOnly: true, limit: 50 }),
        messageService.getUnreadCounts().catch(() => ({ totalUnread: 0, unreadByBooking: [] })),
      ])

      const unreadMapping = {}
      if (Array.isArray(unreadRes.unreadByBooking)) {
        unreadRes.unreadByBooking.forEach((u) => {
          unreadMapping[String(u.bookingId)] = u.unreadCount
        })
      }

      const realThreads = groupBookingsIntoPersonThreads(bookingsRes.bookings || [], {
        viewerRole: 'caregiver',
        currentUserId: user?._id || user?.id || '',
        caregiverProfileId: user?.caregiverId || '',
        unreadByBooking: unreadMapping,
      })

      const threadUnread = {}
      realThreads.forEach((t) => {
        threadUnread[t.id] = t.unread
      })
      setUnreadMap(threadUnread)
      setApiThreads(realThreads)
    } catch {
      setApiThreads([])
    }
  }, [user])

  useEffect(() => {
    loadCaregiverThreads()
  }, [loadCaregiverThreads])

  // Determine conversation list: authenticated user always uses apiThreads
  const caregiverConversations = useMemo(() => {
    const base = user ? apiThreads : (localConversations || []).filter((c) => c.audience?.includes('caregiver'))
    return base.filter((c) => {
      if (Array.isArray(c.bookingIds) && c.bookingIds.length > 0) {
        return c.bookingIds.some((bId) => !deletedChatIds.includes(String(bId)))
      }
      return !deletedChatIds.includes(String(c.id))
    })
  }, [user, apiThreads, localConversations, deletedChatIds])

  const handleDeleteChat = useCallback((thread) => {
    if (!thread?.id) return
    const idStr = String(thread.id)
    const idsToHide =
      Array.isArray(thread.bookingIds) && thread.bookingIds.length > 0
        ? thread.bookingIds.map((bId) => String(bId))
        : [idStr]

    setDeletedChatIds((prev) => {
      const next = Array.from(new Set([...prev, ...idsToHide]))
      try {
        localStorage.setItem(storageKey, JSON.stringify(next))
      } catch (e) {
        console.error('Failed to save deleted chat:', e)
      }
      return next
    })

    setDeleteDialog(null)
    setMenuOpenId(null)
    setHeaderMenuOpen(false)

    if (activeId === idStr) {
      const remaining = caregiverConversations.filter((c) => String(c.id) !== idStr)
      if (remaining.length > 0) {
        setActiveId(remaining[0].id)
      } else {
        setActiveId(null)
        setShowThread(false)
      }
    }

    toast.success('Chat deleted', {
      action: {
        label: 'Undo',
        onClick: () => {
          setDeletedChatIds((prev) => {
            const next = prev.filter((id) => !idsToHide.includes(String(id)))
            try {
              localStorage.setItem(storageKey, JSON.stringify(next))
            } catch (_) {}
            return next
          })
          setActiveId(idStr)
          toast.info('Chat restored')
        },
      },
    })
  }, [storageKey, activeId, caregiverConversations])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return caregiverConversations
    return caregiverConversations.filter((c) => c.name.toLowerCase().includes(q))
  }, [caregiverConversations, query])

  const active = caregiverConversations.find((c) => c.id === activeId) || null

  useEffect(() => {
    if (!caregiverConversations.length) return
    const param = searchParams.get('thread')
    if (param) {
      const matched = caregiverConversations.find(
        (c) => String(c.id) === String(param) || c.bookingIds?.includes(String(param)),
      )
      if (matched) {
        if (activeId !== matched.id) setActiveId(matched.id)
        setSearchParams({}, { replace: true })
        return
      }
    }
    if (!activeId || !caregiverConversations.some((c) => c.id === activeId)) {
      setActiveId(caregiverConversations[0].id)
      if (param) {
        setShowThread(false)
        setSearchParams({}, { replace: true })
      }
    }
  }, [caregiverConversations, activeId, searchParams, setSearchParams])

  // Fetch merged messages and mark as read across all bookings in active thread
  useEffect(() => {
    if (!active) return
    let isMounted = true

    const targetBookingIds = (
      Array.isArray(active.bookingIds) && active.bookingIds.length > 0
        ? active.bookingIds
        : [active.bookingId || active.id]
    ).filter((bId) => isMongoObjectId(bId))

    if (targetBookingIds.length > 0) {
      Promise.all(
        targetBookingIds.map((bId) =>
          messageService
            .getMessages(bId, { limit: 50 }, user?._id || user?.id)
            .then((res) =>
              (res.messages || []).map((m) => ({
                ...m,
                bookingRef: active.bookingMetaMap?.[bId]?.ref || '',
                serviceTitle: active.bookingMetaMap?.[bId]?.serviceTitle || '',
              })),
            )
            .catch(() => []),
        ),
      ).then((chunks) => {
        if (!isMounted) return
        const merged = mergeMessagesChronologically([], chunks.flat())
        setThreadMessages((prev) => ({
          ...prev,
          [active.id]: merged,
        }))
      })

      Promise.all(
        targetBookingIds.map((bId) => messageService.markMessagesAsRead(bId).catch(() => {})),
      ).then(() => {
        if (!isMounted) return
        setUnreadMap((prev) => ({ ...prev, [active.id]: 0 }))
        setApiThreads((prev) =>
          prev.map((t) => (t.id === active.id ? { ...t, unread: 0 } : t)),
        )
      })
    } else {
      if (active?.unread && typeof localMarkRead === 'function') {
        localMarkRead(active.id)
      }
    }

    return () => {
      isMounted = false
    }
  }, [active, user, localMarkRead])

  // Socket room joining and event handling
  useEffect(() => {
    initSocketConnection()

    const unsubMsg = onNewMessage((rawMsg) => {
      const adapted = adaptMessage(rawMsg, user?._id || user?.id)
      const bId = String(adapted.bookingId || '')
      const ownerThread = apiThreadsRef.current.find(
        (t) => String(t.id) === bId || t.bookingIds?.includes(bId),
      )
      const threadKey = ownerThread?.id || bId
      const enriched = ownerThread?.bookingMetaMap?.[bId]
        ? {
            ...adapted,
            bookingRef: ownerThread.bookingMetaMap[bId].ref || '',
            serviceTitle: ownerThread.bookingMetaMap[bId].serviceTitle || '',
          }
        : adapted

      setThreadMessages((prev) => ({
        ...prev,
        [threadKey]: mergeMessagesChronologically(prev[threadKey] || [], [enriched]),
      }))

      if (threadKey === activeIdRef.current && adapted.from !== 'me') {
        messageService.markMessagesAsRead(bId).catch(() => {})
      } else if (threadKey !== activeIdRef.current) {
        setUnreadMap((prev) => ({
          ...prev,
          [threadKey]: (prev[threadKey] || 0) + 1,
        }))
      }
    })

    const unsubTyping = onTyping((data) => {
      const currentThread = apiThreadsRef.current.find((t) => t.id === activeIdRef.current)
      const matchesActive =
        data.bookingId === activeIdRef.current ||
        Boolean(currentThread?.bookingIds?.includes(String(data.bookingId)))
      if (matchesActive && String(data.userId) !== String(user?._id || user?.id)) {
        setPartnerTyping(Boolean(data.isTyping))
      }
    })

    const unsubRead = onMessagesRead((data) => {
      const currentThread = apiThreadsRef.current.find((t) => t.id === activeIdRef.current)
      const matchesActive =
        data.bookingId === activeIdRef.current ||
        Boolean(currentThread?.bookingIds?.includes(String(data.bookingId)))
      if (matchesActive) {
        const key = currentThread?.id || activeIdRef.current
        setThreadMessages((prev) => ({
          ...prev,
          [key]: (prev[key] || []).map((m) => ({ ...m, read: true })),
        }))
      }
    })

    return () => {
      unsubMsg()
      unsubTyping()
      unsubRead()
    }
  }, [user])

  useEffect(() => {
    const roomIds = (
      Array.isArray(active?.bookingIds) && active.bookingIds.length > 0
        ? active.bookingIds
        : [active?.bookingId || activeId]
    ).filter((bId) => bId && isMongoObjectId(bId))

    roomIds.forEach((bId) => joinBookingRoom(bId))
    setPartnerTyping(false)
    return () => {
      roomIds.forEach((bId) => leaveBookingRoom(bId))
    }
  }, [active, activeId])

  const activeMessages = useMemo(() => {
    if (!active) return []
    return threadMessages[active.id] || active.messages || []
  }, [active, threadMessages])

  const groups = useMemo(() => groupMessagesByLocalDate(activeMessages, nowTick), [activeMessages, nowTick])

  useEffect(() => {
    const el = threadRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [activeId, activeMessages.length])

  const openConversation = (id) => {
    setActiveId(id)
    setShowThread(true)
  }

  const handleDraftChange = (e) => {
    const val = e.target.value
    setDraft(val)

    const targetBookingId = active?.bookingId || active?.id
    if (active && isMongoObjectId(targetBookingId)) {
      emitTyping(targetBookingId, true)
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
      typingTimeoutRef.current = setTimeout(() => {
        emitTyping(targetBookingId, false)
      }, 1500)
    }
  }

  const handleSend = async () => {
    const text = draft.trim()
    if (!text || !active) return

    const targetBookingId = active.bookingId || active.id
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
    if (active && isMongoObjectId(targetBookingId)) {
      emitTyping(targetBookingId, false)
    }

    if (active.canSend === false) {
      toast.error(
        `Cannot send messages for a booking in '${active.bookingStatus || 'closed'}' status. Messaging is only permitted during confirmed or in-progress care engagements.`,
      )
      return
    }

    setSending(true)
    try {
      if (isMongoObjectId(targetBookingId)) {
        const createdMsg = await messageService.sendMessage(targetBookingId, text, user?._id || user?.id)
        const enriched = {
          ...createdMsg,
          bookingRef: active.bookingRef || '',
          serviceTitle: active.serviceTitle || '',
        }
        setThreadMessages((prev) => ({
          ...prev,
          [active.id]: mergeMessagesChronologically(prev[active.id] || [], [enriched]),
        }))
        setDraft('')

        if (createdMsg.isFlagged) {
          toast.info('Message sent. Note: contact details/phone patterns are flagged for platform review.')
        }
      } else {
        if (typeof localSendMessage === 'function') {
          localSendMessage(active.id, text)
        }
        setDraft('')
      }
    } catch (err) {
      toast.error(err.message || 'Failed to send message')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Messages"
        subtitle="Chat with customers and Bystander operations about your shifts."
        className="pr-24 sm:pr-28"
        meta={
          <span className="text-sm text-muted">
            {caregiverConversations.length} conversation{caregiverConversations.length === 1 ? '' : 's'}
          </span>
        }
      />

      {caregiverConversations.length === 0 ? (
        <Card>
          <EmptyState
            icon={MessageSquare}
            title="No conversations yet"
            description="Chat opens once you and a customer are connected through an accepted booking."
            action={
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button variant="primary" to="/caregiver/jobs">
                  Browse available jobs
                </Button>
                {deletedChatIds.length > 0 && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setDeletedChatIds([])
                      try {
                        localStorage.removeItem(storageKey)
                      } catch (_) {}
                      toast.success('Deleted chats restored')
                    }}
                  >
                    Restore deleted chats
                  </Button>
                )}
              </div>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 lg:h-[min(74vh,46rem)] min-h-[26rem] lg:grid-cols-[340px_1fr]">
          <Card className={cn('overflow-hidden', showThread ? 'hidden lg:flex' : 'flex', 'flex-col')}>
            <div className="border-b border-line p-4">
              <SearchBar value={query} onChange={setQuery} placeholder="Search conversations…" size="sm" />
            </div>
            <div className="thin-scrollbar flex-1 overflow-y-auto">
              {filtered.length ? (
                filtered.map((c) => {
                  const msgs = threadMessages[c.id] || c.messages || []
                  const last = msgs[msgs.length - 1]
                  const isActive = c.id === activeId
                  const unreadCount = unreadMap[c.id] ?? c.unread ?? 0

                  const isMenuOpen = menuOpenId === c.id

                  return (
                    <div
                      key={c.id}
                      className={cn(
                        'group relative flex w-full items-start border-b border-line text-left transition',
                        isActive ? 'bg-mint-50' : 'hover:bg-slate-50',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => openConversation(c.id)}
                        className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3.5 text-left"
                      >
                        <Avatar src={c.avatar} name={c.name} size="md" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate text-sm font-bold text-ink">{c.name}</p>
                            <span className="shrink-0 text-[11px] text-faint">
                              {last ? relativeTime(last.at) : ''}
                            </span>
                          </div>
                          <p className="truncate text-xs text-muted">
                            {c.roleLabel ? (
                              <>
                                <span className="font-semibold text-primary-700">{c.roleLabel}</span>
                                {c.serviceTitle ? ` · ${c.serviceTitle}` : ''}
                              </>
                            ) : (
                              c.role
                            )}
                          </p>
                          <div className="mt-1 flex items-center justify-between gap-2">
                            <p className="truncate text-xs text-faint">{last?.text || 'No messages yet'}</p>
                            {unreadCount ? (
                              <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary-700 px-1.5 text-[10px] font-bold text-white">
                                {unreadCount}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </button>

                      {/* Small down arrow dropdown trigger */}
                      <div className="relative self-center pr-3" data-chat-menu>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setMenuOpenId((prev) => (prev === c.id ? null : c.id))
                          }}
                          className={cn(
                            'grid h-7 w-7 place-items-center rounded-lg text-faint transition hover:bg-slate-200/80 hover:text-ink',
                            isMenuOpen ? 'opacity-100 bg-slate-200/80 text-ink' : 'opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100',
                          )}
                          title="Chat options"
                          aria-label={`Options for ${c.name}`}
                        >
                          <ChevronDown className={cn('h-4 w-4 transition-transform duration-200', isMenuOpen && 'rotate-180')} />
                        </button>

                        {/* Dropdown Menu */}
                        {isMenuOpen && (
                          <div className="absolute right-0 top-8 z-30 min-w-[130px] overflow-hidden rounded-xl border border-line bg-white py-1 shadow-lg animate-in fade-in zoom-in-95">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setMenuOpenId(null)
                                setDeleteDialog(c)
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-danger-600 transition hover:bg-danger-50 hover:text-danger-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Delete chat</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })
              ) : (
                <EmptyState icon={MessageSquare} title="No match" description="No conversation matches that name." />
              )}
            </div>
          </Card>

          <Card className={cn('overflow-hidden', showThread ? 'flex' : 'hidden lg:flex', 'flex-col')}>
            {active ? (
              <>
                <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
                  <div className="flex min-w-0 items-center gap-3">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="lg:hidden"
                      aria-label="Back to conversations"
                      onClick={() => setShowThread(false)}
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </Button>
                    <Avatar src={active.avatar} name={active.name} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate font-display text-sm font-bold text-ink">{active.name}</p>
                      <p className="truncate text-xs text-muted">
                        {active.roleLabel ? (
                          <>
                            <span className="font-semibold text-primary-700">{active.roleLabel}</span>
                            {active.serviceTitle ? ` · ${active.serviceTitle}` : ''}
                            {active.bookingStatus ? ` · ${active.bookingStatus}` : ''}
                          </>
                        ) : (
                          active.role
                        )}
                      </p>
                    </div>
                    {active.bookingRef ? (
                      <Chip className="hidden sm:inline-flex" selected>
                        {active.bookingRef}
                      </Chip>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {/* Header Chat Options */}
                    <div className="relative shrink-0" data-chat-menu>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={(e) => {
                          e.stopPropagation()
                          setHeaderMenuOpen((prev) => !prev)
                        }}
                        className={cn(headerMenuOpen && 'bg-slate-100 text-ink')}
                        title="Conversation options"
                        aria-label="Conversation options"
                      >
                        <ChevronDown className={cn('h-4 w-4 transition-transform duration-200', headerMenuOpen && 'rotate-180')} />
                      </Button>

                      {headerMenuOpen && (
                        <div className="absolute right-0 top-10 z-30 min-w-[130px] overflow-hidden rounded-xl border border-line bg-white py-1 shadow-lg animate-in fade-in zoom-in-95">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setHeaderMenuOpen(false)
                              setDeleteDialog(active)
                            }}
                            className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-danger-600 transition hover:bg-danger-50 hover:text-danger-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Delete chat</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {active.canSend === false ? (
                  <div className="flex items-center gap-2 border-b border-warning-200 bg-warning-50 px-4 py-2 text-xs text-warning-800">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warning-600" />
                    <span>
                      This booking is {active.bookingStatus?.toLowerCase() || 'closed'}. Messaging is in read-only mode.
                    </span>
                  </div>
                ) : null}

                <div ref={threadRef} className="thin-scrollbar flex-1 space-y-4 overflow-y-auto bg-slate-50/60 px-4 py-5 sm:px-5">
                  {groups.length ? (
                    groups.map((group) => (
                      <div key={group.key} className="space-y-3">
                        <div className="flex items-center gap-3">
                          <span className="h-px flex-1 bg-line" />
                          <span className="text-[10px] font-bold uppercase tracking-wider text-faint">
                            {group.label}
                          </span>
                          <span className="h-px flex-1 bg-line" />
                        </div>

                        {group.items.map((m) => (
                          <div key={m.id} className={cn('flex', m.from === 'me' ? 'justify-end' : 'justify-start')}>
                            <div className={cn('max-w-[85%] sm:max-w-[70%]', m.from === 'me' ? 'text-right' : 'text-left')}>
                              <div
                                className={cn(
                                  'rounded-2xl px-4 py-2.5 text-sm leading-relaxed',
                                  m.from === 'me'
                                    ? 'rounded-br-sm bg-primary-700 text-white'
                                    : 'rounded-bl-sm border border-line bg-white text-ink-soft shadow-card',
                                )}
                              >
                                {m.text}
                              </div>
                              <p className="mt-1 px-1 text-[11px] text-faint">
                                {formatTime(m.at)}
                                {active.bookingCount > 1 && m.bookingRef ? ` · ${m.bookingRef}` : ''}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    ))
                  ) : (
                    <div className="grid h-full place-items-center text-center">
                      <p className="text-sm text-muted">No messages in this conversation yet. Send the first message below.</p>
                    </div>
                  )}
                </div>

                {partnerTyping ? (
                  <div className="flex items-center gap-2 border-t border-line bg-mint-50/70 px-4 py-1.5 text-xs font-medium text-primary-700 sm:px-5">
                    <span className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary-600" />
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary-600 delay-150" />
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary-600 delay-300" />
                    </span>
                    <span>{active.name.split(' ')[0]} is typing…</span>
                  </div>
                ) : null}

                <div className="flex items-center gap-2 border-t border-line px-4 py-3 sm:px-5">
                  <input
                    type="text"
                    value={draft}
                    onChange={handleDraftChange}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        handleSend()
                      }
                    }}
                    placeholder={
                      active.canSend === false
                        ? 'Messaging is closed for this booking'
                        : 'Type a message…'
                    }
                    aria-label="Message"
                    disabled={active.canSend === false || sending}
                    className="h-11 flex-1 rounded-xl border border-line-strong bg-white px-3.5 text-sm text-ink placeholder:text-faint transition focus:border-primary-400 focus:outline-none focus:ring-4 focus:ring-primary-100 disabled:bg-slate-50 disabled:cursor-not-allowed"
                  />
                  <Button variant="primary" icon={Send} disabled={!draft.trim() || active.canSend === false || sending} loading={sending} onClick={handleSend}>
                    Send
                  </Button>
                </div>
              </>
            ) : (
              <EmptyState icon={MessageSquare} title="Select a conversation" description="Pick a thread on the left to start reading and replying." />
            )}
          </Card>
        </div>
      )}

      <ConfirmationDialog
        open={Boolean(deleteDialog)}
        onClose={() => setDeleteDialog(null)}
        onConfirm={() => handleDeleteChat(deleteDialog)}
        title="Delete chat?"
        message={`Are you sure you want to delete your conversation with ${deleteDialog?.name || 'this contact'}? This will remove the conversation from your inbox.`}
        confirmLabel="Delete chat"
        cancelLabel="Cancel"
        tone="danger"
      />
    </div>
  )
}

export default MessagesPage
