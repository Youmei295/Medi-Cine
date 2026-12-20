import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'gateway',
  base: '/checkout-assets/',
  plugins: [react()],
  build: { outDir: '../dist/gateway', emptyOutDir: true },
})
