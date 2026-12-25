import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const BUILD_VERSION = Date.now().toString(36);

function pwaVersionStampPlugin(version: string): Plugin {
  return {
    name: 'poyo-pwa-version-stamp',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const swPath = path.join(distDir, 'sw.js');

      if (fs.existsSync(swPath)) {
        const swContent = fs.readFileSync(swPath, 'utf8');
        fs.writeFileSync(swPath, swContent.replace(/__POYO_BUILD_VERSION__/g, version), 'utf8');
      }

      fs.writeFileSync(
        path.join(distDir, 'version.json'),
        JSON.stringify({ version }),
        'utf8'
      );
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(BUILD_VERSION),
  },
  plugins: [react(), tailwindcss(), pwaVersionStampPlugin(BUILD_VERSION)],
  server: {
    port: 5173,
  },
});
