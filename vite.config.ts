import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function umamiAnalyticsPlugin(umamiUrl?: string, umamiId?: string): Plugin {
  return {
    name: 'umami-analytics',
    transformIndexHtml(html) {
      if (!umamiUrl || !umamiId) {
        return html;
      }
      const scriptTag = `<script id="umami-script" defer src="${umamiUrl}" data-website-id="${umamiId}"></script>`;
      return html.replace('</head>', `  ${scriptTag}\n  </head>`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const umamiUrl = process.env.VITE_UMAMI_URL || env.VITE_UMAMI_URL;
  const umamiId = process.env.VITE_UMAMI_ID || env.VITE_UMAMI_ID;

  return {
    plugins: [
      react(),
      tailwindcss(),
      umamiAnalyticsPlugin(umamiUrl, umamiId),
    ],
  };
});
