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
/** With fewer films left on release the list is no longer worth a section. */
const FEWEST = 3

export function monthlyPicks(nowShowing: MovieDetails[], now = Date.now()): { month: number; movies: MovieDetails[] } | null {
  if (now >= Date.parse(PICKS.until)) return null
  const movies = PICKS.movieIds.flatMap((id) => nowShowing.find((movie) => movie.id === id) ?? [])
  return movies.length < FEWEST ? null : { month: PICKS.month, movies }
}
