/** Public sections of the site, shared by the side menu and the footer so the two never differ. */
export interface SiteLink {
  to: string
  label: string
}

export const SITE_LINKS: SiteLink[] = [
  { to: '/movies', label: 'Phim đang chiếu' },
  { to: '/movies?status=coming-soon', label: 'Phim sắp chiếu' },
  { to: '/offers', label: 'Ưu đãi và sự kiện' },
]
