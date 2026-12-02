import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { getCapabilities } from '../api/auth'
import type { Capabilities } from '../types/api'

const DEFAULT_CAPABILITIES: Capabilities = {
  aiEnabled: false,
  pushEnabled: false,
  holdTtlSeconds: 600,
  maxSeatsPerHold: 20,
  admissionPolicyConfigured: true,
  ageRatings: ['P', 'K', 'T13', 'T16', 'T18'],
}

const CapabilitiesContext = createContext<Capabilities>(DEFAULT_CAPABILITIES)

export function CapabilitiesProvider({ children }: { children: ReactNode }) {
  const [capabilities, setCapabilities] = useState<Capabilities>(DEFAULT_CAPABILITIES)

  useEffect(() => {
    const controller = new AbortController()
    getCapabilities(controller.signal)
      .then(setCapabilities)
      .catch(() => {
        /* Backend offline (e.g. prototype/mock run): keep Q-06 documented defaults. */
      })
    return () => controller.abort()
  }, [])

  return <CapabilitiesContext.Provider value={capabilities}>{children}</CapabilitiesContext.Provider>
}

// oxlint-disable-next-line react/only-export-components -- hook lives next to its provider
export function useCapabilities(): Capabilities {
  return useContext(CapabilitiesContext)
}
