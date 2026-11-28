import { defineConfig } from 'vite';

// `base: './'` keeps every asset URL relative, so the build works on GitHub Pages
// (served from /<repo>/) and from any other static host or sub-path.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1200,
  },
  worker: { format: 'es' },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
} as any);
