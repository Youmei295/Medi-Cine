// Types mirrored from docs/api/openapi.yaml (status: PROPOSED).
// Only the schemas needed by UC01 (browse), UC02 (seats), UC03 (booking),
// UC05 (e-ticket), UC06 (login), UC07 (admin movies), UC08 (admin rooms &
// seat layout), UC09 (admin showtimes & cancellation), UC10 (pricing), UC12 (staff
// admission), UC17 (AI assistant) and UC19 (manual ticket lookup) are copied
// here. Keep field names identical to the contract.

export type Id = string
/** RFC 3339 date-time, UTC with the Z suffix in responses. */
export type Timestamp = string
/** Integer VND amount (D6). One unit = one Vietnamese dong. */
export type Money = number

// ---- Enums (API names; SAD names are mapped in CLAUDE.md "Enums") ----
export type Role = 'CUSTOMER' | 'STAFF' | 'ADMIN'
export type MovieStatus = 'NOW_SHOWING' | 'COMING_SOON' | 'INACTIVE'
export type ScreenFormat = '2D' | '3D' | 'IMAX'
export type SeatType = 'REGULAR' | 'VIP' | 'SWEETBOX'
export type SeatState = 'AVAILABLE' | 'HELD' | 'SOLD'
export type SeatOperationalStatus = 'ACTIVE' | 'OUT_OF_SERVICE'
export type RoomOperationalStatus = 'DRAFT' | 'ACTIVE' | 'MAINTENANCE'
export type PricingCategory = 'WEEKDAY' | 'WEEKEND' | 'EARLY'
export type ShowtimeStatus = 'DRAFT' | 'ACTIVE' | 'CANCELLED' | 'COMPLETED'
export type HoldStatus = 'ACTIVE' | 'RELEASED' | 'EXPIRED' | 'CONSUMED'
export type BookingStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'EXPIRED'
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'EXPIRED'
export type DiscountType = 'FIXED_AMOUNT' | 'PERCENTAGE'
export type TicketStatus = 'UNUSED' | 'USED' | 'CANCELLED'
export type AdmissionPreviewResult = 'VALID' | 'USED' | 'INVALID'
export type AdmissionReason =
  | 'NONE'
  | 'NOT_FOUND'
  | 'UNPAID'
  | 'WRONG_SHOWTIME'
  | 'SHOWTIME_CANCELLED'
  | 'OUTSIDE_WINDOW'
  | 'TICKET_CANCELLED'
  | 'ALREADY_USED'

// ---- Identity (UC06) ----
export interface User {
  id: Id
  displayName: string
  email: string
  role: Role
  active: boolean
}

export interface Session {
  accessToken: string
  tokenType: 'Bearer'
  expiresAt: Timestamp
  user: User
}

export interface SessionInfo {
  expiresAt: Timestamp
  user: User
}

export interface Capabilities {
  aiEnabled: boolean
  pushEnabled: boolean
  holdTtlSeconds: number
  maxSeatsPerHold: number
  admissionPolicyConfigured: boolean
  ageRatings: string[]
}

export interface CursorPage<T> {
  items: T[]
  nextCursor: string | null
}

// ---- Catalogue (UC01, UC07) ----
export interface Movie {
  id: Id
  version: number
  averageRating: number | null
  reviewCount: number
  releaseDate?: string | null
  title: string
  genres: string[]
  /** Null while the length of a coming-soon movie is not announced. */
  durationMinutes: number | null
  supportedFormats: ScreenFormat[]
  posterUrl: string | null
  backdropUrl?: string | null
  trailerUrl: string | null
  /** Vietnamese rating label, e.g. P, K, T13, T16, T18. */
  ageRating: string
  status: MovieStatus
  titleReviewRequired?: boolean
}

export interface MovieInput {
  title: string
  synopsis?: string | null
  directors?: string[]
  cast?: string[]
  genres: string[]
  /** Null while the length of a coming-soon movie is not announced. */
  durationMinutes: number | null
  supportedFormats: ScreenFormat[]
  posterUrl: string | null
  backdropUrl?: string | null
  trailerUrl: string | null
  ageRating: string
  status: MovieStatus
}

