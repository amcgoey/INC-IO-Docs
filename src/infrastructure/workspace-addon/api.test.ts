import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHttpServer, type HttpServer, type HttpHandler } from '../http';
import {
  registerWorkspaceAddonRoutes,
  type WorkspaceAuthVerifierPort,
  type WorkspaceUserIdTokenVerifierPort,
  type WorkspaceUiOrchestratorPort,
} from './api';

describe('Workspace Add-on Infrastructure API', () => {
  let mockAuthVerifier: WorkspaceAuthVerifierPort;
  let mockUiOrchestrator: WorkspaceUiOrchestratorPort;

  beforeEach(() => {
    mockAuthVerifier = {
      verifyToken: vi.fn().mockImplementation(async (authHeader?: string) => {
        if (!authHeader) {
          return { isValid: false, error: 'Authorization header missing' };
        }
        if (authHeader === 'Bearer valid-token') {
          return { isValid: true, payload: { email: 'user@example.com' } };
        }
        return { isValid: false, error: 'Invalid token signature' };
      }),
    };

    mockUiOrchestrator = {
      processUiEvent: vi.fn().mockResolvedValue({
        action: {
          navigations: [
            {
              pushCard: {
                header: { title: 'Test Card' },
                sections: [],
              },
            },
          ],
        },
      }),
    };
  });

  describe('POST /workspace/drive-items-selected', () => {
    it('returns 401 Unauthorized if authorization header is missing', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/drive-items-selected',
      });

      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Unauthorized');
      expect(body.message).toBe('Authorization header missing');
    });

    it('returns 401 Unauthorized if token is invalid', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer invalid-token',
        },
      });

      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Unauthorized');
      expect(body.message).toBe('Invalid token signature');
    });

    it('delegates to uiOrchestrator when valid token provided', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          drive: {
            selectedItems: [{ id: 'file-123', title: 'sample.pdf' }],
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockUiOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedItems: [{ id: 'file-123', title: 'sample.pdf' }],
        })
      );
      const body = JSON.parse(response.payload);
      expect(body.action.navigations[0].pushCard.header.title).toBe('Test Card');
    });

    it('injects appBaseUrl into WorkspaceExecutionContext when host headers are omitted', async () => {
      const routes: Record<string, HttpHandler> = {};
      const mockServer = {
        registerRoute: vi.fn().mockImplementation((route) => {
          routes[route.url] = route.handler;
        }),
        start: vi.fn(),
        close: vi.fn(),
        inject: vi.fn(),
      } as unknown as HttpServer;

      registerWorkspaceAddonRoutes(mockServer, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
        appBaseUrl: 'https://injected.example.com',
      });

      const handler = routes['/workspace/drive-items-selected'];
      const response = await handler({
        headers: {
          authorization: 'Bearer valid-token',
        },
        body: {
          drive: {
            selectedItems: [{ id: 'file-123', title: 'sample.pdf' }],
          },
        },
      });

      expect(response.status).toBe(200);
      expect(mockUiOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: 'https://injected.example.com',
        })
      );
    });

    it('returns 200 with native error card when process throws an unexpected error', async () => {
      const server = createHttpServer();
      const faultyOrchestrator: WorkspaceUiOrchestratorPort = {
        processUiEvent: vi.fn().mockRejectedValue(new Error('Rendering pipeline failed')),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: faultyOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          drive: { selectedItems: [{ id: 'file-123' }] },
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.action.navigations[0].pushCard.header.title).toBe('Error');
    });
  });

  describe('POST /workspace/homepage', () => {
    it('returns a valid card on homepage trigger', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: {
          authorization: 'Bearer valid-token',
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockUiOrchestrator.processUiEvent).toHaveBeenCalled();
    });
  });

  describe('POST /workspace/on-form-change', () => {
    it('blindly routes form change event to uiOrchestrator', async () => {
      const server = createHttpServer();
      const updateOrchestrator: WorkspaceUiOrchestratorPort = {
        processUiEvent: vi.fn().mockResolvedValue({
          action: {
            navigations: [
              {
                updateCard: {
                  header: { title: 'Updated Card' },
                  sections: [],
                },
              },
            ],
          },
        }),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: updateOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/on-form-change',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          commonEventObject: {
            formInputs: {
              SelectDocumentType: { stringInputs: { value: ['communication-project'] } },
              contact: { stringInputs: { value: ['Alice'] } },
            },
            parameters: {
              action: 'onFormChange',
            },
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(updateOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actionName: 'onFormChange',
          formData: {
            SelectDocumentType: 'communication-project',
            contact: 'Alice',
          },
        })
      );
      const body = JSON.parse(response.payload);
      expect(body.action.navigations[0].updateCard.header.title).toBe('Updated Card');
    });
  });

  describe('POST /workspace/action', () => {
    it('blindly routes processDocument action to uiOrchestrator', async () => {
      const server = createHttpServer();
      const actionOrchestrator: WorkspaceUiOrchestratorPort = {
        processUiEvent: vi.fn().mockResolvedValue({
          action: {
            navigations: [
              {
                pushCard: {
                  header: { title: 'Communication Project Filed' },
                  sections: [{ widgets: [{ textParagraph: { text: 'Filed.' } }] }],
                },
              },
            ],
          },
        }),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: actionOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          commonEventObject: {
            parameters: {
              action: 'processDocument',
            },
            formInputs: {
              SelectDocumentType: { stringInputs: { value: ['communication-project'] } },
              contact: { stringInputs: { value: ['Bob'] } },
            },
          },
          drive: {
            selectedItems: [{ id: 'file-123', title: 'contract.pdf' }],
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(actionOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actionName: 'processDocument',
          formData: {
            SelectDocumentType: 'communication-project',
            contact: 'Bob',
          },
          selectedItems: [{ id: 'file-123', title: 'contract.pdf' }],
        })
      );
      const body = JSON.parse(response.payload);
      expect(body.action.navigations[0].pushCard.header.title).toBe('Communication Project Filed');
    });
  });

  describe('POST /workspace/gmail-contextual', () => {
    it('returns 401 Unauthorized if authorization header is missing', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/gmail-contextual',
      });

      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Unauthorized');
      expect(body.message).toBe('Authorization header missing');
    });

    it('returns 401 Unauthorized if token is invalid', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: {
          authorization: 'Bearer invalid-token',
        },
      });

      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.payload);
      expect(body.error).toBe('Unauthorized');
      expect(body.message).toBe('Invalid token signature');
    });

    it('delegates to uiOrchestrator with extracted gmail context when valid token provided', async () => {
      const server = createHttpServer();
      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          hostApp: 'GMAIL',
          gmail: {
            messageId: 'msg-123',
            threadId: 'th-456',
            accessToken: 'gmail-token',
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockUiOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          hostApp: 'GMAIL',
          gmail: {
            messageId: 'msg-123',
            threadId: 'th-456',
            accessToken: 'gmail-token',
          },
          userOAuthToken: 'gmail-token',
        })
      );
    });

    it('returns fallback error card on handler exception', async () => {
      const server = createHttpServer();
      const failingOrchestrator: WorkspaceUiOrchestratorPort = {
        processUiEvent: vi.fn().mockRejectedValue(new Error('Gmail failure')),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: failingOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: {
          authorization: 'Bearer valid-token',
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.action.navigations[0].pushCard.sections[0].widgets[0].textParagraph.text).toContain(
        'Gmail failure'
      );
    });
  });

  describe('Dual-token userIdToken verification and principalKey boundary', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('verifies userIdToken separately, attaches user:<sub> principalKey and endpoint, and scrubs raw token', async () => {
      const server = createHttpServer();
      const mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort = {
        verifyUserIdToken: vi.fn().mockResolvedValue({
          isValid: true,
          sub: 'google-sub-42',
          email: 'alice@example.com',
        }),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          userEmail: 'alice@example.com',
          authorizationEventObject: {
            userOAuthToken: 'ya29.oauth-token',
            userIdToken: 'raw.user.id.token',
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockAuthVerifier.verifyToken).toHaveBeenCalledWith('Bearer valid-token');
      expect(mockUserIdTokenVerifier.verifyUserIdToken).toHaveBeenCalledWith('raw.user.id.token');
      expect(mockUiOrchestrator.processUiEvent).toHaveBeenCalledTimes(1);

      const passedContext = (mockUiOrchestrator.processUiEvent as ReturnType<typeof vi.fn>).mock
        .calls[0]?.[0] as Record<string, unknown>;
      expect(passedContext.principalKey).toBe('user:google-sub-42');
      expect(passedContext.endpoint).toBe('/workspace/action');
      expect('rawEvent' in passedContext).toBe(false);
      expect(JSON.stringify(passedContext)).not.toContain('raw.user.id.token');
    });

    it('treats absent userIdToken as pass-through (principalKey = undefined) without fallback', async () => {
      const server = createHttpServer();
      const mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort = {
        verifyUserIdToken: vi.fn(),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          userEmail: 'alice@example.com',
          authorizationEventObject: {
            userOAuthToken: 'ya29.oauth-token',
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockUserIdTokenVerifier.verifyUserIdToken).not.toHaveBeenCalled();
      const passedContext = (mockUiOrchestrator.processUiEvent as ReturnType<typeof vi.fn>).mock
        .calls[0]?.[0] as Record<string, unknown>;
      expect(passedContext.principalKey).toBeUndefined();
      expect(passedContext.endpoint).toBe('/workspace/homepage');
    });

    it.each([
      ['non-string number', 12345],
      ['null', null],
      ['object', { token: 'x' }],
      ['empty string', ''],
      ['whitespace-only string', '   \t  '],
    ])('returns 401 Unauthorized for malformed userIdToken (%s) before TypeBox fallback', async (_label, badToken) => {
      const server = createHttpServer();
      const mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort = {
        verifyUserIdToken: vi.fn(),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/on-form-change',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          authorizationEventObject: {
            userIdToken: badToken,
          },
        },
      });

      expect(response.statusCode).toBe(401);
      expect(mockUiOrchestrator.processUiEvent).not.toHaveBeenCalled();
    });

    it('returns 401 Unauthorized when userIdTokenVerifier rejects the token or returns empty sub', async () => {
      const server = createHttpServer();
      const mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort = {
        verifyUserIdToken: vi.fn().mockResolvedValue({
          isValid: false,
          error: 'Wrong audience',
        }),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      const response = await server.inject({
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-token',
        },
        payload: {
          authorizationEventObject: {
            userIdToken: 'bad.jwt.token',
          },
        },
      });

      expect(response.statusCode).toBe(401);
      expect(JSON.parse(response.payload).message).toBe('Wrong audience');
      expect(mockUiOrchestrator.processUiEvent).not.toHaveBeenCalled();
    });

    it('derives deterministic dev principalKey from event identity under SKIP_JWT_VERIFICATION=true', async () => {
      vi.stubEnv('SKIP_JWT_VERIFICATION', 'true');
      const server = createHttpServer();

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: { authorization: 'Bearer valid-token' },
        payload: { userId: 'local-123', userEmail: 'local@example.com' },
      });
      await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: { authorization: 'Bearer valid-token' },
        payload: { userEmail: 'email-only@example.com' },
      });
      await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: { authorization: 'Bearer valid-token' },
        payload: {},
      });

      const calls = (mockUiOrchestrator.processUiEvent as ReturnType<typeof vi.fn>).mock.calls;
      expect((calls[0]?.[0] as Record<string, unknown>).principalKey).toBe('dev:local-123');
      expect((calls[1]?.[0] as Record<string, unknown>).principalKey).toBe(
        'dev:email-only@example.com'
      );
      expect((calls[2]?.[0] as Record<string, unknown>).principalKey).toBe('dev:dev-user-id');
    });

    it('forwards trimmed verified userIdToken email into context.userEmail, falling back to event.userEmail when absent', async () => {
      const server = createHttpServer();
      const mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort = {
        verifyUserIdToken: vi
          .fn()
          .mockResolvedValueOnce({
            isValid: true,
            sub: 'user-1',
            email: '  verified@example.com  ',
          })
          .mockResolvedValueOnce({
            isValid: true,
            sub: 'user-2',
            email: '   ',
          })
          .mockResolvedValueOnce({
            isValid: true,
            sub: 'user-3',
          }),
      };

      registerWorkspaceAddonRoutes(server, {
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        uiOrchestrator: mockUiOrchestrator,
      });

      await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: { authorization: 'Bearer valid-token' },
        payload: {
          userEmail: 'event@example.com',
          authorizationEventObject: { userIdToken: 'jwt-1' },
        },
      });
      await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: { authorization: 'Bearer valid-token' },
        payload: {
          userEmail: 'fallback@example.com',
          authorizationEventObject: { userIdToken: 'jwt-2' },
        },
      });
      await server.inject({
        method: 'POST',
        url: '/workspace/homepage',
        headers: { authorization: 'Bearer valid-token' },
        payload: {
          authorizationEventObject: { userIdToken: 'jwt-3' },
        },
      });

      const calls = (mockUiOrchestrator.processUiEvent as ReturnType<typeof vi.fn>).mock.calls;
      expect((calls[0]?.[0] as Record<string, unknown>).userEmail).toBe('verified@example.com');
      expect((calls[1]?.[0] as Record<string, unknown>).userEmail).toBe('fallback@example.com');
      expect((calls[2]?.[0] as Record<string, unknown>).userEmail).toBeUndefined();
    });
  });
});
