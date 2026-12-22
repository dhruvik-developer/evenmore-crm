import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

const useDevHttps = process.env.VITE_DEV_HTTPS !== 'false';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    ...(useDevHttps ? [basicSsl()] : []),
  ],
  server: {
    port: 5173,
    host: true,
    // Vite blocks requests whose Host header it does not know. Tunnel hostnames
    // (ngrok, and anything listed in VITE_ALLOWED_HOSTS) must be allowed so the
    // dev server answers them instead of returning "Blocked request".
    allowedHosts: [
      '.ngrok-free.app',
      '.ngrok-free.dev',
      '.ngrok.app',
      '.ngrok.dev',
      '.ngrok.io',
      ...(process.env.VITE_ALLOWED_HOSTS || '')
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean),
    ],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        // Free ngrok shows a browser-warning page to browser requests; this
        // header makes API calls bypass it so they still return JSON.
        headers: { 'ngrok-skip-browser-warning': 'true' },
      },
      // Socket.IO (Backend/apps/core/realtime.py) — HTTP long-polling and the
      // WebSocket upgrade both go to the same Django (ASGI) server.
      '/socket.io': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        ws: true,
        headers: { 'ngrok-skip-browser-warning': 'true' },
      },
    },
  },
  resolve: {
    alias: {
      '@': '/src',
    },
  },
  build: {
    // Not the default "assets": the SPA has a /hrms/assets route, and static
    // servers resolved deep links/refreshes of it against the build folder
    // (HTTP 500 EISDIR). No SPA route uses "static".
    assetsDir: 'static',
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
});