export interface MovieUpdate {
  expectedVersion: number
  title?: string
  synopsis?: string | null
  directors?: string[]
  cast?: string[]
  genres?: string[]
  durationMinutes?: number | null
  supportedFormats?: ScreenFormat[]
  posterUrl?: string | null
  backdropUrl?: string | null
  trailerUrl?: string | null
  ageRating?: string
  status?: MovieStatus
}

export interface MovieDetails extends Movie {
  synopsis?: string | null
  directors?: string[]
  cast?: string[]
}

export interface Showtime {
  id: Id
  version: number
  movieId: Id
  /** Included by the staff showtime listing. */
  movieTitle?: string
  roomId: Id
  /** Older API deployments can omit the room name. */
  roomName?: string
  startsAt: Timestamp
  endsAt: Timestamp
  cleaningMinutes: number
  occupiedUntil: Timestamp
  format: ScreenFormat
  layoutVersion: number
  pricingCategory: PricingCategory
  status: ShowtimeStatus
  cancellationStatus: 'NONE' | 'PROCESSING' | 'COMPLETED'
  /** Free seats when the public list answered; a display hint, the seat map decides. */
  availableSeats?: number
}

export interface ShowtimeInput {
  movieId: Id
  roomId: Id
  startsAt: Timestamp
  pricingCategory: PricingCategory
  status: 'DRAFT' | 'ACTIVE'
}

export interface ShowtimeUpdate {
  expectedVersion: number
  movieId?: Id
  roomId?: Id
  startsAt?: Timestamp
  pricingCategory?: PricingCategory
  status?: 'ACTIVE'
}

export interface CancellationImpact {
  showtimeId: Id
  version: number
  affectedBookings: number
  heldSeats: number
  soldTickets: number
  impactToken: string
  expiresAt: Timestamp
}

export interface CancelShowtimeInput {
  expectedVersion: number
  impactToken: string
  confirm: true
  reason: string
}

export interface Room {
  id: Id
  name: string
  format: ScreenFormat
  rows: number
  columns: number
  operationalStatus?: RoomOperationalStatus
}

// ---- Reviews (UC14) ----
/** Public review: only the display name of the author (listMovieReviews, submitMovieReview). */
export interface Review {
  id: Id
  movieId: Id
  displayName: string
  /** Integer 1–5 (Q-06). */
  rating: number
  /** Empty string when the author wrote no text. */
  text: string
  createdAt: Timestamp
}

export interface ReviewInput {
  rating: number
  text?: string
}

export type ReviewEligibilityReason = 'ELIGIBLE' | 'NO_USED_TICKET' | 'ALREADY_REVIEWED'

export interface ReviewEligibility {
  eligible: boolean
  reason: ReviewEligibilityReason
}

// ---- Customer Notifications (UC16) ----
export type NotificationType =
  | 'BOOKING_CONFIRMED'
  | 'PAYMENT_UPDATE'
  | 'E_TICKET'
  | 'SHOWTIME_REMINDER'
  | 'PROMOTION'
  | 'SHOWTIME_CANCELLED'

export interface Notification {
  id: Id
  type: NotificationType
  title: string
  summary: string
  details: string
  createdAt: Timestamp
  readAt: Timestamp | null
  relatedType: 'BOOKING' | 'TICKET' | 'MOVIE' | 'SHOWTIME' | 'PROMOTION'
  relatedId: Id
  currentBookingStatus: BookingStatus | null
  currentTicketStatus: TicketStatus | null
  currentShowtimeStatus: Exclude<ShowtimeStatus, 'DRAFT'> | null
}

export interface NotificationPage extends CursorPage<Notification> {
  /** Older backends may omit this owner-wide total. */
  unreadCount?: number
}

// ---- Customer Push Subscriptions (UC20) ----
export interface PushSubscriptionInput {
  deviceId: Id
  endpoint: string
  p256dh: string
  auth: string
}

export interface PushSubscriptionRecord {
  id: Id
  deviceId: Id
  active: boolean
  createdAt: Timestamp
}

// ---- Admin Rooms & Layout (UC08) ----
export interface SeatConfig {
  id: Id
  /** 1-based; row 1 is nearest the screen. */
  row: number
  /** 1-based column coordinate, left to right facing the screen. */
  number: number
  label: string
  type: SeatType
  operationalStatus: SeatOperationalStatus
}

