import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'

import { PublicLayout } from '@/layouts/PublicLayout'
import { AuthLayout } from '@/layouts/AuthLayout'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { ProtectedRoute } from '@/components/common/ProtectedRoute'
import { GuestOnlyRoute } from '@/components/common/GuestOnlyRoute'
import { CaregiverVerifiedRoute } from '@/components/common/CaregiverVerifiedRoute'
import { CUSTOMER_NAV, CAREGIVER_NAV, ADMIN_NAV, AMBULANCE_NAV } from '@/routes/nav'
import { PageLoader } from '@/components/common/States'
import CustomerInvoices from '@/pages/customer/InvoicesPage'
import CustomerMessages from '@/pages/customer/MessagesPage'
import CustomerComplaints from '@/pages/customer/ComplaintsPage'
import CustomerReviewsPage from '@/pages/customer/ReviewsPage'

/**
 * Retries failed dynamic chunk imports so stale deployment hashes or brief
 * network hiccups do not leave pages stuck on the Suspense Loading spinner.
 */
const lazyWithRetry = (importer) =>
  lazy(async () => {
    const reloadFlag = 'bystander.chunk_reloaded'
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const mod = await importer()
        if (typeof window !== 'undefined') {
          window.sessionStorage.removeItem(reloadFlag)
        }
        return mod
      } catch (err) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400))
          continue
        }
        if (typeof window !== 'undefined' && !window.sessionStorage.getItem(reloadFlag)) {
          window.sessionStorage.setItem(reloadFlag, '1')
          window.location.reload()
          return new Promise(() => {})
        }
        throw err
      }
    }
    return importer()
  })

// Public Pages (Code-split lazy chunks)
const HomePage = lazyWithRetry(() => import('@/pages/public/HomePage'))
const ServicesPage = lazyWithRetry(() => import('@/pages/public/ServicesPage'))
const PublicBookCaregiverPage = lazyWithRetry(() => import('@/pages/public/BookCaregiverPage'))
const CaregiverProfilePage = lazyWithRetry(() => import('@/pages/public/CaregiverProfilePage'))
const AboutPage = lazyWithRetry(() => import('@/pages/public/AboutPage'))
const ContactPage = lazyWithRetry(() => import('@/pages/public/ContactPage'))
const LegalPage = lazyWithRetry(() => import('@/pages/public/LegalPage'))
const NotFoundPage = lazyWithRetry(() => import('@/pages/public/NotFoundPage'))

// Auth Pages (Code-split lazy chunks)
const LoginPage = lazyWithRetry(() => import('@/pages/auth/LoginPage'))
const RegisterPage = lazyWithRetry(() => import('@/pages/auth/RegisterPage'))
const RegisterCustomerPage = lazyWithRetry(() => import('@/pages/auth/RegisterCustomerPage'))
const RegisterCaregiverPage = lazyWithRetry(() => import('@/pages/auth/RegisterCaregiverPage'))
const RegisterAmbulancePage = lazyWithRetry(() => import('@/pages/auth/RegisterAmbulancePage'))
const ForgotPasswordPage = lazyWithRetry(() => import('@/pages/auth/ForgotPasswordPage'))
const ResetPasswordPage = lazyWithRetry(() => import('@/pages/auth/ResetPasswordPage'))
const VerifyOtpPage = lazyWithRetry(() => import('@/pages/auth/VerifyOtpPage'))

// Customer Pages (Invoices, Messages, Complaints & Reviews statically bundled to eliminate Loading... hangs)
const CustomerDashboard = lazyWithRetry(() => import('@/pages/customer/DashboardPage'))
const BookCaregiverPage = lazyWithRetry(() => import('@/pages/customer/BookCaregiverPage'))
const CustomerBookings = lazyWithRetry(() => import('@/pages/customer/BookingsPage'))
const CustomerBookingDetails = lazyWithRetry(() => import('@/pages/customer/BookingDetailsPage'))
const CustomerCaregivers = lazyWithRetry(() => import('@/pages/customer/CaregiversPage'))
const AcceptedCaregiversPage = lazyWithRetry(() => import('@/pages/customer/AcceptedCaregiversPage'))
const CustomerProfile = lazyWithRetry(() => import('@/pages/customer/ProfilePage'))
const CustomerAmbulancesPage = lazyWithRetry(() => import('@/pages/customer/AmbulancesPage'))

