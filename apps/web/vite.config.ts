import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@sms/shared': src('../../packages/shared/src/index.ts'),
      '@sms/ui/styles.css': src('../../packages/ui/src/styles.css'),
      '@sms/ui': src('../../packages/ui/src/index.tsx'),
    },
  },
  server: { port: 5173, host: true },
});