export interface AdminRoom {
  id: Id
  version: number
  name: string
  format: ScreenFormat
  rows: number
  columns: number
  operationalStatus: RoomOperationalStatus
  hasActiveShowtimes: boolean
  seats: SeatConfig[]
}

export interface RoomInput {
  name: string
  format: ScreenFormat
  rows: number
  columns: number
}

export interface RoomUpdate {
  expectedVersion: number
  name?: string
  format?: ScreenFormat
  operationalStatus?: RoomOperationalStatus
}

export interface LayoutInput {
  expectedVersion: number
  rows: number
  columns: number
  seats: SeatConfig[]
}

// ---- Seat map and hold (UC02) ----
export interface SeatView {
  seatId: Id
  /** 1-based; row 1 is nearest the screen. */
  row: number
  /** 1-based column coordinate, left to right facing the screen. */
  number: number
  /** Display label only; never parse it as coordinates. */
  label: string
  type: SeatType
  operationalStatus: SeatOperationalStatus
  /** null when the seat is OUT_OF_SERVICE. */
  state: SeatState | null
  price: Money | null
}

export interface SeatMap {
  showtimeId: Id
  layoutVersion: number
  rows: number
  columns: number
  screenPosition: 'FRONT_ROW_1'
  streamEpoch: Id
  version: number
  serverTime: Timestamp
  currency: 'VND'
  /** Grid positions absent from this list are gaps or aisles. */
  seats: SeatView[]
}

export interface Hold {
  id: Id
  showtimeId: Id
  seatIds: Id[]
  status: HoldStatus
  serverTime: Timestamp
  expiresAt: Timestamp
  remainingSeconds: number
  bookingId: Id | null
}

// ---- Pricing, quote and booking (UC03, UC10, UC18) ----
export interface PriceRule {
  id: Id
  version: number
  seatType: SeatType
  category: PricingCategory
  amount: Money
  currency: 'VND'
}

export type PriceRuleInput = Pick<PriceRule, 'seatType' | 'category' | 'amount' | 'currency'>

export interface PriceRuleUpdate {
  expectedVersion: number
  amount: Money
}

export interface PromotionConditions {
  minimumSubtotal: Money
  movieIds: Id[]
  showtimeIds: Id[]
  seatTypes: SeatType[]
}

export interface Promotion {
  id: Id
  version: number
  code: string
  name: string
  startsAt: Timestamp
  endsAt: Timestamp
  active: boolean
  conditions: PromotionConditions
  discountType: DiscountType
  /** VND for FIXED_AMOUNT; basis points (1–10000) for PERCENTAGE. */
  value: number
  maxDiscount: Money | null
}

export interface PriceLine {
  seatId: Id
  seatLabel: string
  seatType: SeatType
  unitPrice: Money
  discount: Money
  payable: Money
}

export interface Quote {
  id: Id
  holdId: Id
  showtimeId: Id
  movieId: Id
  movieTitle: string
  roomId: Id
  roomName: string
  startsAt: Timestamp
  items: PriceLine[]
  subtotal: Money
  discount: Money
  total: Money
  currency: 'VND'
  promotionCode: string | null
  pricingVersion: number
  promotionVersion: number | null
  serverTime: Timestamp
  expiresAt: Timestamp
  remainingSeconds: number
}

export interface BookingQuoteSnapshot extends Partial<Quote> {
  subtotal: Money
  discount: Money
  total: Money
  seatLabel?: string
}

export interface Payment {
  id: Id
  bookingId: Id
  status: PaymentStatus
  providerOutcome: 'UNKNOWN' | 'SUCCESS' | 'FAILED'
  verificationStatus: 'UNVERIFIED' | 'VERIFIED' | 'CONFLICT'
  sessionStatus: 'CREATING' | 'READY' | 'UNAVAILABLE'
  checkoutUrl: string | null
  amount: Money
  currency: 'VND'
  serverTime: Timestamp
  expiresAt: Timestamp
  reconciliationStatus: 'NONE' | 'REQUIRED' | 'IN_PROGRESS' | 'RESOLVED'
  resolutionReason: string | null
  refundStatus: 'NONE' | 'AWAITING_APPROVAL' | 'PENDING' | 'REFUNDED' | 'FAILED'
  refundedAmount: Money
}

