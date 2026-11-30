/**
 * Build a single-argument `nock` v15 `.reply()` callback that passes the
 * request's `pathname + search` string and parsed `URL` to `handler`.
 */
export function replyWithUri<TResult>(
  handler: (uri: string, url: URL) => TResult,
): (request: Request) => TResult {
  return (request: Request): TResult => {
    const url = new URL(request.url);
    return handler(url.pathname + url.search, url);
  };
}

/**
 * Build a single-argument `nock` v15 `.reply()` callback that asynchronously
 * parses `request.json()` as `TBody` and passes `(body, url)` to `handler`.
 */
export function replyWithJsonBody<
  TBody = Record<string, unknown>,
  TResult = unknown,
>(
  handler: (body: TBody, url: URL) => TResult | Promise<TResult>,
): (request: Request) => Promise<TResult> {
  return async (request: Request): Promise<TResult> => {
    const url = new URL(request.url);
    const body = (await request.json()) as TBody;
    return await handler(body, url);
  };
}

/**
 * Build a single-argument `nock` v15 `.reply()` callback that asynchronously
 * reads the request body into a Node `Buffer` and passes `(body, url)` to `handler`.
 */
export function replyWithRawBody<TResult>(
  handler: (body: Buffer, url: URL) => TResult | Promise<TResult>,
): (request: Request) => Promise<TResult> {
  return async (request: Request): Promise<TResult> => {
    const url = new URL(request.url);
    const body = Buffer.from(await request.arrayBuffer());
    return await handler(body, url);
  };
}
