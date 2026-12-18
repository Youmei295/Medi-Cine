import { createBrowserRouter } from 'react-router'
import RootLayout from './RootLayout'
import { adminRoutes } from './AdminRouter'
import HomePage from '../pages/HomePage'
import {
  BookingHistoryPage,
  BookingPendingPage,
  CheckoutPage,
  ETicketPage,
  LoginPage,
  MovieDetailPage,
  MovieListPage,
  NotificationsPage,
  NotFoundPage,
  OffersPage,
  ProfilePage,
  SeatSelectionPage,
  UiKitPreviewPage,
} from './lazyPages'

// One URL per screen. Customer routes sit under RootLayout; the Staff and Admin
// tree (guarded by RequireRole, shell in AdminLayout) lives in AdminRouter.tsx (SAD §4.2).
export const router = createBrowserRouter([
  {
    path: '/',
    element: <RootLayout />,
    children: [
      { index: true, element: <HomePage /> }, // 0 Home (UC01)
      { path: 'movies', element: <MovieListPage /> }, // 1 Catalogue (UC01)
      { path: 'movies/:movieId', element: <MovieDetailPage /> }, // 2 Details + showtimes (UC01)
      { path: 'offers', element: <OffersPage /> }, // Offers and events, codes applied in UC18
      { path: 'login', element: <LoginPage /> }, // 3 Login (UC06, UC02 alt 2.2.2.1)
      { path: 'showtimes/:showtimeId/seats', element: <SeatSelectionPage /> }, // 4 Seats (UC02)
      { path: 'checkout', element: <CheckoutPage /> }, // 5 Booking review (UC03)
      { path: 'bookings', element: <BookingHistoryPage /> }, // 7 Booking history (UC11)
      { path: 'profile', element: <ProfilePage /> }, // Account profile + password (UC06)
      { path: 'notifications', element: <NotificationsPage /> }, // Customer inbox (UC16)
      { path: 'notifications/:notificationId', element: <NotificationsPage /> },
      { path: 'bookings/:bookingId', element: <BookingPendingPage /> }, // 5b PENDING booking (UC03)
      { path: 'bookings/:bookingId/tickets', element: <ETicketPage /> }, // 6 E-Tickets by booking (UC05)
      { path: 'tickets/:ticketId', element: <ETicketPage /> }, // 6b Single E-Ticket (UC05)
      ...(import.meta.env.DEV ? [{ path: 'dev/ui-kit', element: <UiKitPreviewPage /> }] : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  ...adminRoutes, // /staff/* and /admin/*: AdminRouter.tsx
])
