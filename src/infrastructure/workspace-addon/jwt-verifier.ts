import { OAuth2Client } from 'google-auth-library';

export interface VerifyJwtResult {
  isValid: boolean;
  payload?: Record<string, unknown> | undefined;
  error?: string | undefined;
}

export interface GoogleJwtVerifierOptions {
  client?: OAuth2Client | undefined;
  expectedAudience?: string | string[] | undefined;
  skipVerification?: boolean | undefined;
}

export class GoogleJwtVerifier {
  private readonly client: OAuth2Client;
  private readonly expectedAudience?: string | string[] | undefined;
  private readonly skipVerification: boolean;

  constructor(options: GoogleJwtVerifierOptions = {}) {
    this.client = options.client ?? new OAuth2Client();
    this.expectedAudience = options.expectedAudience;
    this.skipVerification = options.skipVerification ?? (process.env.SKIP_JWT_VERIFICATION === 'true');
  }

  async verifyToken(authHeader?: string): Promise<VerifyJwtResult> {
    if (this.skipVerification) {
      return {
        isValid: true,
        payload: { email: 'dev@example.com', sub: 'dev-user-id' },
      };
    }

    if (!authHeader) {
      return {
        isValid: false,
        error: 'Missing Authorization header',
      };
    }

    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return {
        isValid: false,
        error: 'Invalid Authorization header format. Expected Bearer <token>',
      };
    }

    const token = match[1];

    try {
      const verifyOptions: { idToken: string; audience?: string | string[] } = {
        idToken: token,
      };
      if (this.expectedAudience !== undefined) {
        verifyOptions.audience = this.expectedAudience;
      }

      const ticket = await this.client.verifyIdToken(verifyOptions);

      const payload = ticket.getPayload();
      if (!payload) {
        return {
          isValid: false,
          error: 'ID token verification returned empty payload',
        };
      }

      return {
        isValid: true,
        payload: payload as unknown as Record<string, unknown>,
      };
    } catch (error) {
      return {
        isValid: false,
        error: `JWT verification failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}

export interface VerifyUserIdTokenResult {
  isValid: boolean;
  sub?: string | undefined;
  email?: string | undefined;
  error?: string | undefined;
}

interface GoogleUserIdTokenVerifierOptions {
  client?: OAuth2Client | undefined;
  expectedAudience?: string | undefined;
  skipVerification?: boolean | undefined;
}

/**
 * Verifies raw Google Workspace Add-on `authorizationEventObject.userIdToken` JWTs
 * pinned to `WORKSPACE_ADDON_OAUTH_CLIENT_ID`.
 */
export class GoogleUserIdTokenVerifier {
  private readonly client: OAuth2Client;
  private readonly expectedAudience?: string | undefined;
  private readonly skipVerification: boolean;

  constructor(options: GoogleUserIdTokenVerifierOptions = {}) {
    this.client = options.client ?? new OAuth2Client();
    const rawAudience = options.expectedAudience ?? process.env.WORKSPACE_ADDON_OAUTH_CLIENT_ID;
    this.expectedAudience =
      typeof rawAudience === 'string' && rawAudience.trim() !== '' ? rawAudience.trim() : undefined;
    this.skipVerification =
      options.skipVerification ?? (process.env.SKIP_JWT_VERIFICATION === 'true');
  }

  async verifyUserIdToken(userIdToken?: string): Promise<VerifyUserIdTokenResult> {
    if (this.skipVerification) {
      return {
        isValid: true,
        sub: 'dev-user-id',
        email: 'dev@example.com',
      };
    }

    if (!this.expectedAudience) {
      return {
        isValid: false,
        error: 'WORKSPACE_ADDON_OAUTH_CLIENT_ID is not configured',
      };
    }

    if (typeof userIdToken !== 'string' || userIdToken.trim() === '') {
      return {
        isValid: false,
        error: 'Missing or empty userIdToken',
      };
    }

    if (/^Bearer\s+/i.test(userIdToken) || /\s/.test(userIdToken)) {
      return {
        isValid: false,
        error: 'Invalid userIdToken format: expected raw JWT without Bearer prefix',
      };
    }

    try {
      const ticket = await this.client.verifyIdToken({
        idToken: userIdToken,
        audience: this.expectedAudience,
      });

      const payload = ticket.getPayload();
      if (!payload) {
        return {
          isValid: false,
          error: 'userIdToken verification returned empty payload',
        };
      }

      const aud = typeof payload.aud === 'string' ? payload.aud.trim() : '';
      if (!aud || aud !== this.expectedAudience) {
        return {
          isValid: false,
          error: 'userIdToken audience mismatch or missing aud claim',
        };
      }

      const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
      if (!sub) {
        return {
          isValid: false,
          error: 'userIdToken missing non-empty sub claim',
        };
      }

      const email = typeof payload.email === 'string' ? payload.email.trim() : '';

      return {
        isValid: true,
        sub,
        ...(email ? { email } : {}),
      };
    } catch (error) {
      return {
        isValid: false,
        error: `userIdToken verification failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}
