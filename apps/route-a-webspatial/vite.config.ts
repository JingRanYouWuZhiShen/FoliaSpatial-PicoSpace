import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig(({ mode }) => {
  const enableHttps = mode === 'https';

  return {
    plugins: enableHttps ? [react(), basicSsl()] : [react()],
    resolve: {
      alias: {
        '@player-core': path.resolve(__dirname, '../../packages/player-core'),
      },
    },
    server: {
      host: true, // 允许 PICO Emulator (10.0.2.2 / adb reverse localhost) 及局域网真机访问
      port: 5173,
      strictPort: true,
      fs: {
        allow: [path.resolve(__dirname, '../..')],
      },
    },
  };
});
