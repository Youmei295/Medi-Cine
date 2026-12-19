import { useState, type KeyboardEvent } from 'react'

/** Tracks Caps Lock state while typing inside a password field. */
export function useCapsLock() {
  const [capsOn, setCapsOn] = useState(false)
  const checkCaps = (event: KeyboardEvent<HTMLInputElement>) => {
    setCapsOn(event.getModifierState('CapsLock'))
  }
  const clearCaps = () => setCapsOn(false)
  return { capsOn, capsHandlers: { onKeyDown: checkCaps, onKeyUp: checkCaps, onBlur: clearCaps } }
}

/** Up to two uppercase initials for the account avatar badge. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'MC'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase()
}