// Caregiver Pages (Code-split lazy chunks)
const CaregiverDashboard = lazyWithRetry(() => import('@/pages/caregiver/DashboardPage'))
const JobsPage = lazyWithRetry(() => import('@/pages/caregiver/JobsPage'))
const JobDetailsPage = lazyWithRetry(() => import('@/pages/caregiver/JobDetailsPage'))
const CaregiverBookings = lazyWithRetry(() => import('@/pages/caregiver/BookingsPage'))
const EarningsPage = lazyWithRetry(() => import('@/pages/caregiver/EarningsPage'))
const ReviewsPage = lazyWithRetry(() => import('@/pages/caregiver/ReviewsPage'))
const CaregiverMessages = lazyWithRetry(() => import('@/pages/caregiver/MessagesPage'))
const DocumentsPage = lazyWithRetry(() => import('@/pages/caregiver/DocumentsPage'))
const CaregiverProfile = lazyWithRetry(() => import('@/pages/caregiver/ProfilePage'))
const CaregiverAmbulancesPage = lazyWithRetry(() => import('@/pages/caregiver/AmbulancesPage'))

// Admin Pages (Code-split lazy chunks)
const AdminDashboard = lazyWithRetry(() => import('@/pages/admin/DashboardPage'))
const CustomersPage = lazyWithRetry(() => import('@/pages/admin/CustomersPage'))
const AdminCaregivers = lazyWithRetry(() => import('@/pages/admin/CaregiversPage'))
const NursingStudentsPage = lazyWithRetry(() => import('@/pages/admin/NursingStudentsPage'))
const HospitalsPage = lazyWithRetry(() => import('@/pages/admin/HospitalsPage'))
const VerificationsPage = lazyWithRetry(() => import('@/pages/admin/VerificationsPage'))
const AdminBookings = lazyWithRetry(() => import('@/pages/admin/BookingsPage'))
const AdminPayments = lazyWithRetry(() => import('@/pages/admin/PaymentsPage'))
const CommissionsPage = lazyWithRetry(() => import('@/pages/admin/CommissionsPage'))
const PayoutsPage = lazyWithRetry(() => import('@/pages/admin/PayoutsPage'))
const AdminInvoices = lazyWithRetry(() => import('@/pages/admin/InvoicesPage'))
const AdminComplaints = lazyWithRetry(() => import('@/pages/admin/ComplaintsPage'))
const BlacklistPage = lazyWithRetry(() => import('@/pages/admin/BlacklistPage'))
const RatingsPage = lazyWithRetry(() => import('@/pages/admin/RatingsPage'))
const ReportsPage = lazyWithRetry(() => import('@/pages/admin/ReportsPage'))
const SettingsPage = lazyWithRetry(() => import('@/pages/admin/SettingsPage'))
const AdminPricingPage = lazyWithRetry(() => import('@/pages/admin/PricingPage'))
const AdminAmbulancesPage = lazyWithRetry(() => import('@/pages/admin/AmbulancesPage'))

// Ambulance Pages (Code-split lazy chunks)
const AmbulanceDashboardPage = lazyWithRetry(() => import('@/pages/ambulance/DashboardPage'))
const AmbulanceProfilePage = lazyWithRetry(() => import('@/pages/ambulance/ProfilePage'))

