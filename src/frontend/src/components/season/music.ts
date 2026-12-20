/**
 * Christmas music (D37): one looping track for the whole site, so it keeps playing from page to
 * page. Browsers stay silent until the visitor has clicked or typed something; the music starts
 * then, unless it was switched off before: that choice is remembered. It waits while the sleigh
 * flies, so the bells are heard first, and while a trailer plays.
 */
const KEY = 'medi-cine.music'
const TRACK = '/audio/christmas-music.mp3' // already mixed down to background level

let track: HTMLAudioElement | null = null
let enabled = readChoice()
/** Whoever has the sound right now: a sleigh in the air, a trailer. */
const holders = new Set<string>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

function readChoice(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

function play() {
  if (!enabled || holders.size > 0 || document.hidden) return
  if (!track) {
    track = new Audio(TRACK)
    track.loop = true
    track.addEventListener('play', changed)
    track.addEventListener('pause', changed)
  }
  void track.play().catch(changed) // Not allowed yet, or no sound at all: the page works the same.
}

function onGesture(event: Event) {
  // The button decides for itself, or its own click would start the music and stop it again.
  if (!(event.target instanceof Element && event.target.closest('#season-music'))) play()
}
const onVisibility = () => (document.hidden ? track?.pause() : play())

export const music = {
  /** Playing, or about to as soon as the sleigh has landed. */
  get on() {
    return enabled && (holders.size > 0 || (!!track && !track.paused))
  },

  subscribe(listener: () => void) {
    if (listeners.size === 0) {
      window.addEventListener('pointerup', onGesture, true)
      window.addEventListener('keydown', onGesture, true)
      document.addEventListener('visibilitychange', onVisibility)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size > 0) return
      window.removeEventListener('pointerup', onGesture, true)
      window.removeEventListener('keydown', onGesture, true)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  },

  toggle() {
    enabled = !music.on
    try {
      localStorage.setItem(KEY, enabled ? 'on' : 'off')
    } catch {
      // Storage blocked: the choice lasts until the page closes.
    }
    if (enabled) play()
    else track?.pause()
    changed()
  },

  /** Silence until `who` calls `release`. */
  hold(who: string) {
    holders.add(who)
    track?.pause()
    changed()
  },

  release(who: string) {
    if (!holders.delete(who)) return
    if (listeners.size > 0) play()
    changed()
  },
}
