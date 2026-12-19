import { Link, useLocation } from 'react-router'
import { usePageTitle } from '../lib/pageTitle'

/*
 * Unknown URL (inside the root layout, so the header still works).
 * Uses the shipped Lumi oops illustration so 404 feels cohesive with the site.
 */
export default function NotFoundPage() {
  const { pathname } = useLocation()
  usePageTitle('Không tìm thấy trang')
  return (
    <section aria-labelledby="nf-h" className="mx-auto max-w-content px-4 py-16 sm:px-6 sm:py-24">
      <div className="grid items-center gap-10 md:grid-cols-[auto_minmax(0,1fr)] md:gap-14">
        <div className="flex justify-center md:justify-start">
          <img
            src="/art/lumi-oops.webp"
            alt=""
            width={220}
            height={220}
            decoding="async"
            className="size-40 select-none object-contain drop-shadow-[0_14px_30px_rgba(0,0,0,0.45)] sm:size-52"
          />
        </div>

        <div>
          <p className="tabular text-step-1 font-bold text-sky">404</p>
          <h1 id="nf-h" className="display-wide mt-2 text-step-4 font-extrabold sm:text-step-5">
            Không tìm thấy trang
          </h1>
          <p className="mt-4 max-w-prose text-pretty text-dust">
            Địa chỉ <span className="break-all text-screen">{pathname}</span> không có trên trang của rạp. Có thể đường
            dẫn bị gõ sai hoặc đã cũ.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4 sm:gap-5">
            <Link
              to="/movies"
              className="rounded-control bg-lamp px-5 py-3 font-semibold text-house transition-transform duration-150 ease-(--ease-enter) hover:brightness-105 active:scale-[.985]"
            >
              Xem phim đang chiếu
            </Link>
            <Link to="/offers" className="rounded-control border border-seat-line px-5 py-3 font-semibold text-screen transition-colors hover:border-lamp">
              Ưu đãi và sự kiện
            </Link>
            <Link to="/" className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
              Về trang chủ
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}
