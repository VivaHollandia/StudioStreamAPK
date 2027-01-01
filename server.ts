import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { seedInitialData } from './server/db';
import { ensureSampleDocumentAssets, warmDocCapabilitiesAsync } from './server/document-engine';
import {
  ensureFfmpegInstalled,
  ensureSampleMediaAssets,
  ensureYtDlpInstalled,
  warmBinaryStatusAsync,
} from './server/media-engine';
import { createApiRouter } from './server/routes';
import { resolveAllowedCorsOrigin } from './server/security';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

async function bootstrap() {
  seedInitialData();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Basic security headers safe for iframe preview and Electron desktop shell
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Strict CORS for native Capacitor Android/iOS WebView clients hitting a remote StudyStream server
  app.use('/api', (req, res, next) => {
    const allowedOrigin = resolveAllowedCorsOrigin(
      req.headers.origin,
      process.env.CORS_ALLOWED_ORIGINS || ''
    );
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Range, X-Upload-Id, X-Chunk-Index'
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Range, Accept-Ranges, Content-Length, Content-Disposition'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(allowedOrigin ? 204 : 403).end();
      return;
    }
    next();
  });

  app.use('/api', createApiRouter());
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API route not found on this StudyStream server version.',
    });
  });

  const httpServer = http.createServer(app);
  httpServer.requestTimeout = 900_000;
  httpServer.headersTimeout = 65_000;

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.STATIC_DIST_DIR
      ? path.resolve(process.env.STATIC_DIST_DIR)
      : path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Production build not found. Run npm run build first.');
      }
    });
  }

  return new Promise((resolve) => {
    httpServer.listen(PORT, HOST, () => {
      const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
      console.log(`STUDYSTREAM_READY http://${displayHost}:${PORT}`);
      console.log(`StudyStream server running at http://${displayHost}:${PORT}`);
      resolve(httpServer);

      // Defer background binary probes & sample generation so initial desktop/browser load gets 100% CPU
      const warmupTimer = setTimeout(() => {
        void Promise.all([
          warmBinaryStatusAsync().catch(() => {}),
          warmDocCapabilitiesAsync().catch(() => {}),
          ensureSampleMediaAssets().catch((err) => {
            console.warn('Sample media initialization skipped:', err);
          }),
          ensureSampleDocumentAssets().catch((err) => {
            console.warn('Sample document initialization skipped:', err);
          }),
          ensureYtDlpInstalled().catch((err) => {
            console.warn('yt-dlp initialization skipped:', err);
          }),
          ensureFfmpegInstalled().catch((err) => {
            console.warn('ffmpeg initialization skipped:', err);
          }),
        ]);
      }, 1200);
      warmupTimer.unref?.();
    });
  });
}

const startPromise = bootstrap().catch((err) => {
  console.error('Failed to start StudyStream server:', err);
  if (!process.env.STUDYSTREAM_DESKTOP) {
    process.exit(1);
  }
  throw err;
});

export { bootstrap, startPromise };
export default bootstrap;
