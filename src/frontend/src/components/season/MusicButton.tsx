import { useSyncExternalStore } from 'react'
import { isChristmasSeason } from '../../lib/season'
import { Icon } from '../ui'
import { music } from './music'

/** Switches the Christmas music; on every page while the season lasts. */
export function MusicButton({ className = '' }: { className?: string }) {
  const on = useSyncExternalStore(music.subscribe, () => music.on)
  if (!isChristmasSeason()) return null
  return (
    <button
      type="button"
      id="season-music"
      aria-label="Nhạc Giáng sinh"
      aria-pressed={on}
      title={on ? 'Tắt nhạc Giáng sinh' : 'Bật nhạc Giáng sinh'}
      onClick={music.toggle}
      className={`grid size-11 shrink-0 place-items-center rounded-control hover:bg-raised ${on ? 'text-lamp' : 'text-screen'} ${className}`}
    >
      <Icon name={on ? 'music' : 'music-off'} />
    </button>
  )
}
