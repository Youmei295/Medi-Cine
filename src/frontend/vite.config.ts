import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // Reads src/frontend/.env (and the shell). Only VITE_* keys are exposed to the
  // browser; VITE_BACKEND_ORIGIN is used here, by the dev proxy, and by nothing else.
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const backendOrigin = env.VITE_BACKEND_ORIGIN || 'http://127.0.0.1:3000'

  // The backend sends no CORS headers, so the browser talks to the dev server
  // and the dev server forwards API calls (same origin, no CORS needed).
  const forward = { target: backendOrigin, changeOrigin: true }

  return {
    plugins: [react(), tailwindcss()],
    server: {
      proxy: {
        '/api/v1/realtime/seats': { target: backendOrigin, ws: true, changeOrigin: false },
        '/api': forward,
        '/health': forward,
        '/ready': forward,
      },
    },
  }
})
