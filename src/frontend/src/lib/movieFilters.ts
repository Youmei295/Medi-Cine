import type { MovieDetails } from '../types/api'
import { byNewestRelease, bySoonestRelease } from './movieOrder'

export interface MovieFilters {
  query: string
  genres: string[]
  ages: string[]
  formats: string[]
  rating: number
}
export type MovieSort = 'release' | 'newest' | 'rating' | 'az'

export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLocaleLowerCase('vi')

/** OR within one group; AND across groups. Unrated movies fail a minimum rating. */
export function filterMovies(movies: MovieDetails[], filters: MovieFilters) {
  return movies.filter((movie) =>
    fold(movie.title).includes(fold(filters.query.trim())) &&
    (!filters.genres.length || filters.genres.some((genre) => movie.genres.includes(genre))) &&
    (!filters.ages.length || filters.ages.includes(movie.ageRating)) &&
    (!filters.formats.length || filters.formats.some((format) => movie.supportedFormats.some((value) => value === format))) &&
    (!filters.rating || (movie.averageRating !== null && movie.averageRating >= filters.rating)),
  )
}

export function sortMovies(movies: MovieDetails[], sort: MovieSort, status: string) {
  return [...movies].sort((a, b) => {
    if (sort === 'az') return a.title.localeCompare(b.title, 'vi') || a.id.localeCompare(b.id)
    if (sort === 'rating') return (b.averageRating ?? -1) - (a.averageRating ?? -1) || b.reviewCount - a.reviewCount || a.title.localeCompare(b.title, 'vi')
    // Unknown release dates go last in both chronological directions.
    if (!a.releaseDate || !b.releaseDate) return Number(!a.releaseDate) - Number(!b.releaseDate) || a.title.localeCompare(b.title, 'vi')
    return sort === 'release' && status === 'COMING_SOON' ? bySoonestRelease(a, b) : byNewestRelease(a, b)
  })
}
