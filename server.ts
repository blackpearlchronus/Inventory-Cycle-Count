import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { handleApiRequest } from './netlify/functions/_shared/apiHandler.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  // Return clean 400 on malformed JSON payloads
  app.use((err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (err && err.type === 'entity.parse.failed') {
      res.status(400).json({ ok: false, code: 'invalid_json', message: 'Invalid JSON request body.' });
      return;
    }
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ ok: false, code: 'payload_too_large', message: 'Request body is too large.' });
      return;
    }
    next(err);
  });

  // Delegate all /api/* routes to the same stateless Supabase handler used by Netlify Functions
  app.all('/api/*', async (req: Request, res: Response) => {
    const result = await handleApiRequest(req.method, req.path, req.body, req.get('authorization'));
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.status).json(result.body);
  });

  return app;
}

async function main() {
  const app = buildApp();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        next();
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${port}`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
