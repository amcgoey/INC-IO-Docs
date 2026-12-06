import { describe, expect, it, vi } from 'vitest';
import { createPickerApp, type PickerUiAdapter } from './picker-app.js';
import type {
  GoogleRuntime,
  HandoffFileEntry,
  TokenClientConfig,
  TokenResponse,
} from './types.js';

interface UiSpy {
  readonly ui: PickerUiAdapter;
  readonly state: {
    title: string;
    subtitle: string;
    ctaLabel: string;
    launchEnabled: boolean;
    confirmEnabled: boolean;
    stagedItems: readonly HandoffFileEntry[];
    status: string;
    error: { message: string; canRetry: boolean } | undefined;
    done: boolean;
  };
}

function createUiSpy(): UiSpy {
  const state: UiSpy['state'] = {
    title: '',
    subtitle: '',
    ctaLabel: '',
    launchEnabled: false,
    confirmEnabled: false,
    stagedItems: [],
    status: '',
    error: undefined,
    done: false,
  };

  const ui: PickerUiAdapter = {
    setHeader(copy) {
      state.title = copy.title;
      state.subtitle = copy.subtitle;
      state.ctaLabel = copy.ctaLabel;
    },
    setLaunchEnabled(enabled) {
      state.launchEnabled = enabled;
    },
    setConfirmEnabled(enabled) {
      state.confirmEnabled = enabled;
    },
    setStagedItems(items) {
      state.stagedItems = items;
    },
    setStatus(message) {
      state.status = message;
    },
    showError(message, options) {
      state.error = { message, canRetry: options.canRetry };
    },
    clearError() {
      state.error = undefined;
    },
    showDone() {
      state.done = true;
    },
  };

  return { ui, state };
}

interface MockGoogleHarness {
  readonly runtime: GoogleRuntime;
  readonly tokenClientConfigs: TokenClientConfig[];
  readonly requestAccessToken: ReturnType<typeof vi.fn>;
  readonly hasGrantedAllScopes: ReturnType<typeof vi.fn>;
  readonly pickerCalls: {
    appId?: string;
    oauthToken?: string;
    developerKey?: string;
    features: string[];
    docsViews: Array<{
      viewId: string;
      parent?: string;
      ownedByMe?: boolean;
      enableDrives?: boolean;
      includeFolders?: boolean;
      selectFolderEnabled?: boolean;
      label?: string;
    }>;
    uploadViews: Array<{ parent?: string }>;
    addedViews: string[];
    visible: boolean;
    callback?: (data: { action: string; docs?: Array<Record<string, unknown>> }) => void;
  };
}

