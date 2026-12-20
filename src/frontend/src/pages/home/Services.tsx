import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link } from 'react-router'
import { SERVICES, type Service } from '../../content/services'
import { useMediaQuery } from '../../hooks/useMediaQuery'

/** Room for a list beside a picture, and nobody asked for less motion. */
const ROOMY = '(min-width: 64rem) and (min-height: 38rem) and (prefers-reduced-motion: no-preference)'
const HEADING = 'display-wide heading-rule text-step-3 font-bold sm:text-step-4'

/**
 * Services at the cinema (D37). On a roomy screen the section holds still while the page scrolls
 * on and the list walks through its items, the next picture wiping in over the last. Everywhere
 * else, and with reduced motion, it is four pictures with their text, all visible at once.
 */
export function Services() {
  return useMediaQuery(ROOMY) ? <Walkthrough /> : <Gallery />
}

function Gallery() {
  return (
    <section id="dich-vu" aria-labelledby="services-h" className="scroll-mt-(--header-h)">
      <h2 id="services-h" className={HEADING}>Dịch vụ tại rạp</h2>
      <ul className="mt-6 grid gap-x-6 gap-y-10 sm:grid-cols-2">
        {SERVICES.map((service) => (
          <li key={service.id} id={service.id} className="scroll-mt-[calc(var(--header-h)+1rem)]">
            <img src={service.image} alt="" width={1400} height={1000} loading="lazy" className="aspect-[7/5] w-full rounded-panel bg-wall object-cover" />
            <h3 className="mt-4 text-step-1 font-bold">{service.title}</h3>
            <p className="mt-1 max-w-prose text-dust">{service.text}</p>
            <ServiceLink service={service} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function Walkthrough() {
  const sectionRef = useRef<HTMLElement>(null)
  const stillRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const [active, setActive] = useState(0)

  useEffect(() => {
    let frame = 0
    const read = () => {
      frame = 0
      const section = sectionRef.current?.getBoundingClientRect()
      const still = stillRef.current?.getBoundingClientRect()
      if (!section || !still) return
      // How far the still part has travelled down the tall section, in services.
      const way = Math.min(0.999, Math.max(0, (still.top - section.top) / (section.height - still.height))) * SERVICES.length
      const current = Math.floor(way)
      setActive(current)
      // The bars follow every scrolled pixel, so they are written straight to the page.
      Array.from(listRef.current?.children ?? []).forEach((item, i) =>
        (item as HTMLElement).style.setProperty('--done', String(i < current ? 1 : i === current ? Math.max(0.04, way - current) : 0)))
    }
    const ask = () => {
      frame ||= requestAnimationFrame(read)
    }
    read()
    window.addEventListener('scroll', ask, { passive: true })
    window.addEventListener('resize', ask)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', ask)
      window.removeEventListener('resize', ask)
    }
  }, [])

  return (
    <section ref={sectionRef} id="dich-vu" aria-labelledby="services-h" className="relative h-[330svh] scroll-mt-(--header-h)">
      {/* Where the page must stand for each service: these are what /#bap-nuoc and the list scroll to. */}
      {SERVICES.map((service, i) => (
        <span key={service.id} id={service.id} aria-hidden="true" className="service-stop" style={{ '--at': (i + 0.4) / SERVICES.length } as CSSProperties} />
      ))}
      <div ref={stillRef} className="sticky top-(--header-h) grid h-[calc(100svh-var(--header-h))] grid-cols-[5fr_7fr] items-center gap-16">
        <div>
          <h2 id="services-h" className={HEADING}>Dịch vụ tại rạp</h2>
          <ol ref={listRef} className="mt-6">
            {SERVICES.map((service, i) => (
              <li key={service.id} className={`service-step ${i === active ? 'text-screen' : 'text-dust'}`}>
                <h3>
                  <button
                    type="button"
                    aria-expanded={i === active}
                    aria-controls={`${service.id}-text`}
                    onClick={() => document.getElementById(service.id)?.scrollIntoView({ behavior: 'smooth' })}
                    className="display-wide w-full py-3 text-left text-step-2 font-bold transition-colors duration-500 hover:text-screen"
                  >
                    {service.title}
                  </button>
                </h3>
                <div id={`${service.id}-text`} inert={i !== active} className={`service-text ${i === active ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
                  <div className="overflow-hidden">
                    <p className="max-w-[42ch]">{service.text}</p>
                    <ServiceLink service={service} />
                    <div className="h-3" />
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </div>
        <div aria-hidden="true" className="relative aspect-[7/5] max-h-full overflow-hidden rounded-panel bg-wall">
          {SERVICES.map((service, i) => (
            <div key={service.id} className="service-picture" data-on={i <= active || undefined}>
              <img src={service.image} alt="" width={1400} height={1000} loading="lazy" className="size-full object-cover" />
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function ServiceLink({ service }: { service: Service }) {
  if (!service.link) return null
  return (
    <Link to={service.link.to} className="mt-2 inline-flex min-h-11 items-center text-screen underline decoration-lamp underline-offset-4">
      {service.link.label}
    </Link>
  )
}
