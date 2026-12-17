// Static output served beside the dashboard. Every stylesheet and script ships as a file, so the page CSP can say
// style-src 'self' and script-src 'self' with no hashes or 'unsafe-inline'. `npm run dev` proxies /api to a running
// `kaas-qa dashboard` (KAAS_QA_DASHBOARD, default http://127.0.0.1:4410).
import { defineConfig } from 'astro/config';

const dashboard = process.env.KAAS_QA_DASHBOARD ?? 'http://127.0.0.1:4410';

export default defineConfig({
  output: 'static',
  trailingSlash: 'always',
  build: { format: 'directory', inlineStylesheets: 'never' },
  devToolbar: { enabled: false },
  vite: {
    build: { assetsInlineLimit: 0 },
    server: { proxy: { '/api': dashboard } },
  },
});
