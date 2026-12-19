/**
 * Line icons drawn for MEDI-CINE (D36, F8-07): 24 px grid, 1.75 stroke, round
 * caps, `currentColor`. Decorative: every use sits next to a text label, so the
 * SVG is hidden from screen readers.
 */
export type IconName =
  | 'overview'
  | 'film'
  | 'room'
  | 'calendar'
  | 'price'
  | 'promotion'
  | 'report'
  | 'scan'
  | 'ticket'
  | 'seat'
  | 'money'
  | 'pin'
  | 'more'
  | 'home'
  | 'chart'
  | 'clock'
  | 'close'
  | 'screen'
  | 'play'
  | 'menu'
  | 'arrow'
  | 'user'
  | 'logout'
  | 'popcorn'
  | 'github'
  | 'pause'
  | 'bell'
  | 'bell-off'
  | 'music'
  | 'music-off'

const PATHS: Record<IconName, string> = {
  pin: 'M7 3h10M9 3v7l-4 4v1h14v-1l-4-4V3M12 15v6',
  more: 'M5 12h.8M11.6 12h.8M18.2 12h.8',
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  overview: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  film: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9.5h4M4 14.5h4M16 9.5h4M16 14.5h4',
  room: 'M4 7c5-2.5 11-2.5 16 0M5.5 11.5h3v3h-3zM10.5 11.5h3v3h-3zM15.5 11.5h3v3h-3zM5.5 16.5h3v3h-3zM10.5 16.5h3v3h-3zM15.5 16.5h3v3h-3z',
  calendar: 'M4 6.5h16V20H4zM4 10.5h16M8.5 4v4M15.5 4v4M8 14h2M14 14h2M8 17h2',
  price: 'M3.5 12.5 11.5 4.5H19.5v8l-8 8zM15.5 8.5h.01',
  promotion: 'M18 6 6 18M7.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM16.5 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  report: 'M5 4h10l4 4v12H5zM15 4v4h4M8.5 16.5v-3M12 16.5v-6M15.5 16.5v-4',
  scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 9h3v3H8zM13 9h3M13 12h1M8 15h8',
  ticket: 'M4 5h16v4.5a2.5 2.5 0 0 0 0 5V19H4v-4.5a2.5 2.5 0 0 0 0-5ZM14 5v14',
  seat: 'M6.5 11V6.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2V11M4.5 11h15v4.5h-15zM6.5 15.5V19M17.5 15.5V19',
  money: 'M3.5 7h17v10h-17zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM6.5 10v4M17.5 10v4',
  chart: 'M4 20h16M7 16.5V11M12 16.5V6M17 16.5v-8',
  clock: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 7.5V12l3 2',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  screen: 'M3.5 5.5h17v10.5h-17zM8.5 19.5h7M12 16v3.5',
  play: 'M8 5.5v13l10.5-6.5z',
  menu: 'M4 7h16M4 12h16M4 17h10',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  user: 'M12 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM5.5 20v-1a6.5 6.5 0 0 1 13 0v1',
  logout: 'M10.5 4H5v16h5.5M15 8l4 4-4 4M19 12H10',
  popcorn: 'M5.5 10.5h13L17 20.5H7zM10 10.5l.5 10M14 10.5l-.5 10M5.5 10.5a2.4 2.4 0 0 1 1.3-4.2 2.8 2.8 0 0 1 5.2-1.6 2.8 2.8 0 0 1 5.2 1.6 2.4 2.4 0 0 1 1.3 4.2',
  github: 'M9 19c-4 1.3-4-2-6-2.5M15 21v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21',
  pause: 'M8.5 5.5v13M15.5 5.5v13',
  bell: 'M6 17v-6a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21.5h4',
  'bell-off': 'M6 17v-6a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21.5h4M4 4l16 16',
  music: 'M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM9 17.5V6l11-2v11.5M20 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  'music-off': 'M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM9 17.5V6l11-2v11.5M20 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM3 4l18 17',
}

export function Icon({ name, className = 'size-5' }: { name: IconName; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
