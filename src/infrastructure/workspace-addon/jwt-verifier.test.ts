import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GoogleJwtVerifier, GoogleUserIdTokenVerifier } from './jwt-verifier';
import type { OAuth2Client, LoginTicket, TokenPayload } from 'google-auth-library';

describe('GoogleJwtVerifier', () => {
  let mockOAuthClient: OAuth2Client;

  beforeEach(() => {
    mockOAuthClient = {
      verifyIdToken: vi.fn(),
    } as unknown as OAuth2Client;
  });

  it('returns valid when token is verified successfully', async () => {
    const mockPayload: TokenPayload = {
      iss: 'https://accounts.google.com',
      sub: '12345',
      aud: 'https://example.com/workspace/action',
      iat: 123456,
      exp: 234567,
      email: 'user@example.com',
    };

    const mockTicket = {
      getPayload: () => mockPayload,
    } as LoginTicket;

    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockResolvedValue(mockTicket);

    const verifier = new GoogleJwtVerifier({ client: mockOAuthClient });
    const result = await verifier.verifyToken('Bearer valid-id-token');

    expect(result.isValid).toBe(true);
    expect(result.payload).toEqual(mockPayload);
    expect(mockOAuthClient.verifyIdToken).toHaveBeenCalledWith({
      idToken: 'valid-id-token',
      audience: undefined,
    });
  });

  it('rejects when Authorization header is missing', async () => {
    const verifier = new GoogleJwtVerifier({ client: mockOAuthClient });
    const result = await verifier.verifyToken();

    expect(result.isValid).toBe(false);
    expect(result.error).toBe('Missing Authorization header');
  });

  it('rejects when Authorization header is not Bearer format', async () => {
    const verifier = new GoogleJwtVerifier({ client: mockOAuthClient });
    const result = await verifier.verifyToken('Basic user:pass');

    expect(result.isValid).toBe(false);
    expect(result.error).toContain('Expected Bearer <token>');
  });

  it('rejects when verifyIdToken throws verification error', async () => {
    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Token used too early or expired')
    );

    const verifier = new GoogleJwtVerifier({ client: mockOAuthClient });
    const result = await verifier.verifyToken('Bearer expired-token');

    expect(result.isValid).toBe(false);
    expect(result.error).toContain('Token used too early or expired');
  });

  it('skips verification when skipVerification is set to true', async () => {
    const verifier = new GoogleJwtVerifier({
      client: mockOAuthClient,
      skipVerification: true,
    });

    const result = await verifier.verifyToken();
    expect(result.isValid).toBe(true);
    expect(result.payload?.email).toBe('dev@example.com');
    expect(mockOAuthClient.verifyIdToken).not.toHaveBeenCalled();
  });
});

