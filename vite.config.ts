import { defineConfig } from 'vite'

// Relative asset paths, so dist/ works on any static host or sub-path.
export default defineConfig({ base: './', worker: { format: 'es' } })
