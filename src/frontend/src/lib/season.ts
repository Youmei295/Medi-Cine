/**
 * Dates of the Christmas layer (D37): one place that switches every seasonal
 * decoration on and off, so nothing is left behind after the holidays.
 * Read in the browser's local time; decoration only, never a business rule (D4).
 */
const START = new Date(2026, 11, 1) // 01/12/2026
const END = new Date(2027, 0, 4) // off from 04/01/2027

/** `?season=off` (or `on`) forces the layer for screenshots and automated tests, until the tab closes. */
const KEY = 'medi-cine.season'

export function isChristmasSeason(now = new Date()): boolean {
  let forced: string | null = null
  try {
    forced = new URLSearchParams(window.location.search).get('season') ?? sessionStorage.getItem(KEY)
    if (forced) sessionStorage.setItem(KEY, forced)
  } catch {
    // Storage can be blocked: the dates alone decide.
  }
  if (forced === 'on' || forced === 'off') return forced === 'on'
  return now >= START && now < END
}