describe('GoogleUserIdTokenVerifier', () => {
  let mockOAuthClient: OAuth2Client;

  beforeEach(() => {
    mockOAuthClient = {
      verifyIdToken: vi.fn(),
    } as unknown as OAuth2Client;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('verifies raw JWT without Bearer prefix when aud matches expectedAudience and sub is non-empty', async () => {
    const mockPayload: TokenPayload = {
      iss: 'https://accounts.google.com',
      sub: 'user-sub-999',
      aud: 'oauth-client-id.apps.googleusercontent.com',
      iat: 123456,
      exp: 234567,
      email: 'alice@example.com',
    };
    const mockTicket = { getPayload: () => mockPayload } as LoginTicket;
    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockResolvedValue(mockTicket);

    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
      expectedAudience: 'oauth-client-id.apps.googleusercontent.com',
    });

    const result = await verifier.verifyUserIdToken('raw.jwt.token');

    expect(result).toEqual({
      isValid: true,
      sub: 'user-sub-999',
      email: 'alice@example.com',
    });
    expect(mockOAuthClient.verifyIdToken).toHaveBeenCalledWith({
      idToken: 'raw.jwt.token',
      audience: 'oauth-client-id.apps.googleusercontent.com',
    });
  });

  it('rejects tokens with a Bearer prefix', async () => {
    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
      expectedAudience: 'oauth-client-id.apps.googleusercontent.com',
    });

    const result = await verifier.verifyUserIdToken('Bearer raw.jwt.token');
    expect(result.isValid).toBe(false);
    expect(mockOAuthClient.verifyIdToken).not.toHaveBeenCalled();
  });

  it('rejects empty, whitespace-only, or undefined tokens', async () => {
    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
      expectedAudience: 'oauth-client-id.apps.googleusercontent.com',
    });

    expect((await verifier.verifyUserIdToken(undefined)).isValid).toBe(false);
    expect((await verifier.verifyUserIdToken('')).isValid).toBe(false);
    expect((await verifier.verifyUserIdToken('   ')).isValid).toBe(false);
    expect(mockOAuthClient.verifyIdToken).not.toHaveBeenCalled();
  });

  it('fails closed when WORKSPACE_ADDON_OAUTH_CLIENT_ID / expectedAudience is unconfigured', async () => {
    vi.stubEnv('WORKSPACE_ADDON_OAUTH_CLIENT_ID', '');
    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
    });

    const result = await verifier.verifyUserIdToken('raw.jwt.token');
    expect(result.isValid).toBe(false);
    expect(result.error).toContain('WORKSPACE_ADDON_OAUTH_CLIENT_ID');
    expect(mockOAuthClient.verifyIdToken).not.toHaveBeenCalled();
  });

  it('rejects when payload has missing/empty sub or mismatched/missing aud', async () => {
    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
      expectedAudience: 'oauth-client-id.apps.googleusercontent.com',
    });

    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        sub: '',
        aud: 'oauth-client-id.apps.googleusercontent.com',
        iat: 1,
        exp: 2,
      }),
    } as LoginTicket);
    expect((await verifier.verifyUserIdToken('raw.jwt.token')).isValid).toBe(false);

    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        sub: 'user-sub-999',
        aud: 'wrong-client-id',
        iat: 1,
        exp: 2,
      }),
    } as LoginTicket);
    expect((await verifier.verifyUserIdToken('raw.jwt.token')).isValid).toBe(false);
  });

  it('rejects when verifyIdToken throws (expired or invalid signature)', async () => {
    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Token used too late')
    );

    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
      expectedAudience: 'oauth-client-id.apps.googleusercontent.com',
    });

    const result = await verifier.verifyUserIdToken('expired.jwt.token');
    expect(result.isValid).toBe(false);
    expect(result.error).toContain('Token used too late');
  });

  it('reads expectedAudience from WORKSPACE_ADDON_OAUTH_CLIENT_ID env var by default', async () => {
    vi.stubEnv('WORKSPACE_ADDON_OAUTH_CLIENT_ID', 'env-client-id.apps.googleusercontent.com');
    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      getPayload: () => ({
        iss: 'https://accounts.google.com',
        sub: 'user-env-1',
        aud: 'env-client-id.apps.googleusercontent.com',
        iat: 1,
        exp: 2,
      }),
    } as LoginTicket);

    const verifier = new GoogleUserIdTokenVerifier({ client: mockOAuthClient });
    const result = await verifier.verifyUserIdToken('raw.jwt.token');

    expect(result.isValid).toBe(true);
    expect(result.sub).toBe('user-env-1');
  });

  it('trims verified email and omits email when empty or whitespace-only', async () => {
    (mockOAuthClient.verifyIdToken as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        getPayload: () => ({
          iss: 'https://accounts.google.com',
          sub: 'user-trim-1',
          aud: 'oauth-client-id.apps.googleusercontent.com',
          email: '  alice@example.com  ',
          iat: 1,
          exp: 2,
        }),
      } as LoginTicket)
      .mockResolvedValueOnce({
        getPayload: () => ({
          iss: 'https://accounts.google.com',
          sub: 'user-trim-2',
          aud: 'oauth-client-id.apps.googleusercontent.com',
          email: '   ',
          iat: 1,
          exp: 2,
        }),
      } as LoginTicket);

    const verifier = new GoogleUserIdTokenVerifier({
      client: mockOAuthClient,
      expectedAudience: 'oauth-client-id.apps.googleusercontent.com',
    });

    const trimmedResult = await verifier.verifyUserIdToken('raw.jwt.1');
    expect(trimmedResult.isValid).toBe(true);
    expect(trimmedResult.email).toBe('alice@example.com');

    const emptyResult = await verifier.verifyUserIdToken('raw.jwt.2');
    expect(emptyResult.isValid).toBe(true);
    expect(emptyResult.email).toBeUndefined();
    expect('email' in emptyResult).toBe(false);
  });
});
