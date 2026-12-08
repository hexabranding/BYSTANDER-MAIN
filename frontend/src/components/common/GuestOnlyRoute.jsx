import { useState } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '@/context/AuthContext'
import { PageSkeleton } from '@/components/common/States'
import { HOME_FOR_ROLE } from '@/routes/nav'

/**
 * Route guard for guest-only auth screens (/login, /register/*, /forgot-password).
 * Redirects already-authenticated users to their role dashboard while letting an
 * active guest login or registration finish its own redirect / confirmation view.
 */
export function GuestOnlyRoute({ children }) {
  const { isLoggedIn, user, loading } = useAuth()
  const location = useLocation()
  const [guestPath, setGuestPath] = useState(() => (!loading && !isLoggedIn ? location.pathname : null))

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <PageSkeleton />
      </div>
    )
  }

  if (!isLoggedIn && guestPath !== location.pathname) {
    setGuestPath(location.pathname)
  }

  if (isLoggedIn && guestPath !== location.pathname) {
    const target = HOME_FOR_ROLE[user?.role] || '/customer/dashboard'
    return <Navigate to={target} replace />
  }

  return children ?? <Outlet />
}

export default GuestOnlyRoute
