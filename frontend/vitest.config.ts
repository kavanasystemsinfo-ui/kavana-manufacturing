import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['e2e/**', 'node_modules/**'],
    globals: true,
    setupFiles: ['@testing-library/jest-dom'],
    // Empaquetados por Vite, usan el React 19 de frontend; cargados por Node, react-dom coge el 18 de la raíz.
    deps: { optimizer: { client: { enabled: true, include: ['react', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client', '@testing-library/react', 'zustand', 'qrcode.react', '@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'] } } },
  },
});