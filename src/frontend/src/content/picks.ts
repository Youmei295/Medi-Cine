import type { MovieDetails } from '../types/api'

/**
 * Films the team recommends this month, best first (D37). It is an opinion and says so on the
 * page: the system has no public sales or view count, so none may be implied (brief §9).
 */
const PICKS = {
  month: 12,
  until: '2027-01-04T00:00:00+07:00',
  movieIds: [
    '31c8deca-29ad-5c51-906b-bffb1bc1e481', // Avengers: Ngày Tận Thế
    'eed1a567-9bc3-5773-854f-4cf5fa9f383a', // Dune 3: Hành Tinh Cát
    '4a642660-638c-586a-9192-c04cf3880769', // Con Mắt Thứ Ba
    '672f9d17-ab5d-5364-860f-a8d2ab02e7bd', // Khởi Nguyên Giáng Sinh
    '7ec978d8-fa65-516f-b259-aef10e71e87b', // Đêm Kinh Hoàng Trước Giáng Sinh
  ],
}
/** Films of the Home hero, in this order (user, 19/12/2026). One without a screening that day gives its turn to the newest other film. */
export const HERO_FILMS = [
  '31c8deca-29ad-5c51-906b-bffb1bc1e481', // Avengers: Ngày Tận Thế
  '71d3b380-7370-53e3-9d3a-2d66c01e5904', // Mẹ Mìn: Giao Kèo Với Quỷ
  'd380ff95-8bb2-5cf8-bf1f-2a3ab4d8b62e', // Đơn Hàng Ma Ám
]

/** Stills with the face in the middle: on wide screens they move right, clear of the title. */
export const HERO_FACE_RIGHT = new Set(['672f9d17-ab5d-5364-860f-a8d2ab02e7bd'])

/** Below 1280 px a wide still is cropped at the sides: this one keeps its left part, so the face stays clear of the facts line. */
export const HERO_KEEP_LEFT = new Set(['31c8deca-29ad-5c51-906b-bffb1bc1e481'])

/** With fewer films left on release the list is no longer worth a section. */
const FEWEST = 3

export function monthlyPicks(nowShowing: MovieDetails[], now = Date.now()): { month: number; movies: MovieDetails[] } | null {
  if (now >= Date.parse(PICKS.until)) return null
  const movies = PICKS.movieIds.flatMap((id) => nowShowing.find((movie) => movie.id === id) ?? [])
  return movies.length < FEWEST ? null : { month: PICKS.month, movies }
}
