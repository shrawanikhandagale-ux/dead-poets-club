import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import fs from 'fs';

// Safely load local env variables in Vite Node server so GOOGLE_BOOKS_API_KEY is available server-side
try {
  for (const f of ['.env.local', 'dpc/.env.local', '.env']) {
    if (fs.existsSync(f)) {
      const content = fs.readFileSync(f, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const m = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.*)$/);
        if (m && !process.env[m[1]]) {
          let val = m[2].trim().replace(/^["']|["']$/g, '');
          process.env[m[1]] = val;
        }
      }
    }
  }
} catch {}

function googleBooksServerPlugin(): Plugin {
  const handler = async (req: any, res: any) => {
    try {
      const parsedUrl = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
      const q = parsedUrl.searchParams.get('q') || '';
      const maxResults = parsedUrl.searchParams.get('maxResults') || '20';
      const apiKey = process.env.GOOGLE_BOOKS_API_KEY || '';

      if (!q) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Missing query parameter q' }));
        return;
      }

      const params = new URLSearchParams();
      params.set('q', q);
      params.set('maxResults', maxResults);
      params.set('printType', 'books');
      if (apiKey) {
        params.set('key', apiKey);
      }

      const targetUrl = `https://www.googleapis.com/books/v1/volumes?${params.toString()}`;
      const apiRes = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
          Accept: 'application/json',
        },
      });

      res.statusCode = apiRes.status;
      res.setHeader('Content-Type', 'application/json');
      const body = await apiRes.text();
      res.end(body);
    } catch (err: any) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: err?.message || 'Server error' }));
    }
  };

  return {
    name: 'google-books-server-endpoint',
    configureServer(server) {
      server.middlewares.use('/api/books/google', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/books/google', handler);
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), googleBooksServerPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 3000,
    host: true,
    watch: {
      ignored: ['**/imgs/**', '**/.git/**'],
    },
  },
  preview: {
    port: 3000,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-motion': ['motion', 'gsap', 'animejs', 'canvas-confetti'],
          'vendor-icons': ['lucide-react'],
          'vendor-supabase': ['@supabase/supabase-js'],
        },
      },
    },
  },
});
