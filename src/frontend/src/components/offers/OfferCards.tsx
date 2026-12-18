import { hasStarted, type CinemaEvent, type Offer } from '../../content/campaigns'
import { Icon, LinkButton } from '../ui'
import { CopyCode } from './CopyCode'

/** One code printed like a ticket: its lit sign above the perforation, discount, terms and code below. */
export function OfferCard({ offer, headingLevel = 3, detailed = false }: { offer: Offer; headingLevel?: 2 | 3; detailed?: boolean }) {
  const Heading = `h${headingLevel}` as const
  return (
    <article id={offer.id} className="group flex h-full flex-col drop-shadow-[0_10px_18px_rgb(0_0_0/0.28)]">
      <div className={`relative overflow-hidden rounded-t-panel bg-wall ${detailed ? 'h-48 lg:h-72' : 'h-44'}`}>
        <img
          src={offer.image}
          alt=""
          width={1080}
          height={640}
          loading="lazy"
          className="size-full object-cover object-[50%_66%] transition-transform duration-500 ease-(--ease-enter) motion-safe:group-hover:scale-105"
        />
      </div>
      <div className="ticket-stub flex flex-1 flex-col px-4.5 pb-4.5 pt-5">
        <p className="display-wide tabular text-step-2 font-extrabold tracking-tight">Giảm {offer.discount}</p>
        <Heading className="mt-0.5 text-step-1 font-bold">{offer.title}</Heading>
        <p className="mt-1 text-caption font-semibold text-sky">
          {offer.period}
          {!hasStarted(offer) && ' (sắp mở)'}
        </p>
        {detailed ? (
          <ul className="mt-3 mb-5 list-disc space-y-1 pl-5 text-dust marker:text-seat-line">
            {offer.conditions.map((condition) => <li key={condition}>{condition}</li>)}
          </ul>
        ) : (
          <p className="mt-2 mb-4 text-dust">{offer.summary}</p>
        )}
        <div className="mt-auto">
          <CopyCode code={offer.code} />
        </div>
      </div>
    </article>
  )
}

/** An evening at the cinema: the lit date above, the text on the dark floor below. */
export function EventCard({ event, headingLevel = 3, wide = false }: { event: CinemaEvent; headingLevel?: 2 | 3; wide?: boolean }) {
  const Heading = `h${headingLevel}` as const
  return (
    <article id={event.id} className="group relative isolate flex h-full min-h-120 items-end lg:min-h-96 overflow-hidden rounded-panel bg-wall">
      <picture>
        {wide && <source media="(min-width: 64rem)" srcSet={event.pictures.wide} />}
        <img
          src={event.pictures.tall}
          alt=""
          width={900}
          height={1300}
          loading="lazy"
          className="absolute inset-0 -z-20 size-full object-cover object-[50%_30%] transition-transform duration-700 ease-(--ease-enter) motion-safe:group-hover:scale-[1.03]"
        />
      </picture>
      <div aria-hidden="true" className={`absolute inset-0 -z-10 bg-linear-to-t from-house from-20% via-house/75 via-44% to-transparent to-62% ${wide ? 'lg:bg-linear-to-r lg:from-house/95 lg:from-10% lg:via-house/70 lg:via-35% lg:to-55%' : ''}`} />
      <div className="p-6 sm:p-7">
        <p className="font-semibold text-screen">{event.period}</p>
        <Heading className="display-wide mt-1.5 max-w-[14ch] text-step-3 font-extrabold">{event.title}</Heading>
        <p className="mt-2 max-w-[42ch] text-screen">{event.summary}</p>
        <LinkButton to={event.link.to} className="sweep mt-5">
          <Icon name="calendar" />
          {event.link.label}
        </LinkButton>
      </div>
    </article>
  )
}