export interface Booking {
  id: Id
  holdId: Id
  status: BookingStatus
  paymentStatus: PaymentStatus | null
  paymentId: Id | null
  quoteSnapshot: BookingQuoteSnapshot
  paymentProviderOutcome?: string | null
  createdAt: Timestamp
  serverTime: Timestamp
  expiresAt: Timestamp
  remainingSeconds: number
  failureReason: string | null
  ticketIssuanceStatus: 'NOT_REQUESTED' | 'PENDING' | 'READY' | 'RETRYING'
  resolutionStatus: 'NONE' | 'REQUIRED' | 'IN_PROGRESS' | 'RESOLVED'
  showtimeStatus: ShowtimeStatus
}

// ---- E-Tickets (UC05) ----
export interface Ticket {
  id: Id
  bookingId: Id
  movieId: Id
  movieTitle: string
  roomId: Id
  roomName: string
  showtimeId: Id
  startsAt: Timestamp
  seatId: Id
  seatLabel: string
  status: TicketStatus
  qrText: string
  qrImageUrl: string
  usedAt: Timestamp | null
}

export interface TicketPending {
  bookingId: Id
  bookingStatus: 'SUCCESS'
  ticketIssuanceStatus: 'PENDING' | 'RETRYING'
  retryAfterSeconds: number
}

export interface TicketPage {
  items: Ticket[]
  nextCursor: string | null
}

// ---- Staff Admission & Ticket Lookup (UC12, UC19) ----
export interface TicketLookup {
  ticketId: Id
  movieTitle: string
  roomName: string
  showtimeId: Id
  startsAt: Timestamp
  seatLabel: string
  status: TicketStatus
}

export interface TicketLookupInput {
  ticketIdentifier: string
}

export interface AdmissionInput {
  showtimeId: Id
  ticketIdentifier: string
}

export interface AdmissionConfirmInput {
  attemptId: Id
  showtimeId: Id
  ticketIdentifier: string
}

export interface AdmissionPreview {
  result: AdmissionPreviewResult
  reason: AdmissionReason
  ticket: TicketLookup | null
  serverTime: Timestamp
  usedAt: Timestamp | null
}

export interface Admission {
  id: Id
  attemptId: Id
  ticketId: Id
  showtimeId: Id
  status: 'RECORDED'
  recordedAt: Timestamp
  staffId: Id
}

// ---- AI Assistant (UC17) ----
export interface AssistantInput {
  query: string
}

export interface AssistantRecommendation {
  movieId: Id
  showtimeId: Id | null
  reason: string
}

export interface AssistantAnswer {
  message: string
  recommendations: AssistantRecommendation[]
  asOf: Timestamp
  fallbackPath: '/movies'
}

// ---- Dashboard and reports (UC13) ----
// Showtime-cohort metrics: a showtime counts when its startsAt is in [from, to).
export type ReportGroupBy = 'DAY' | 'MOVIE' | 'ROOM' | 'SHOWTIME'

export interface ReportMetrics {
  revenue: Money
  ticketsSold: number
  soldSeats: number
  admissions: number
  capacity: number
  occupancyPercent: number
  admissionPercent: number
  collectedAmount: Money
  refundedAmount: Money
  pendingAmount: Money
  /** Overlaps collectedAmount until resolved: never add the two. */
  pendingRefundAmount: Money
}

export interface ReportRow extends ReportMetrics {
  /** DAY: Vietnam date "YYYY-MM-DD"; MOVIE / ROOM / SHOWTIME: the entity id. */
  groupId: string
}

export interface Report extends ReportMetrics {
  from: Timestamp
  to: Timestamp
  groupBy: ReportGroupBy
  currency: 'VND'
  asOf: Timestamp
  activeShowtimes: number
  rows: ReportRow[]
}

// ---- Errors ----
export interface ApiError {
  code: string
  message: string
  details: { field: string; reason: string }[]
  requestId: Id
  context?: {
    conflictingSeatIds?: Id[]
    currentVersion?: number
    currentQuote?: Quote
    bookingStatus?: BookingStatus
    paymentStatus?: PaymentStatus
    paymentId?: Id
    retryAfterSeconds?: number
    conflictingShowtimeIds?: Id[]
    reason?: string
  }
}
