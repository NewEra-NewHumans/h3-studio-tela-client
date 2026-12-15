import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// Dev/preview servers bind loopback only (never expose to LAN).
export default defineConfig({ plugins: [react()], base: './', server: { host: '127.0.0.1' }, preview: { host: '127.0.0.1' } });
