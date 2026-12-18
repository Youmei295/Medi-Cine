/**
 * Offers and events of December 2026 (D37), written by the team and shown in four places:
 * the Home hero, the pop-up, the Home section and /offers. One list, so they never differ.
 *
 * Every code is a real promotion in the database (sql/seed/009_december_offers.sql) and only
 * the server decides whether it applies and how much it takes off (D4). The wording states
 * exactly what the server checks: booking time, whole order, seat type. No usage limit is
 * promised, because none is enforced.
 */
/**
 * The Christmas pair (NOEL26 and 24 December) share one set: a snowy stage with a bulb-lit sign. `wide` has the sign
 * on the right (hero, /offers), `tall` in the upper third (phones, event card), `thumb` fills a small poster.
 */
interface Pictures {
  wide: string
  tall: string
  thumb: string
}
const pictures = (name: string): Pictures => ({
  wide: `/art/kv-${name}-wide.webp`,
  tall: `/art/kv-${name}-tall.webp`,
  thumb: `/art/kv-${name}-thumb.webp`,
})

export interface Campaign {
  id: string
  title: string
  /** The time it is valid, in words. */
  period: string
  summary: string
  /** Valid from (inclusive) to (exclusive), as real instants. */
  startsAt: string
  endsAt: string
}

export interface Offer extends Campaign {
  code: string
  /** What comes off, printed large on the ticket: "10%", "30.000 ₫". */
  discount: string
  /** Photograph above the ticket's perforation; also the hero's picture when there are no `pictures`. */
  image: string
  pictures?: Pictures
  conditions: string[]
  /** Picture of the pop-up and the line that follows its discount; only offers that have one are announced. */
  popup?: { line: string; image: string }
}

export interface CinemaEvent extends Campaign {
  pictures: Pictures
  link: { to: string; label: string }
}

const ONE_CODE = 'Mỗi đơn dùng một mã. Nhập mã ở bước xác nhận đặt vé.'

const OFFERS: Offer[] = [
  {
    id: 'noel26',
    code: 'NOEL26',
    discount: '10%',
    title: 'Vé Giáng sinh',
    period: 'Đặt vé từ 20/12 đến hết 25/12',
    summary: 'Giảm 10% cả đơn, tối đa 50.000 ₫.',
    conditions: ['Áp dụng cho mọi phim, mọi loại ghế.', 'Giảm tối đa 50.000 ₫ mỗi đơn.', ONE_CODE],
    startsAt: '2026-12-20T00:00:00+07:00',
    endsAt: '2026-12-26T00:00:00+07:00',
    image: '/art/offer-noel26.webp',
    pictures: pictures('noel'),
    popup: { line: 'vé Giáng sinh', image: '/art/kv-noel-popup.webp' },
  },
  {
    id: 'ghedoi',
    code: 'GHEDOI',
    discount: '30.000 ₫',
    title: 'Đơn chỉ gồm ghế đôi',
    period: 'Đặt vé đến hết 31/12',
    summary: 'Dành cho đơn mà mọi ghế đều là ghế đôi.',
    conditions: ['Mọi ghế trong đơn phải là ghế đôi.', 'Có thêm ghế thường hoặc ghế VIP thì mã không áp dụng.', ONE_CODE],
    startsAt: '2026-12-18T00:00:00+07:00',
    endsAt: '2027-01-01T00:00:00+07:00',
    image: '/art/offer-ghedoi.webp',
  },
  {
    id: 'canha4',
    code: 'CANHA4',
    discount: '40.000 ₫',
    title: 'Đi cả nhà',
    period: 'Đặt vé đến hết 03/01',
    summary: 'Cho đơn từ 320.000 ₫, vừa bốn ghế thường ngày trong tuần.',
    conditions: ['Tổng tiền vé trước khi giảm từ 320.000 ₫.', 'Áp dụng cho mọi phim, mọi loại ghế.', ONE_CODE],
    startsAt: '2026-12-18T00:00:00+07:00',
    endsAt: '2027-01-04T00:00:00+07:00',
    image: '/art/offer-canha4.webp',
  },
  {
    id: 'chao2027',
    code: 'CHAO2027',
    discount: '27.000 ₫',
    title: 'Chào năm mới',
    period: 'Đặt vé từ 31/12 đến hết 03/01',
    summary: 'Cho đơn từ 160.000 ₫.',
    conditions: ['Tổng tiền vé trước khi giảm từ 160.000 ₫.', 'Áp dụng cho mọi phim, mọi loại ghế.', ONE_CODE],
    startsAt: '2026-12-31T00:00:00+07:00',
    endsAt: '2027-01-04T00:00:00+07:00',
    image: '/art/offer-chao2027.webp',
    popup: { line: 'chào năm mới', image: '/art/popup-chao2027.webp' },
  },
]

const EVENTS: CinemaEvent[] = [
  {
    id: 'dem-giang-sinh',
    title: 'Đêm Giáng sinh ở MEDI-CINE',
    period: 'Thứ Năm 24/12, từ 18:00',
    summary: 'Chụp ảnh cùng ông già Noel ở sảnh, nhận quà cho bé tới 12 tuổi và xem các suất chiếu muộn.',
    startsAt: '2026-12-24T18:00:00+07:00',
    endsAt: '2026-12-25T00:00:00+07:00',
    pictures: pictures('event'),
    link: { to: '/movies?date=2026-12-24&time=evening', label: 'Xem lịch đêm 24/12' },
  },
]

const notOver = (now: number) => (campaign: Campaign) => now < Date.parse(campaign.endsAt)

/** Offers and events that are running or still to come; a finished one disappears by itself. */
export const currentOffers = (now = Date.now()): Offer[] => OFFERS.filter(notOver(now))
export const currentEvents = (now = Date.now()): CinemaEvent[] => EVENTS.filter(notOver(now))
export const hasStarted = (campaign: Campaign, now = Date.now()): boolean => now >= Date.parse(campaign.startsAt)

/** Days before its start that an offer may already be announced in the pop-up. */
const ANNOUNCE_DAYS = 3
/** The offer to announce when Home opens, if any. */
export const popupOffer = (now = Date.now()): Offer | undefined =>
  currentOffers(now).find((offer) => offer.popup && hasStarted(offer, now + ANNOUNCE_DAYS * 86_400_000))