function createMockGoogle(grantedScopes = true): MockGoogleHarness {
  const tokenClientConfigs: TokenClientConfig[] = [];
  const requestAccessToken = vi.fn();
  const hasGrantedAllScopes = vi.fn().mockReturnValue(grantedScopes);

  const pickerCalls: MockGoogleHarness['pickerCalls'] = {
    features: [],
    docsViews: [],
    uploadViews: [],
    addedViews: [],
    visible: false,
  };

  class MockDocsView {
    readonly record: MockGoogleHarness['pickerCalls']['docsViews'][number];

    constructor(viewId: string) {
      this.record = { viewId };
      pickerCalls.docsViews.push(this.record);
    }

    setParent(parent: string) {
      this.record.parent = parent;
      return this;
    }

    setOwnedByMe(ownedByMe: boolean) {
      this.record.ownedByMe = ownedByMe;
      return this;
    }

    setEnableDrives(enabled: boolean) {
      this.record.enableDrives = enabled;
      return this;
    }

    setIncludeFolders(include: boolean) {
      this.record.includeFolders = include;
      return this;
    }

    setSelectFolderEnabled(enabled: boolean) {
      this.record.selectFolderEnabled = enabled;
      return this;
    }

    setLabel(label: string) {
      this.record.label = label;
      return this;
    }
  }

  class MockDocsUploadView {
    private readonly record: MockGoogleHarness['pickerCalls']['uploadViews'][number] = {};

    constructor() {
      pickerCalls.uploadViews.push(this.record);
    }

    setParent(parent: string) {
      this.record.parent = parent;
      return this;
    }
  }

  class MockPickerBuilder {
    setAppId(appId: string) {
      pickerCalls.appId = appId;
      return this;
    }

    setOAuthToken(token: string) {
      pickerCalls.oauthToken = token;
      return this;
    }

    setDeveloperKey(apiKey: string) {
      pickerCalls.developerKey = apiKey;
      return this;
    }

    enableFeature(feature: string) {
      pickerCalls.features.push(feature);
      return this;
    }

    addView(view: unknown) {
      if (view instanceof MockDocsUploadView) {
        pickerCalls.addedViews.push('upload');
      } else if (view instanceof MockDocsView) {
        pickerCalls.addedViews.push(view.record.label ?? 'docs');
      } else {
        pickerCalls.addedViews.push('unknown');
      }
      return this;
    }

    setCallback(cb: (data: { action: string; docs?: Array<Record<string, unknown>> }) => void) {
      pickerCalls.callback = cb;
      return this;
    }

    build() {
      return {
        setVisible(visible: boolean) {
          pickerCalls.visible = visible;
        },
      };
    }
  }

  const runtime: GoogleRuntime = {
    accounts: {
      oauth2: {
        initTokenClient(cfg) {
          tokenClientConfigs.push(cfg);
          return { requestAccessToken };
        },
        hasGrantedAllScopes,
      },
    },
    picker: {
      Action: {
        PICKED: 'picked',
        CANCEL: 'cancel',
      },
      Feature: {
        MULTISELECT_ENABLED: 'multiselect',
        SUPPORT_DRIVES: 'support-drives',
      },
      ViewId: {
        DOCS: 'docs',
      },
      DocsView: MockDocsView,
      DocsUploadView: MockDocsUploadView,
      PickerBuilder: MockPickerBuilder,
    },
  };

  return {
    runtime,
    tokenClientConfigs,
    requestAccessToken,
    hasGrantedAllScopes,
    pickerCalls,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createPickerApp', () => {
  it('blocks launch and shows non-retryable inline error when contextKey is invalid', async () => {
    const { ui, state } = createUiSpy();
    const fetchMock = vi.fn<typeof fetch>();
    const loadGis = vi.fn<() => Promise<void>>();
    const loadPicker = vi.fn<() => Promise<void>>();
    const closeWindow = vi.fn();

    const app = createPickerApp({
      locationSearch: '?contextKey=invalid',
      fetchFn: fetchMock,
      loadGisScript: loadGis,
      loadPickerApi: loadPicker,
      getGoogleRuntime: () => undefined,
      closeWindow,
      ui,
    });

    await app.init();

    expect(state.launchEnabled).toBe(false);
    expect(state.error?.message).toContain('contextKey');
    expect(state.error?.canRetry).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(loadGis).not.toHaveBeenCalled();
    expect(loadPicker).not.toHaveBeenCalled();

    app.onCloseClick();
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('disables CTA during preload, shows retryable error on preload failure, and enables CTA on retry', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce(
        jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        }),
      );
    const loadGis = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const loadPicker = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    const app = createPickerApp({
      locationSearch: '?contextKey=gmail:message:m1&host=gmail&loginHint=user@example.com',
      fetchFn: fetchMock,
      loadGisScript: loadGis,
      loadPickerApi: loadPicker,
      getGoogleRuntime: () => google.runtime,
      closeWindow: vi.fn(),
      ui,
    });

    await app.init();

    expect(state.subtitle).toContain('Gmail');
    expect(state.launchEnabled).toBe(false);
    expect(state.error?.canRetry).toBe(true);
    expect(state.error?.message).toContain('Network down');

    await app.onRetryClick();

    expect(state.error).toBeUndefined();
    expect(state.launchEnabled).toBe(true);
    expect(google.tokenClientConfigs[0]).toMatchObject({
      client_id: 'client-1',
      scope: 'https://www.googleapis.com/auth/drive.file',
      login_hint: 'user@example.com',
      prompt: '',
    });
  });

  it('guards against double-click re-entrancy and invokes requestAccessToken synchronously on click', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        clientId: 'client-1',
        apiKey: 'api-key-1',
        appId: 'app-1',
        env: 'dev',
      }),
    );

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage&host=drive',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow: vi.fn(),
      ui,
    });

    await app.init();
    expect(state.launchEnabled).toBe(true);

    // Synchronous invocation inside click handler (no await before requestAccessToken)
    app.onLaunchClick();
    expect(google.requestAccessToken).toHaveBeenCalledTimes(1);
    expect(state.launchEnabled).toBe(false);

    // Second click while active is ignored
    app.onLaunchClick();
    expect(google.requestAccessToken).toHaveBeenCalledTimes(1);
  });

  it.each(['popup_failed_to_open', 'popup_closed'])(
    'handles GIS error_callback %s and re-enables CTA',
    async (errorType) => {
      const { ui, state } = createUiSpy();
      const google = createMockGoogle();
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
        jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        }),
      );

      const app = createPickerApp({
        locationSearch: '?contextKey=drive:homepage',
        fetchFn: fetchMock,
        loadGisScript: async () => {},
        loadPickerApi: async () => {},
        getGoogleRuntime: () => google.runtime,
        closeWindow: vi.fn(),
        ui,
      });

      await app.init();
      app.onLaunchClick();

      google.tokenClientConfigs[0]!.error_callback?.({ type: errorType });

      expect(state.launchEnabled).toBe(true);
      expect(state.error?.canRetry).toBe(true);
      expect(state.error?.message.length).toBeGreaterThan(0);
    },
  );

  it('rejects auth callback when hasGrantedAllScopes returns false', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(false);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        clientId: 'client-1',
        apiKey: 'api-key-1',
        appId: 'app-1',
        env: 'dev',
      }),
    );

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow: vi.fn(),
      ui,
    });

    await app.init();
    app.onLaunchClick();

    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-partial',
      scope: 'email',
    } as TokenResponse);

    expect(google.hasGrantedAllScopes).toHaveBeenCalledWith(
      expect.objectContaining({ access_token: 'tok-partial' }),
      'https://www.googleapis.com/auth/drive.file',
    );
    expect(state.launchEnabled).toBe(true);
    expect(state.error?.message).toContain('permission');
    expect(google.pickerCalls.visible).toBe(false);
  });

  it('configures 3-tab Picker, stages items on PICKED with deduplication and removal, supports Add More, and writes combined handoff on Confirm & Close', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(true);
    const closeWindow = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/config.json') {
        return jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'prod',
        });
      }
      if (url.includes('picker-staging')) {
        return jsonResponse({ files: [{ id: 'staging-prod-1' }] });
      }
      if (url.includes('trashed%20%3D%20false') || url.includes('trashed+%3D+false')) {
        return jsonResponse({ files: [{ id: 'stale-old-1' }] });
      }
      if (url.endsWith('/files/stale-old-1')) {
        return jsonResponse({ id: 'stale-old-1', trashed: true });
      }
      if (url.includes('/files/doc-uploaded?')) {
        return jsonResponse({ parents: ['staging-prod-1'] });
      }
      if (url.includes('uploadType=multipart')) {
        return jsonResponse({ id: 'handoff-1' });
      }
      return jsonResponse({});
    });

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:items:item-9',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow,
      ui,
    });

    await app.init();
    app.onLaunchClick();
    expect(google.requestAccessToken).toHaveBeenCalledTimes(1);

    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-valid',
      scope: 'https://www.googleapis.com/auth/drive.file',
    } as TokenResponse);

    // Verify 3-tab Picker configuration
    expect(google.pickerCalls.appId).toBe('app-1');
    expect(google.pickerCalls.oauthToken).toBe('tok-valid');
    expect(google.pickerCalls.developerKey).toBe('api-key-1');
    expect(google.pickerCalls.features).toContain('multiselect');
    expect(google.pickerCalls.features).toContain('support-drives');
    expect(google.pickerCalls.addedViews).toEqual(['upload', 'My Drive', 'Shared drives']);
    expect(google.pickerCalls.docsViews).toEqual([
      {
        viewId: 'docs',
        parent: 'root',
        ownedByMe: true,
        includeFolders: true,
        selectFolderEnabled: true,
        label: 'My Drive',
      },
      {
        viewId: 'docs',
        enableDrives: true,
        includeFolders: true,
        selectFolderEnabled: true,
        label: 'Shared drives',
      },
    ]);
    expect(google.pickerCalls.uploadViews).toEqual([{ parent: 'staging-prod-1' }]);
    expect(google.pickerCalls.visible).toBe(true);

    // Simulate first Picker PICKED event (e.g. local upload + shared drive)
    await google.pickerCalls.callback?.({
      action: 'picked',
      docs: [
        {
          id: 'doc-shared',
          name: 'Shared.pdf',
          mimeType: 'application/pdf',
          driveId: 'sd-123',
        },
        {
          id: 'doc-uploaded',
          name: 'LocalUpload.pdf',
          mimeType: 'application/pdf',
        },
      ],
    });

    // Overlay stays open, handoff is NOT written yet
    expect(closeWindow).not.toHaveBeenCalled();
    expect(state.done).toBe(false);
    expect(state.launchEnabled).toBe(true);
    expect(state.confirmEnabled).toBe(true);
    expect(state.stagedItems).toEqual([
      { id: 'doc-shared', name: 'Shared.pdf', mimeType: 'application/pdf', origin: 'drive' },
      { id: 'doc-uploaded', name: 'LocalUpload.pdf', mimeType: 'application/pdf', origin: 'uploaded' },
    ]);

    // Click Add More -> re-opens Picker with existing in-memory token (no second requestAccessToken)
    app.onLaunchClick();
    await Promise.resolve();
    expect(google.requestAccessToken).toHaveBeenCalledTimes(1);

    // Simulate second PICKED event with a duplicate + a new Drive file
    await google.pickerCalls.callback?.({
      action: 'picked',
      docs: [
        {
          id: 'doc-shared',
          name: 'Shared.pdf',
          mimeType: 'application/pdf',
          driveId: 'sd-123',
        },
        {
          id: 'doc-mydrive',
          name: 'MyDrive.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          parentId: 'folder-abc',
        },
      ],
    });

    expect(state.stagedItems).toHaveLength(3);
    expect(state.stagedItems.map((f) => f.id)).toEqual([
      'doc-shared',
      'doc-uploaded',
      'doc-mydrive',
    ]);

    // Remove one item
    app.onRemoveItemClick('doc-shared');
    expect(state.stagedItems.map((f) => f.id)).toEqual(['doc-uploaded', 'doc-mydrive']);

    // Confirm & Close -> writes one combined schemaVersion 1 handoff and closes
    await app.onConfirmClick();

    const uploadCall = fetchMock.mock.calls.find(([u]) => String(u).includes('uploadType=multipart'));
    expect(uploadCall).toBeDefined();
    const uploadBody = String(uploadCall![1]?.body);
    expect(uploadBody).toContain('"schemaVersion":1');
    expect(uploadBody).toContain('"contextKey":"drive:items:item-9"');
    expect(uploadBody).toContain('"id":"doc-uploaded"');
    expect(uploadBody).toContain('"id":"doc-mydrive"');
    expect(uploadBody).not.toContain('"id":"doc-shared"');
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(state.done).toBe(true);

    // Verify background 24h sweep ran against staging-prod-1
    const sweepPatchCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u).endsWith('/files/stale-old-1') && init?.method === 'PATCH',
    );
    expect(sweepPatchCall).toBeDefined();
  });

  it('closes window immediately without writing handoff when Picker is canceled with no staged items', async () => {
    const { ui } = createUiSpy();
    const google = createMockGoogle(true);
    const closeWindow = vi.fn();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          files: [{ id: 'staging-dev-1' }],
        }),
      );

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow,
      ui,
    });

    await app.init();
    app.onLaunchClick();
    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-valid',
    } as TokenResponse);

    await google.pickerCalls.callback?.({ action: 'cancel' });

    expect(closeWindow).toHaveBeenCalledTimes(1);
    const uploadCall = fetchMock.mock.calls.find(([u]) => String(u).includes('uploadType=multipart'));
    expect(uploadCall).toBeUndefined();
  });

  it('returns to staged accumulator without closing or writing handoff when Picker is canceled with staged items', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(true);
    const closeWindow = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/config.json') {
        return jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        });
      }
      if (url.includes('picker-staging')) {
        return jsonResponse({ files: [{ id: 'staging-dev-1' }] });
      }
      return jsonResponse({ files: [] });
    });

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow,
      ui,
    });

    await app.init();
    app.onLaunchClick();
    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-valid',
    } as TokenResponse);

    await google.pickerCalls.callback?.({
      action: 'picked',
      docs: [{ id: 'f1', name: 'A.pdf', mimeType: 'application/pdf', parentId: 'staging-dev-1' }],
    });

    app.onLaunchClick();
    await Promise.resolve();
    await google.pickerCalls.callback?.({ action: 'cancel' });

    expect(closeWindow).not.toHaveBeenCalled();
    expect(state.launchEnabled).toBe(true);
    expect(state.confirmEnabled).toBe(true);
    expect(state.stagedItems).toHaveLength(1);
  });

  it('passes prompt: "consent" on Retry after auth/scope denial and retains staged items', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(false);
    const closeWindow = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === '/config.json') {
        return jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        });
      }
      return jsonResponse({});
    });

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow,
      ui,
    });

    await app.init();
    app.onLaunchClick();

    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-partial',
      scope: 'email',
    } as TokenResponse);

    expect(state.error?.canRetry).toBe(true);
    expect(google.requestAccessToken).toHaveBeenCalledTimes(1);

    await app.onRetryClick();
    expect(google.requestAccessToken).toHaveBeenCalledTimes(2);
    expect(google.requestAccessToken).toHaveBeenLastCalledWith({ prompt: 'consent' });
  });

  it('retains staged items on handoff write 500 failure and retries only the handoff write', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(true);
    const closeWindow = vi.fn();
    let uploadAttempts = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/config.json') {
        return jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        });
      }
      if (url.includes('picker-staging')) {
        return jsonResponse({ files: [{ id: 'staging-dev-1' }] });
      }
      if (url.includes('uploadType=multipart')) {
        uploadAttempts++;
        if (uploadAttempts === 1) {
          return jsonResponse({ error: 'backend error' }, 500);
        }
        return jsonResponse({ id: 'handoff-2' });
      }
      return jsonResponse({ files: [] });
    });

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow,
      ui,
    });

    await app.init();
    app.onLaunchClick();
    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-valid',
    } as TokenResponse);

    await google.pickerCalls.callback?.({
      action: 'picked',
      docs: [{ id: 'f1', name: 'A.pdf', mimeType: 'application/pdf', parentId: 'staging-dev-1' }],
    });

    await app.onConfirmClick();

    expect(state.error?.canRetry).toBe(true);
    expect(state.stagedItems).toHaveLength(1);
    expect(closeWindow).not.toHaveBeenCalled();

    // Retry writes handoff directly without re-acquiring token or re-opening Picker
    await app.onRetryClick();

    expect(uploadAttempts).toBe(2);
    expect(google.requestAccessToken).toHaveBeenCalledTimes(1);
    expect(state.done).toBe(true);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('retains staged items on handoff write 401 failure, re-acquires token on Retry, and writes handoff without re-opening Picker', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(true);
    const closeWindow = vi.fn();
    let uploadAttempts = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === '/config.json') {
        return jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'dev',
        });
      }
      if (url.includes('picker-staging')) {
        return jsonResponse({ files: [{ id: 'staging-dev-1' }] });
      }
      if (url.includes('uploadType=multipart')) {
        uploadAttempts++;
        const auth = new Headers(init?.headers).get('Authorization');
        if (auth === 'Bearer tok-expired') {
          return jsonResponse({ error: 'unauthorized' }, 401);
        }
        return jsonResponse({ id: 'handoff-3' });
      }
      return jsonResponse({ files: [] });
    });

    const app = createPickerApp({
      locationSearch: '?contextKey=drive:homepage',
      fetchFn: fetchMock,
      loadGisScript: async () => {},
      loadPickerApi: async () => {},
      getGoogleRuntime: () => google.runtime,
      closeWindow,
      ui,
    });

    await app.init();
    app.onLaunchClick();
    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-expired',
    } as TokenResponse);

    await google.pickerCalls.callback?.({
      action: 'picked',
      docs: [{ id: 'f1', name: 'A.pdf', mimeType: 'application/pdf', parentId: 'staging-dev-1' }],
    });

    await app.onConfirmClick();

    expect(state.error?.canRetry).toBe(true);
    expect(state.stagedItems).toHaveLength(1);
    expect(closeWindow).not.toHaveBeenCalled();

    // Retry re-acquires token synchronously
    await app.onRetryClick();
    expect(google.requestAccessToken).toHaveBeenCalledTimes(2);
    expect(uploadAttempts).toBe(1);

    // Token callback completes -> writes handoff directly without re-opening Picker
    google.pickerCalls.visible = false;
    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-fresh',
    } as TokenResponse);

    expect(google.pickerCalls.visible).toBe(false);
    expect(uploadAttempts).toBe(2);
    expect(state.done).toBe(true);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });
});
