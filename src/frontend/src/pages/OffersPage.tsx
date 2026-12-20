import { EventCard, OfferCard } from '../components/offers/OfferCards'
import { EmptyState, LinkButton } from '../components/ui'
import { currentEvents, currentOffers } from '../content/campaigns'
import { usePageTitle } from '../lib/pageTitle'

/** Offers and events (D37): each code with its full conditions. The server applies them at checkout (UC18). */
export default function OffersPage() {
  usePageTitle('Ưu đãi và sự kiện')
  const offers = currentOffers()
  const events = currentEvents()

  return (
    <div className="mx-auto w-full max-w-content px-4 py-12 sm:px-6 sm:py-16">
      <h1 className="display-wide text-step-4 font-extrabold sm:text-step-5">Ưu đãi và sự kiện</h1>
      <p className="mt-3 max-w-prose text-pretty text-dust">
        Chép mã rồi nhập ở bước xác nhận đặt vé. Hạn dùng tính theo lúc bạn đặt, không theo ngày xem phim.
      </p>

      {offers.length === 0 && events.length === 0 ? (
        <div className="mt-10">
          <EmptyState
            title="Hiện chưa có ưu đãi nào"
            description="Ưu đãi mới sẽ hiện ở đây khi rạp mở chương trình."
            action={<LinkButton to="/movies">Xem phim đang chiếu</LinkButton>}
          />
        </div>
      ) : (
        <>
          {offers.length > 0 && (
            <ul className="mt-10 grid gap-6 sm:grid-cols-2">
              {offers.map((offer) => (
                <li key={offer.id}>
                  <OfferCard offer={offer} headingLevel={2} detailed />
                </li>
              ))}
            </ul>
          )}
          {events.map((event) => (
            <div key={event.id} className="mt-12 h-[30rem]">
              <EventCard event={event} headingLevel={2} wide />
            </div>
          ))}
        </>
      )}
    </div>
  )
}