export function AppRoutes() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/book-caregiver" element={<PublicBookCaregiverPage />} />
          <Route path="/caregivers" element={<Navigate to="/book-caregiver" replace />} />
          <Route path="/caregivers/:id" element={<CaregiverProfilePage />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/legal/:doc" element={<LegalPage />} />
          <Route path="/404" element={<NotFoundPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>

        <Route element={<AuthLayout />}>
          <Route element={<GuestOnlyRoute />}>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/admin/login" element={<LoginPage adminOnly />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/register/customer" element={<RegisterCustomerPage />} />
            <Route path="/register/caregiver" element={<RegisterCaregiverPage />} />
            <Route path="/register/ambulance" element={<RegisterAmbulancePage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          </Route>
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/verify-otp" element={<VerifyOtpPage />} />
        </Route>

        <Route
          path="/customer"
          element={
            <ProtectedRoute roles={['customer']}>
              <DashboardLayout nav={CUSTOMER_NAV} variant="customer" />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/customer/dashboard" replace />} />
          <Route path="dashboard" element={<CustomerDashboard />} />
          <Route path="book-caregiver" element={<BookCaregiverPage />} />
          <Route path="bookings" element={<CustomerBookings />} />
          <Route path="bookings/:id" element={<CustomerBookingDetails />} />
          <Route path="accepted-caretakers" element={<AcceptedCaregiversPage />} />
          <Route path="caregivers" element={<AcceptedCaregiversPage />} />
          <Route path="payments" element={<Navigate to="/customer/invoices" replace />} />
          <Route path="invoices" element={<CustomerInvoices />} />
          <Route path="messages" element={<CustomerMessages />} />
          <Route path="complaints" element={<CustomerComplaints />} />
          <Route path="reviews" element={<CustomerReviewsPage />} />
          <Route path="ambulances" element={<CustomerAmbulancesPage />} />
          <Route path="profile" element={<CustomerProfile />} />
        </Route>

        <Route
          path="/caregiver"
          element={
            <ProtectedRoute roles={['caregiver']}>
              <DashboardLayout nav={CAREGIVER_NAV} variant="caregiver" />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/caregiver/dashboard" replace />} />
          <Route path="dashboard" element={<CaregiverDashboard />} />
          <Route path="documents" element={<DocumentsPage />} />

          {/* Sections locked until Admin approves caregiver verification */}
          <Route
            path="jobs"
            element={
              <CaregiverVerifiedRoute>
                <JobsPage />
              </CaregiverVerifiedRoute>
            }
          />
          <Route
            path="jobs/:id"
            element={
              <CaregiverVerifiedRoute>
                <JobDetailsPage />
              </CaregiverVerifiedRoute>
            }
          />
          <Route
            path="bookings"
            element={
              <CaregiverVerifiedRoute>
                <CaregiverBookings />
              </CaregiverVerifiedRoute>
            }
          />
          <Route
            path="bookings/:id"
            element={
              <CaregiverVerifiedRoute>
                <JobDetailsPage />
              </CaregiverVerifiedRoute>
            }
          />
          <Route path="schedule" element={<Navigate to="/caregiver/bookings" replace />} />
          <Route
            path="earnings"
            element={
              <CaregiverVerifiedRoute>
                <EarningsPage />
              </CaregiverVerifiedRoute>
            }
          />
          <Route
            path="reviews"
            element={
              <CaregiverVerifiedRoute>
                <ReviewsPage />
              </CaregiverVerifiedRoute>
            }
          />
          <Route
            path="messages"
            element={
              <CaregiverVerifiedRoute>
                <CaregiverMessages />
              </CaregiverVerifiedRoute>
            }
          />
          <Route path="ambulances" element={<CaregiverAmbulancesPage />} />
          <Route path="profile" element={<CaregiverProfile />} />
        </Route>

        <Route
          path="/admin"
          element={
            <ProtectedRoute roles={['admin']}>
              <DashboardLayout nav={ADMIN_NAV} variant="admin" />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="dashboard" element={<AdminDashboard />} />
          <Route path="customers" element={<CustomersPage />} />
          <Route path="caregivers" element={<AdminCaregivers />} />
          <Route path="ambulances" element={<AdminAmbulancesPage />} />
          <Route path="nursing-students" element={<NursingStudentsPage />} />
          <Route path="hospitals" element={<HospitalsPage />} />
          <Route path="verifications" element={<VerificationsPage />} />
          <Route path="bookings" element={<AdminBookings />} />
          <Route path="payments" element={<AdminPayments />} />
          <Route path="commissions" element={<CommissionsPage />} />
          <Route path="payouts" element={<PayoutsPage />} />
          <Route path="invoices" element={<AdminInvoices />} />
          <Route path="pricing" element={<AdminPricingPage />} />
          <Route path="complaints" element={<AdminComplaints />} />
          <Route path="complaints/:id" element={<AdminComplaints />} />
          <Route path="sos-alerts" element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="fraud-alerts" element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="blacklist" element={<BlacklistPage />} />
          <Route path="ratings" element={<RatingsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>

        <Route
          path="/ambulance"
          element={
            <ProtectedRoute roles={['ambulance']}>
              <DashboardLayout nav={AMBULANCE_NAV} variant="ambulance" />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="/ambulance/dashboard" replace />} />
          <Route path="dashboard" element={<AmbulanceDashboardPage />} />
          <Route path="profile" element={<AmbulanceProfilePage />} />
        </Route>
      </Routes>
    </Suspense>
  )
}

export default AppRoutes
