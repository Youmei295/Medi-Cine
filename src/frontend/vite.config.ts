import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data: blob:; frame-src https://www.youtube-nocookie.com; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // Reads src/frontend/.env (and the shell). Only VITE_* keys are exposed to the
  // browser; VITE_BACKEND_ORIGIN is used here, by the dev proxy, and by nothing else.
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const backendOrigin = env.VITE_BACKEND_ORIGIN || 'http://127.0.0.1:3000'

  // The backend sends no CORS headers, so the browser talks to the dev server
  // and the dev server forwards API calls (same origin, no CORS needed).
  const forward = { target: backendOrigin, changeOrigin: true }
  // Live seat stream (UC02). The backend accepts a WebSocket only when Origin matches Host
  // (src/backend/src/realtime/seats.rs), so the Host header is kept as the browser sent it.
  const seatStream = { target: backendOrigin, ws: true, changeOrigin: false }

  return {
    plugins: [react(), tailwindcss()],
    server: {
      headers: SECURITY_HEADERS,
      proxy: { '/api/v1/realtime': seatStream, '/api': forward, '/health': forward, '/ready': forward },
    },
    preview: {
      headers: SECURITY_HEADERS,
    },
  }
})
