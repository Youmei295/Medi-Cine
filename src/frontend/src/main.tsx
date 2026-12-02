import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { router } from './app/router'
import { CapabilitiesProvider } from './lib/capabilities'
import { SessionProvider } from './lib/session'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CapabilitiesProvider>
      <SessionProvider>
        <RouterProvider router={router} />
      </SessionProvider>
    </CapabilitiesProvider>
  </StrictMode>,
)
