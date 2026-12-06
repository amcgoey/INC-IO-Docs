import { describe, it, expect, afterEach } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import {
  extractWorkspaceExecutionContext,
  extractBaseUrl,
  AppBaseUrlEnvSchema,
  WorkspaceRequestHeadersSchema,
} from './context';

describe('Workspace Add-on Context', () => {
  describe('extractWorkspaceExecutionContext', () => {
    it('extracts formData and actionName from commonEventObject', () => {
      const rawPayload = {
        commonEventObject: {
          formInputs: {
            SelectDocumentType: {
              stringInputs: {
                value: ['invoice'],
              },
            },
            title: {
              stringInputs: {
                value: ['My Invoice'],
              },
            },
            simpleField: 'simpleValue',
          },
          parameters: {
            action: 'onFormChange',
          },
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload, 'trace-123');

      expect(context.formData).toEqual({
        SelectDocumentType: 'invoice',
        title: 'My Invoice',
        simpleField: 'simpleValue',
      });
      expect(context.actionName).toBe('onFormChange');
      expect(context.traceId).toBe('trace-123');
    });

    it('preserves multi-element stringInputs.value as string[] in formData', () => {
      const rawPayload = {
        commonEventObject: {
          formInputs: {
            multiSelectField: {
              stringInputs: {
                value: ['item-1', 'item-2', 'item-3'],
              },
            },
            singleField: {
              stringInputs: {
                value: ['item-single'],
              },
            },
            emptyField: {
              stringInputs: {
                value: [],
              },
            },
            undefinedValueField: {
              stringInputs: {},
            },
          },
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);

      expect(context.formData).toEqual({
        multiSelectField: ['item-1', 'item-2', 'item-3'],
        singleField: 'item-single',
        emptyField: '',
        undefinedValueField: '',
      });
    });


    it('extracts validationErrors array when present in parameters', () => {
      const rawPayload = {
        commonEventObject: {
          parameters: {
            validationErrors: JSON.stringify(['Error 1', 'Error 2']),
          },
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);
      expect(context.validationErrors).toEqual(['Error 1', 'Error 2']);
    });

    it('extracts single error string when not valid JSON array', () => {
      const rawPayload = {
        commonEventObject: {
          parameters: {
            validationErrors: 'Single error string',
          },
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);
      expect(context.validationErrors).toEqual(['Single error string']);
    });

    it('extracts userOAuthToken and selected items from drive event', () => {
      const rawPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-token',
        },
        drive: {
          selectedItems: [
            { id: 'drive-file-1', title: 'File 1.pdf', mimeType: 'application/pdf' },
          ],
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);
      expect(context.userOAuthToken).toBe('ya29.sample-token');
      expect(context.selectedItems).toEqual([
        { id: 'drive-file-1', title: 'File 1.pdf', mimeType: 'application/pdf' },
      ]);
    });

    it('extracts gmail context and falls back to gmail.accessToken for userOAuthToken', () => {
      const rawPayload = {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-999',
          threadId: 'th-888',
          accessToken: 'ya29.gmail-token',
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);
      expect(context.hostApp).toBe('GMAIL');
      expect(context.gmail).toEqual({
        messageId: 'msg-999',
        threadId: 'th-888',
        accessToken: 'ya29.gmail-token',
      });
      expect(context.userOAuthToken).toBe('ya29.gmail-token');
    });

    it('extracts hostApp from commonEventObject when present', () => {
      const rawPayload = {
        commonEventObject: {
          hostApp: 'GMAIL',
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);
      expect(context.hostApp).toBe('GMAIL');
    });

    it('prioritizes authorizationEventObject.userOAuthToken over gmail.accessToken', () => {
      const rawPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.auth-token',
        },
        gmail: {
          accessToken: 'ya29.gmail-token',
        },
      };

      const context = extractWorkspaceExecutionContext(rawPayload);
      expect(context.userOAuthToken).toBe('ya29.auth-token');
    });

    describe('baseUrl extraction', () => {
      const originalEnv = process.env.APP_BASE_URL;

      afterEach(() => {
        if (originalEnv !== undefined) {
          process.env.APP_BASE_URL = originalEnv;
        } else {
          delete process.env.APP_BASE_URL;
        }
      });

      it('extracts baseUrl from x-forwarded-proto and x-forwarded-host headers', () => {
        const headers = {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'workspace-addon.example.com',
        };
        const context = extractWorkspaceExecutionContext({}, undefined, headers);
        expect(context.baseUrl).toBe('https://workspace-addon.example.com');
      });

      it('extracts baseUrl from x-forwarded-proto and host headers', () => {
        const headers = {
          'x-forwarded-proto': 'https',
          host: 'direct-host.example.com',
        };
        const context = extractWorkspaceExecutionContext({}, undefined, headers);
        expect(context.baseUrl).toBe('https://direct-host.example.com');
      });

      it('defaults to https if x-forwarded-host is present without x-forwarded-proto', () => {
        const headers = {
          'x-forwarded-host': 'proxy.example.com',
        };
        const context = extractWorkspaceExecutionContext({}, undefined, headers);
        expect(context.baseUrl).toBe('https://proxy.example.com');
      });

      it('defaults to https when standalone host header is present without x-forwarded-proto', () => {
        const headers = {
          host: 'standalone.example.com',
        };
        const context = extractWorkspaceExecutionContext({}, undefined, headers);
        expect(context.baseUrl).toBe('https://standalone.example.com');
      });

      it('defaults to http when standalone host is localhost or localhost with port', () => {
        const headersWithPort = {
          host: 'localhost:3000',
        };
        expect(extractWorkspaceExecutionContext({}, undefined, headersWithPort).baseUrl).toBe(
          'http://localhost:3000'
        );

        const headersWithoutPort = {
          host: 'localhost',
        };
        expect(extractWorkspaceExecutionContext({}, undefined, headersWithoutPort).baseUrl).toBe(
          'http://localhost'
        );
      });

      it('defaults to http when standalone host is localhost:80 without proxy proto', () => {
        const headers = {
          host: 'localhost:80',
        };
        expect(extractWorkspaceExecutionContext({}, undefined, headers).baseUrl).toBe(
          'http://localhost:80'
        );
        expect(extractBaseUrl(headers)).toBe('http://localhost:80');
      });

      it('defaults to http when standalone host is 127.0.0.1 or 127.0.0.1 with port', () => {
        const headersWithPort = {
          host: '127.0.0.1:8080',
        };
        expect(extractWorkspaceExecutionContext({}, undefined, headersWithPort).baseUrl).toBe(
          'http://127.0.0.1:8080'
        );

        const headersWithoutPort = {
          host: '127.0.0.1',
        };
        expect(extractWorkspaceExecutionContext({}, undefined, headersWithoutPort).baseUrl).toBe(
          'http://127.0.0.1'
        );
      });

      it('prioritizes standalone host header over injected appBaseUrl', () => {
        const headers = {
          host: 'standalone-priority.example.com',
        };
        const context = extractWorkspaceExecutionContext(
          {},
          undefined,
          headers,
          'https://fallback.example.com'
        );
        expect(context.baseUrl).toBe('https://standalone-priority.example.com');
      });

      it('handles comma-separated multi-proxy headers and trims whitespace', () => {
        const headers = {
          'x-forwarded-proto': 'https, http',
          'x-forwarded-host': 'first-proxy.example.com, second-proxy.example.com',
        };
        const context = extractWorkspaceExecutionContext({}, undefined, headers);
        expect(context.baseUrl).toBe('https://first-proxy.example.com');
      });

      it('falls back to injected appBaseUrl when headers are absent', () => {
        const context = extractWorkspaceExecutionContext(
          {},
          undefined,
          undefined,
          'https://fallback.example.com'
        );
        expect(context.baseUrl).toBe('https://fallback.example.com');
        expect(extractBaseUrl(undefined, 'https://fallback.example.com')).toBe(
          'https://fallback.example.com'
        );
      });

      it('strips trailing slashes from injected appBaseUrl', () => {
        const context = extractWorkspaceExecutionContext(
          {},
          undefined,
          undefined,
          'https://fallback.example.com///'
        );
        expect(context.baseUrl).toBe('https://fallback.example.com');
        expect(extractBaseUrl(undefined, 'https://fallback.example.com///')).toBe(
          'https://fallback.example.com'
        );
      });

      it('returns undefined when headers and injected appBaseUrl are absent', () => {
        const context = extractWorkspaceExecutionContext({});
        expect(context.baseUrl).toBeUndefined();
        expect(extractBaseUrl()).toBeUndefined();
      });

      it('returns undefined when injected appBaseUrl is empty string or only whitespace', () => {
        expect(extractWorkspaceExecutionContext({}, undefined, undefined, '').baseUrl).toBeUndefined();
        expect(extractWorkspaceExecutionContext({}, undefined, undefined, '   ').baseUrl).toBeUndefined();
        expect(extractBaseUrl(undefined, '')).toBeUndefined();
        expect(extractBaseUrl(undefined, '   ')).toBeUndefined();
      });

      it('does not read process.env.APP_BASE_URL directly', () => {
        process.env.APP_BASE_URL = 'https://ambient-env.example.com';
        const context = extractWorkspaceExecutionContext({});
        expect(context.baseUrl).toBeUndefined();
        expect(extractBaseUrl()).toBeUndefined();
      });

      it('validates environment variable boundary against AppBaseUrlEnvSchema', () => {
        expect(AppBaseUrlEnvSchema).toBeDefined();
      });

      it('validates headers boundary against WorkspaceRequestHeadersSchema', () => {
        expect(WorkspaceRequestHeadersSchema).toBeDefined();
        expect(Value.Check(WorkspaceRequestHeadersSchema, { host: 'example.com' })).toBe(true);
        expect(
          Value.Check(WorkspaceRequestHeadersSchema, {
            'x-forwarded-proto': ['https'],
            'x-custom': undefined,
          })
        ).toBe(true);
        expect(Value.Check(WorkspaceRequestHeadersSchema, { host: 123 })).toBe(false);
        expect(Value.Check(WorkspaceRequestHeadersSchema, 'not-an-object')).toBe(false);
        expect(Value.Check(WorkspaceRequestHeadersSchema, null)).toBe(false);
      });

      it('falls back gracefully when invalid rawHeaders are passed to extractWorkspaceExecutionContext', () => {
        const context = extractWorkspaceExecutionContext({}, undefined, { host: 123 } as unknown);
        expect(context.baseUrl).toBeUndefined();
      });

      it('never parses SelectDocumentLog onto WorkspaceExecutionContext.selectedLogId (ADR 0020)', () => {
        const context = extractWorkspaceExecutionContext({
          commonEventObject: {
            parameters: { selectedLogId: 'spoofed-param-id' },
            formInputs: {
              SelectDocumentLog: { stringInputs: { value: ['spoofed-form-id'] } },
            },
          },
        });
        expect(context.selectedLogId).toBeUndefined();
        expect(context.formData?.SelectDocumentLog).toBe('spoofed-form-id');
      });

      it('omits rawEvent and never exposes raw userIdToken or derives principalKey from OAuth/email', () => {
        const context = extractWorkspaceExecutionContext(
          {
            userEmail: 'alice@example.com',
            authorizationEventObject: {
              userOAuthToken: 'ya29.secret-oauth',
              userIdToken: 'raw.secret.jwt',
            },
          },
          'trace-1',
          undefined,
          undefined,
          { principalKey: 'user:sub-123', endpoint: '/workspace/action' }
        );

        expect('rawEvent' in context).toBe(false);
        expect(JSON.stringify(context)).not.toContain('raw.secret.jwt');
        expect(context.principalKey).toBe('user:sub-123');
        expect(context.endpoint).toBe('/workspace/action');

        const unverifiedContext = extractWorkspaceExecutionContext({
          userEmail: 'alice@example.com',
          authorizationEventObject: {
            userOAuthToken: 'ya29.secret-oauth',
          },
        });
        expect(unverifiedContext.principalKey).toBeUndefined();
        expect(unverifiedContext.endpoint).toBeUndefined();
      });

      it('prefers verifiedEmail over event.userEmail, trims whitespace, and omits userEmail when neither is present', () => {
        const verifiedWins = extractWorkspaceExecutionContext(
          { userEmail: 'fallback@example.com' },
          undefined,
          undefined,
          undefined,
          { principalKey: 'user:sub-1', verifiedEmail: '  verified@example.com  ' }
        );
        expect(verifiedWins.userEmail).toBe('verified@example.com');

        const fallbackWhenBlankVerified = extractWorkspaceExecutionContext(
          { userEmail: '  fallback@example.com  ' },
          undefined,
          undefined,
          undefined,
          { principalKey: 'user:sub-1', verifiedEmail: '   ' }
        );
        expect(fallbackWhenBlankVerified.userEmail).toBe('fallback@example.com');

        const omittedWhenBothBlank = extractWorkspaceExecutionContext(
          { userEmail: '   ' },
          undefined,
          undefined,
          undefined,
          { principalKey: 'user:sub-1', verifiedEmail: '' }
        );
        expect(omittedWhenBothBlank.userEmail).toBeUndefined();
      });
    });
  });
});
