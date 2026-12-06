import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { startPickerServer, type PickerServerHandle } from './http-server.js';

const EXPECTED_CSP = [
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

function createValidEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    PICKER_OAUTH_CLIENT_ID: '123456-abc.apps.googleusercontent.com',
    PICKER_API_KEY: 'AIzaSyTestKeyForPicker',
    PICKER_APP_ID: '123456',
    PICKER_ENV: 'dev',
    ...overrides,
  };
}

describe('loadConfig', () => {
  it('parses valid environment variables and defaults PORT to 8080', () => {
    const config = loadConfig(createValidEnv());

    expect(config).toEqual({
      clientId: '123456-abc.apps.googleusercontent.com',
      apiKey: 'AIzaSyTestKeyForPicker',
      appId: '123456',
      env: 'dev',
      port: 8080,
    });
  });

  it('allows PORT=0 for ephemeral test ports and PICKER_ENV=prod', () => {
    const config = loadConfig(createValidEnv({ PORT: '0', PICKER_ENV: 'prod' }));

    expect(config.port).toBe(0);
    expect(config.env).toBe('prod');
  });

  it.each([
    'PICKER_OAUTH_CLIENT_ID',
    'PICKER_API_KEY',
    'PICKER_APP_ID',
    'PICKER_ENV',
  ])('throws when %s is missing or blank', (missingKey) => {
    expect(() => loadConfig(createValidEnv({ [missingKey]: undefined }))).toThrow(missingKey);
    expect(() => loadConfig(createValidEnv({ [missingKey]: '   ' }))).toThrow(missingKey);
  });

  it('throws when PICKER_ENV is not dev or prod', () => {
    expect(() => loadConfig(createValidEnv({ PICKER_ENV: 'staging' }))).toThrow('PICKER_ENV');
  });

  it.each(['abc', '-1', '65536', '8080.5'])('throws when PORT is invalid (%s)', (badPort) => {
    expect(() => loadConfig(createValidEnv({ PORT: badPort }))).toThrow('PORT');
  });
});

describe('startPickerServer', () => {
  let handle: PickerServerHandle | undefined;
  let tempDir: string | undefined;

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = undefined;
    }
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  function createClientFixtureDir(): string {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-server-test-'));
    fs.writeFileSync(path.join(tempDir, 'index.html'), '<!doctype html><html><body>Picker</body></html>');
    fs.writeFileSync(path.join(tempDir, 'main.js'), 'console.log("picker");');
    fs.writeFileSync(path.join(tempDir, 'styles.css'), 'body { margin: 0; }');
    fs.writeFileSync(path.join(tempDir, 'secret.txt'), 'do-not-serve');
    return tempDir;
  }

  async function bootTestServer(): Promise<{ baseUrl: string }> {
    const config = loadConfig(createValidEnv({ PORT: '0' }));
    handle = await startPickerServer({
      config,
      clientDir: createClientFixtureDir(),
    });
    return { baseUrl: `http://127.0.0.1:${handle.port}` };
  }

  function expectSecurityHeaders(headers: Headers): void {
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('content-security-policy')).toBe(EXPECTED_CSP);
    expect(headers.has('cross-origin-opener-policy')).toBe(false);
    expect(headers.has('cross-origin-embedder-policy')).toBe(false);
  }

  it('binds 0.0.0.0 on ephemeral port 0 and serves GET / and HEAD /', async () => {
    const { baseUrl } = await bootTestServer();
    expect(handle?.host).toBe('0.0.0.0');
    expect(handle?.port).toBeGreaterThan(0);

    const getRes = await fetch(`${baseUrl}/`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expectSecurityHeaders(getRes.headers);
    expect(await getRes.text()).toContain('Picker');

    const headRes = await fetch(`${baseUrl}/`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expectSecurityHeaders(headRes.headers);
    expect(await headRes.text()).toBe('');
  });

  it('serves GET /config.json with Cache-Control: no-store and serialized config', async () => {
    const { baseUrl } = await bootTestServer();

    const res = await fetch(`${baseUrl}/config.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(res.headers);
    expect(await res.json()).toEqual({
      clientId: '123456-abc.apps.googleusercontent.com',
      apiKey: 'AIzaSyTestKeyForPicker',
      appId: '123456',
      env: 'dev',
    });
  });

  it('serves allowlisted JS/CSS assets with proper Content-Type and security headers', async () => {
    const { baseUrl } = await bootTestServer();

    const jsRes = await fetch(`${baseUrl}/main.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expectSecurityHeaders(jsRes.headers);
    expect(await jsRes.text()).toContain('console.log("picker")');

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expectSecurityHeaders(cssRes.headers);
    expect(await cssRes.text()).toContain('body { margin: 0; }');
  });

  it.each([
    '/secret.txt',
    '/unknown.js',
    '/../package.json',
    '/%2e%2e/server/index.js',
    '/config.json/extra',
  ])('returns 404 for unallowlisted or traversal path %s', async (badPath) => {
    const { baseUrl } = await bootTestServer();

    const res = await fetch(`${baseUrl}${badPath}`);
    expect(res.status).toBe(404);
    expectSecurityHeaders(res.headers);
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])(
    'returns 405 Method Not Allowed for %s',
    async (method) => {
      const { baseUrl } = await bootTestServer();

      const res = await fetch(`${baseUrl}/`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
      expectSecurityHeaders(res.headers);
    },
  );
});
