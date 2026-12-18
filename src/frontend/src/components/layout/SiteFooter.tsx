import { Link } from 'react-router'
import { Icon, Logo } from '../ui'
import { useSession } from '../../lib/session'
import { SITE_LINKS } from './navLinks'

const REPOSITORY = 'https://github.com/Youmei295/Medi-Cine'

const TEAM = [
  { name: 'Trần Tấn Phát', id: '24120118', github: 'Youmei295' },
  { name: 'Huỳnh Vĩnh An', id: '24120162', github: 'huynhan2807' },
  { name: 'Vân Hoàng Nhật', id: '24120209', github: 'Zed-28-01' },
  { name: 'Lê Hoàng Nam', id: '24120385', github: 'lhnam06' },
  { name: 'Nguyễn Hoàng Nam', id: '24120097', github: 'eldye24' },
]

/** Pictures that are not the team's own; their licences ask for the author's name and a link. */
const CREDITS = [
  { what: 'Ánh đèn ở trang chủ', by: 'Susanne Nilsson', licence: 'CC BY-SA 2.0', url: 'https://commons.wikimedia.org/wiki/File:Christmas_bokeh_(23448153092).jpg' },
  { what: 'Tiếng chuông xe trượt tuyết', by: 'The Midnite Wolf', licence: 'CC0', url: 'https://commons.wikimedia.org/wiki/File:Sleigh_bells.wav' },
  { what: 'Ảnh thẻ ưu đãi', by: 'nhiều tác giả', licence: 'Pexels', url: 'https://www.pexels.com/license/' },
  { what: 'Cây thông 3D', by: 'Poly Haven', licence: 'CC0', url: 'https://polyhaven.com/license' },
  { what: 'Phòng chiếu ở mục dịch vụ', by: 'Razgrad', licence: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:RZ_Century_Cinema_lobby_2019-09.jpg' },
  { what: 'Ghế đôi ở mục dịch vụ', by: 'GSC Furniture', licence: 'bài trên Tinh tế', url: 'https://tinhte.vn/thread/ghe-doi-rap-chieu-phim-cgv-lotte-beta-duoc-yeu-thich-nhat.3958610/' },
  { what: 'Máy bắp rang', by: 'MatthewHoobin', licence: 'CC BY-SA 4.0', url: 'https://commons.wikimedia.org/wiki/File:Popcorn_machine_inside_Sun-Ray_Cinema_in_Tampa,_Florida,_US,_on_24_August_2026.jpg' },
  { what: 'Dải Ngân Hà', by: 'ESO/S. Brunier', licence: 'CC BY 4.0', url: 'https://www.eso.org/public/images/eso0932a/' },
  { what: 'Tinh vân ở menu', by: 'NASA, ESA, CSA, STScI', licence: 'CC BY 4.0', url: 'https://esawebb.org/images/weic2205a/' },
]

const HEADING = 'mb-3 font-semibold'
const LINK = 'inline-flex min-h-11 items-center text-dust underline-offset-4 hover:text-screen hover:underline sm:min-h-9'

/** Site footer (D37): who made the project, where to go, and the picture credits. */
export function SiteFooter() {
  const { session } = useSession()
  const customer = !session || session.user.role === 'CUSTOMER'

  return (
    <footer className="relative mt-auto border-t border-aisle bg-house/90 text-step-0">
      <div className="mx-auto grid max-w-content gap-x-12 gap-y-10 px-4 pb-10 pt-14 sm:grid-cols-2 sm:px-6 lg:grid-cols-[1.3fr_1.4fr_.8fr_.7fr]">
        <section aria-label="Giới thiệu" className="sm:col-span-2 lg:col-span-1">
          <Link to="/" className="display-wide inline-flex py-2 text-step-1 font-extrabold tracking-tight">
            <Logo markClassName="h-9" />
          </Link>
          <p className="mt-3 max-w-[34ch] text-dust">Nền tảng quản lý rạp và đặt vé xem phim trực tuyến.</p>
          <dl className="mt-5 space-y-3">
            <div>
              <dt className="text-caption text-dust">Môn học</dt>
              <dd>Nhập môn Công nghệ phần mềm, CQ2024/4</dd>
            </div>
            <div>
              <dt className="text-caption text-dust">Trường</dt>
              <dd>Trường Đại học Khoa học Tự nhiên, <span className="whitespace-nowrap">ĐHQG-HCM</span></dd>
            </div>
          </dl>
          <a
            href={REPOSITORY}
            target="_blank"
            rel="noreferrer"
            className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-control border border-seat-line px-4 font-semibold transition-colors duration-150 hover:border-lamp"
          >
            <Icon name="github" />
            Mã nguồn trên GitHub
          </a>
        </section>

        <section aria-labelledby="footer-team" className="sm:col-span-2 lg:col-span-1">
          <h2 id="footer-team" className={HEADING}>Nhóm 04</h2>
          <ul>
            {TEAM.map((member) => (
              <li key={member.id} className="flex items-center justify-between gap-3 border-b border-aisle py-1.5">
                <span>
                  <span className="block font-medium">{member.name}</span>
                  <span className="tabular block text-caption text-dust">{member.id}</span>
                </span>
                <a
                  href={`https://github.com/${member.github}`}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`GitHub của ${member.name}: ${member.github}`}
                  className="inline-flex min-h-11 items-center gap-1.5 text-caption text-sky underline-offset-4 hover:underline"
                >
                  <Icon name="github" className="size-4" />
                  {member.github}
                </a>
              </li>
            ))}
          </ul>
        </section>

        <nav aria-labelledby="footer-explore">
          <h2 id="footer-explore" className={HEADING}>Khám phá</h2>
          <ul>
            {SITE_LINKS.map((item) => (
              <li key={item.to}>
                <Link to={item.to} className={LINK}>{item.label}</Link>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-labelledby="footer-account">
          <h2 id="footer-account" className={HEADING}>Tài khoản</h2>
          <ul>
            {!session && <li><Link to="/login" className={LINK}>Đăng nhập, đăng ký</Link></li>}
            {customer && <li><Link to="/bookings" className={LINK}>Lịch sử đặt vé</Link></li>}
            {customer && <li><Link to="/notifications" className={LINK}>Hộp thông báo</Link></li>}
            {session?.user.role === 'CUSTOMER' && <li><Link to="/profile" className={LINK}>Hồ sơ cá nhân</Link></li>}
            {session && !customer && <li><Link to="/staff/check-in" className={LINK}>Khu vực nhân viên</Link></li>}
          </ul>
        </nav>
      </div>

      <div className="mx-auto max-w-content border-t border-aisle px-4 pb-24 pt-4 text-caption text-dust sm:px-6 sm:pb-8">
        <p>Đồ án môn học, không kinh doanh. Tên phim, áp phích và hình ảnh phim thuộc về nhà phát hành.</p>
        <details className="mt-1">
          <summary className="inline-flex min-h-11 cursor-pointer items-center underline decoration-seat-line underline-offset-4 hover:text-screen sm:min-h-8">
            Nguồn ảnh và âm thanh trang trí
          </summary>
          <ul className="space-y-1 pb-2">
            {CREDITS.map((credit) => (
              <li key={credit.what}>
                {credit.what}: {credit.by},{' '}
                <a href={credit.url} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-screen">
                  {credit.licence}
                </a>
                , đã cắt và chỉnh.
              </li>
            ))}
          </ul>
        </details>
      </div>
    </footer>
  )
}
