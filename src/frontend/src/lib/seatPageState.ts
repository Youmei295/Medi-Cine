/**
 * Router state the checkout page sends when it returns the customer to seat
 * selection without a booking (UCS 3.2.2.2): why they are back, and which seats
 * were returned. The seat page shows it once.
 */
export type SeatPageState = { seatNotice: { kind: 'released' | 'expired'; seats: string[] } }
