import type { HttpServer, HttpRequest, HttpResponse } from '../http';
import {
  buildErrorCard,
} from './ui-blocks';
import {
  extractWorkspaceExecutionContext,
  type WorkspaceExecutionContext,
} from './context';
import {
  GoogleUserIdTokenVerifier,
  type VerifyUserIdTokenResult,
} from './jwt-verifier';

export interface WorkspaceAuthVerifier {
  verifyToken(authHeader?: string): Promise<{ isValid: boolean; error?: string | undefined; payload?: unknown }>;
}
export type WorkspaceAuthVerifierPort = WorkspaceAuthVerifier;

export interface WorkspaceUserIdTokenVerifierPort {
  verifyUserIdToken(userIdToken?: string): Promise<VerifyUserIdTokenResult>;
}

export interface WorkspaceUiOrchestratorPort {
  processUiEvent(context: WorkspaceExecutionContext): Promise<unknown>;
}

export type WorkspaceUiHandler = (context: WorkspaceExecutionContext) => Promise<unknown>;

export interface WorkspaceAddonApiOptions {
  authVerifier: WorkspaceAuthVerifierPort;
  userIdTokenVerifier?: WorkspaceUserIdTokenVerifierPort | undefined;
  uiOrchestrator: WorkspaceUiOrchestratorPort | WorkspaceUiHandler;
  appBaseUrl?: string | undefined;
}

function deriveDevPrincipalKey(bodyObj: Record<string, unknown> | undefined): string {
  const userId =
    typeof bodyObj?.['userId'] === 'string' && bodyObj['userId'].trim() !== ''
      ? bodyObj['userId'].trim()
      : undefined;
  const userEmail =
    typeof bodyObj?.['userEmail'] === 'string' && bodyObj['userEmail'].trim() !== ''
      ? bodyObj['userEmail'].trim()
      : undefined;
  return `dev:${userId ?? userEmail ?? 'dev-user-id'}`;
}

async function resolvePrincipalKey(
  body: unknown,
  verifier: WorkspaceUserIdTokenVerifierPort,
  hasCustomVerifier: boolean
): Promise<
  | { ok: true; principalKey: string | undefined; verifiedEmail?: string | undefined }
  | { ok: false; message: string }
> {
  const skipJwtVerification = process.env.SKIP_JWT_VERIFICATION === 'true';
  const bodyObj =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : undefined;
  const authEventObj =
    bodyObj &&
    bodyObj['authorizationEventObject'] !== null &&
    typeof bodyObj['authorizationEventObject'] === 'object' &&
    !Array.isArray(bodyObj['authorizationEventObject'])
      ? (bodyObj['authorizationEventObject'] as Record<string, unknown>)
      : undefined;

  const rawUserIdToken =
    authEventObj !== undefined && 'userIdToken' in authEventObj
      ? authEventObj['userIdToken']
      : undefined;

  if (rawUserIdToken === undefined) {
    return {
      ok: true,
      principalKey: skipJwtVerification ? deriveDevPrincipalKey(bodyObj) : undefined,
    };
  }

  if (typeof rawUserIdToken !== 'string' || rawUserIdToken.trim() === '') {
    return {
      ok: false,
      message: 'Invalid userIdToken: expected non-empty string',
    };
  }

  if (skipJwtVerification && !hasCustomVerifier) {
    return {
      ok: true,
      principalKey: deriveDevPrincipalKey(bodyObj),
    };
  }

  const result = await verifier.verifyUserIdToken(rawUserIdToken);
  if (!result.isValid || typeof result.sub !== 'string' || result.sub.trim() === '') {
    return {
      ok: false,
      message: result.error ?? 'Invalid userIdToken',
    };
  }

  const verifiedEmail =
    typeof result.email === 'string' && result.email.trim() !== ''
      ? result.email.trim()
      : undefined;

  return {
    ok: true,
    principalKey: `user:${result.sub.trim()}`,
    ...(verifiedEmail !== undefined ? { verifiedEmail } : {}),
  };
}

function withAuthentication(
  authVerifier: WorkspaceAuthVerifier,
  handler: (request: HttpRequest) => Promise<HttpResponse>
): (request: HttpRequest) => Promise<HttpResponse> {
  return async (request: HttpRequest): Promise<HttpResponse> => {
    try {
      const authHeader = request.headers?.['authorization'] as string | undefined;
      const authResult = await authVerifier.verifyToken(authHeader);

      if (!authResult.isValid) {
        return {
          status: 401,
          body: {
            error: 'Unauthorized',
            message: authResult.error ?? 'Invalid authentication token',
          },
        };
      }

      return await handler(request);
    } catch (error) {
      return {
        status: 500,
        body: {
          error: 'Internal Server Error',
          message: error instanceof Error ? error.message : 'Authentication processing error',
        },
      };
    }
  };
}

export function registerWorkspaceAddonRoutes(
  router: HttpServer,
  opts: WorkspaceAddonApiOptions
): void {
  const { authVerifier, uiOrchestrator, appBaseUrl } = opts;
  const hasCustomUserIdTokenVerifier = opts.userIdTokenVerifier !== undefined;
  const userIdTokenVerifier = opts.userIdTokenVerifier ?? new GoogleUserIdTokenVerifier();

  const handleUiRoute = (endpointName: string) =>
    withAuthentication(authVerifier, async (request) => {
      const principalResult = await resolvePrincipalKey(
        request.body,
        userIdTokenVerifier,
        hasCustomUserIdTokenVerifier
      );
      if (!principalResult.ok) {
        return {
          status: 401,
          body: {
            error: 'Unauthorized',
            message: principalResult.message,
          },
        };
      }

      try {
        const traceHeader = request.headers?.['x-cloud-trace-context'] as string | undefined;
        const context: WorkspaceExecutionContext = extractWorkspaceExecutionContext(
          request.body,
          traceHeader,
          request.headers,
          appBaseUrl,
          {
            principalKey: principalResult.principalKey,
            ...(principalResult.verifiedEmail !== undefined
              ? { verifiedEmail: principalResult.verifiedEmail }
              : {}),
            endpoint: endpointName,
          }
        );
        const handler =
          typeof uiOrchestrator === 'function'
            ? uiOrchestrator
            : (ctx: WorkspaceExecutionContext) => uiOrchestrator.processUiEvent(ctx);
        const result = await handler(context);
        return {
          status: 200,
          body: result,
        };
      } catch (error) {
        return {
          status: 200,
          body: buildErrorCard(
            error instanceof Error ? error.message : `Unknown error in ${endpointName}`
          ),
        };
      }
    });

  router.registerRoute({
    method: 'POST',
    url: '/workspace/drive-items-selected',
    handler: handleUiRoute('/workspace/drive-items-selected'),
  });

  router.registerRoute({
    method: 'POST',
    url: '/workspace/gmail-contextual',
    handler: handleUiRoute('/workspace/gmail-contextual'),
  });

  router.registerRoute({
    method: 'POST',
    url: '/workspace/homepage',
    handler: handleUiRoute('/workspace/homepage'),
  });

  router.registerRoute({
    method: 'POST',
    url: '/workspace/on-form-change',
    handler: handleUiRoute('/workspace/on-form-change'),
  });

  router.registerRoute({
    method: 'POST',
    url: '/workspace/action',
    handler: handleUiRoute('/workspace/action'),
  });
}
