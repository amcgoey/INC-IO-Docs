import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import nock from 'nock';
import { replyWithJsonBody, replyWithRawBody, replyWithUri } from './utils/nock-reply-helper.js';

describe('nock-reply-helper', () => {
  beforeEach(() => {
    nock.cleanAll();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  describe('replyWithUri', () => {
    it('returns a single-argument callback (fn.length === 1)', () => {
      const callback = replyWithUri((uri) => ({ uri }));
      expect(callback).toHaveLength(1);
    });

    it('passes pathname + search as uri and parsed URL when invoked directly with Web Request', () => {
      let capturedUri: string | undefined;
      let capturedUrl: URL | undefined;

      const callback = replyWithUri((uri, url) => {
        capturedUri = uri;
        capturedUrl = url;
        return { ok: true };
      });

      const request = new Request(
        'https://sheets.googleapis.com/v4/spreadsheets/abc123/values:batchGet?ranges=A1:B2&majorDimension=ROWS',
      );
      const result = callback(request);

      expect(result).toEqual({ ok: true });
      expect(capturedUri).toBe(
        '/v4/spreadsheets/abc123/values:batchGet?ranges=A1:B2&majorDimension=ROWS',
      );
      expect(capturedUrl).toBeInstanceOf(URL);
      expect(capturedUrl?.searchParams.get('majorDimension')).toBe('ROWS');
    });

    it('extracts uri and URL end-to-end through a real nock v15 interceptor', async () => {
      const scope = nock('https://example.test')
        .get('/items')
        .query({ filter: 'active', page: '2' })
        .reply(
          200,
          replyWithUri((uri, url) => ({
            uri,
            filter: url.searchParams.get('filter'),
            page: url.searchParams.get('page'),
          })),
        );

      const response = await fetch('https://example.test/items?filter=active&page=2');
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        uri: '/items?filter=active&page=2',
        filter: 'active',
        page: '2',
      });
      expect(scope.isDone()).toBe(true);
    });
  });

  describe('replyWithJsonBody', () => {
    it('returns a single-argument callback (fn.length === 1)', () => {
      const callback = replyWithJsonBody((body) => body);
      expect(callback).toHaveLength(1);
    });

    it('parses JSON body and passes typed payload and URL when invoked directly with Web Request', async () => {
      interface UpdatePayload {
        values: string[][];
      }

      let capturedBody: UpdatePayload | undefined;
      let capturedUrl: URL | undefined;

      const callback = replyWithJsonBody<UpdatePayload>((body, url) => {
        capturedBody = body;
        capturedUrl = url;
        return { updatedRows: body.values.length };
      });

      const request = new Request(
        'https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/A1:B2?valueInputOption=USER_ENTERED',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ values: [['a', 'b'], ['c', 'd']] }),
        },
      );

      const result = await callback(request);

      expect(result).toEqual({ updatedRows: 2 });
      expect(capturedBody).toEqual({ values: [['a', 'b'], ['c', 'd']] });
      expect(capturedUrl).toBeInstanceOf(URL);
      expect(capturedUrl?.searchParams.get('valueInputOption')).toBe('USER_ENTERED');
    });

    it('parses JSON body asynchronously end-to-end through a real nock v15 interceptor', async () => {
      const scope = nock('https://example.test')
        .post('/records')
        .query({ dryRun: 'false' })
        .reply(
          201,
          replyWithJsonBody<{ name: string; count: number }>((body, url) => ({
            created: body.name,
            doubled: body.count * 2,
            dryRun: url.searchParams.get('dryRun'),
          })),
        );

      const response = await fetch('https://example.test/records?dryRun=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'widget', count: 3 }),
      });

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toEqual({
        created: 'widget',
        doubled: 6,
        dryRun: 'false',
      });
      expect(scope.isDone()).toBe(true);
    });
  });

  describe('replyWithRawBody', () => {
    it('returns a single-argument callback (fn.length === 1)', () => {
      const callback = replyWithRawBody((body) => ({ size: body.length }));
      expect(callback).toHaveLength(1);
    });

    it('reads binary Buffer and passes URL when invoked directly with Web Request', async () => {
      let capturedBody: Buffer | undefined;
      let capturedUrl: URL | undefined;

      const callback = replyWithRawBody((body, url) => {
        capturedBody = body;
        capturedUrl = url;
        return { bytes: body.length };
      });

      const payload = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x80]);
      const request = new Request(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(payload),
        },
      );

      const result = await callback(request);

      expect(result).toEqual({ bytes: payload.length });
      expect(Buffer.isBuffer(capturedBody)).toBe(true);
      expect(capturedBody?.equals(payload)).toBe(true);
      expect(capturedUrl).toBeInstanceOf(URL);
      expect(capturedUrl?.searchParams.get('uploadType')).toBe('multipart');
    });

    it('captures exact uploaded Buffer end-to-end through a real nock v15 interceptor', async () => {
      const binaryPayload = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
      let receivedHex: string | undefined;

      const scope = nock('https://example.test')
        .post('/upload')
        .query({ uploadType: 'media' })
        .reply(
          200,
          replyWithRawBody((body, url) => {
            receivedHex = body.toString('hex');
            return {
              length: body.length,
              uploadType: url.searchParams.get('uploadType'),
            };
          }),
        );

      const response = await fetch('https://example.test/upload?uploadType=media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(binaryPayload),
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        length: binaryPayload.length,
        uploadType: 'media',
      });
      expect(receivedHex).toBe(binaryPayload.toString('hex'));
      expect(scope.isDone()).toBe(true);
    });
  });
});
