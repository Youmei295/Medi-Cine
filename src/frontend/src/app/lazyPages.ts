import { lazy } from 'react'

// Home is the landing page and ships in the main bundle; every other screen
// loads its own chunk on first visit (Phase 5). RootLayout wraps the outlet in
// <Suspense> for that short wait. Kept apart from router.tsx so that file
// exports no components (Fast Refresh).
export const MovieListPage = lazy(() => import('../pages/MovieListPage'))
export const MovieDetailPage = lazy(() => import('../pages/MovieDetailPage'))
export const OffersPage = lazy(() => import('../pages/OffersPage'))
export const LoginPage = lazy(() => import('../pages/LoginPage'))
export const SeatSelectionPage = lazy(() => import('../pages/SeatSelectionPage'))
export const CheckoutPage = lazy(() => import('../pages/CheckoutPage'))
export const BookingPendingPage = lazy(() => import('../pages/BookingPendingPage'))
export const BookingHistoryPage = lazy(() => import('../pages/BookingHistoryPage'))
export const ProfilePage = lazy(() => import('../pages/ProfilePage'))
export const NotificationsPage = lazy(() => import('../pages/NotificationsPage'))
export const ETicketPage = lazy(() => import('../pages/ETicketPage'))
export const NotFoundPage = lazy(() => import('../pages/NotFoundPage'))
export const AdminLayout = lazy(() => import('./AdminLayout'))
export const ReportsPage = lazy(() => import('../pages/admin/ReportsPage'))
export const AdminNotFoundPage = lazy(() => import('../pages/admin/AdminNotFoundPage'))
export const DashboardPage = lazy(() => import('../pages/admin/DashboardPage'))
export const MovieManagementPage = lazy(() => import('../pages/admin/MovieManagementPage'))
export const PricingPage = lazy(() => import('../pages/admin/PricingPage'))
export const PromotionsPage = lazy(() => import('../pages/admin/PromotionsPage'))
export const RoomLayoutEditor = lazy(() => import('../pages/admin/RoomLayoutEditor'))
export const ShowtimeSchedulerPage = lazy(() => import('../pages/admin/ShowtimeSchedulerPage'))
export const CheckInPage = lazy(() => import('../pages/staff/CheckInPage'))
export const UiKitPreviewPage = lazy(() => import('../pages/UiKitPreviewPage'))
