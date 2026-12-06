import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { PickerServerConfig } from './config.js';

export interface PickerServerHandle {
  readonly server: http.Server;
  readonly host: string;
  readonly port: number;
  close(): Promise<void>;
}

export interface StartPickerServerOptions {
  readonly config: PickerServerConfig;
  readonly clientDir: string;
}

interface StaticAssetSpec {
  readonly fileName: string;
  readonly contentType: string;
}

const BIND_HOST = '0.0.0.0';

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' https://accounts.google.com https://apis.google.com https://www.gstatic.com",
  'frame-src https://accounts.google.com https://docs.google.com https://content.googleapis.com',
  "connect-src 'self' https://www.googleapis.com https://accounts.google.com https://oauth2.googleapis.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://*.googleusercontent.com https://www.gstatic.com data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const ALLOWED_STATIC_ASSETS = new Map<string, StaticAssetSpec>([
  ['/', { fileName: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/main.js', { fileName: 'main.js', contentType: 'application/javascript; charset=utf-8' }],
  ['/picker-app.js', { fileName: 'picker-app.js', contentType: 'application/javascript; charset=utf-8' }],
  ['/drive-api.js', { fileName: 'drive-api.js', contentType: 'application/javascript; charset=utf-8' }],
  ['/query.js', { fileName: 'query.js', contentType: 'application/javascript; charset=utf-8' }],
  ['/styles.css', { fileName: 'styles.css', contentType: 'text/css; charset=utf-8' }],
]);

function applySecurityHeaders(res: http.ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  // Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy are intentionally omitted
  // so window.close() triggers Workspace Add-on onClose: 'RELOAD'.
}

function sendResponse(
  res: http.ServerResponse,
  method: string,
  statusCode: number,
  contentType: string,
  body: Buffer | string,
  extraHeaders?: Record<string, string>,
): void {
  applySecurityHeaders(res);
  res.setHeader('Content-Type', contentType);
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      res.setHeader(key, value);
    }
  }
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  res.setHeader('Content-Length', String(payload.byteLength));
  res.writeHead(statusCode);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

function extractPathname(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) {
    return '/';
  }
  // Reject protocol-relative or backslashes before URL parsing normalizes them
  if (rawUrl.startsWith('//') || rawUrl.includes('\\')) {
    return undefined;
  }
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    return parsed.pathname;
  } catch {
    return undefined;
  }
}

/**
 * Starts the hardened static HTTP server for the Google Picker client.
 */
export async function startPickerServer(
  options: StartPickerServerOptions,
): Promise<PickerServerHandle> {
  const { config, clientDir } = options;
  const resolvedClientDir = path.resolve(clientDir);
  const configPayload = JSON.stringify({
    clientId: config.clientId,
    apiKey: config.apiKey,
    appId: config.appId,
    env: config.env,
  });

  const server = http.createServer((req, res) => {
    const method = req.method ?? '';
    if (method !== 'GET' && method !== 'HEAD') {
      sendResponse(res, method, 405, 'text/plain; charset=utf-8', 'Method Not Allowed', {
        Allow: 'GET, HEAD',
      });
      return;
    }

    const pathname = extractPathname(req.url);
    if (pathname === '/config.json') {
      sendResponse(res, method, 200, 'application/json; charset=utf-8', configPayload, {
        'Cache-Control': 'no-store',
      });
      return;
    }

    const asset = pathname !== undefined ? ALLOWED_STATIC_ASSETS.get(pathname) : undefined;
    if (!asset) {
      sendResponse(res, method, 404, 'text/plain; charset=utf-8', 'Not Found');
      return;
    }

    const assetPath = path.join(resolvedClientDir, asset.fileName);
    fs.readFile(assetPath, (err, content) => {
      if (err) {
        sendResponse(res, method, 404, 'text/plain; charset=utf-8', 'Not Found');
        return;
      }
      sendResponse(res, method, 200, asset.contentType, content);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, BIND_HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address from Picker HTTP server');
  }

  return {
    server,
    host: BIND_HOST,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      }),
  };
}
