import { defineConfig } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [tanstackStart(), viteReact()],
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});

