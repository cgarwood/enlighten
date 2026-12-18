import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const server = process.env.ENLIGHTEN_SERVER ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    host: true,
    // Keep the browser's Host header (no changeOrigin): the server refuses state-changing
    // requests whose Origin doesn't match Host, and the browser's Origin is this dev server.
    proxy: {
      '/api': { target: server, changeOrigin: false },
      '/ws': { target: server.replace(/^http/, 'ws'), ws: true, changeOrigin: false },
    },
  },
});
