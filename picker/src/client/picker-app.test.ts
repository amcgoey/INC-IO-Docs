import { describe, expect, it, vi } from 'vitest';
import { createPickerApp, type PickerUiAdapter } from './picker-app.js';
import type { GoogleRuntime, TokenClientConfig, TokenResponse } from './types.js';

interface UiSpy {
  readonly ui: PickerUiAdapter;
  readonly state: {
    title: string;
    subtitle: string;
    ctaLabel: string;
    launchEnabled: boolean;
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
      enableDrives?: boolean;
      includeFolders?: boolean;
      selectFolderEnabled?: boolean;
    }>;
    uploadViews: Array<{ parent?: string }>;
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
    visible: false,
  };

  class MockDocsView {
    private readonly record: MockGoogleHarness['pickerCalls']['docsViews'][number];

    constructor(viewId: string) {
      this.record = { viewId };
      pickerCalls.docsViews.push(this.record);
    }

    setParent(parent: string) {
      this.record.parent = parent;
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

    addView() {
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

  it('configures 3-tab Picker, classifies origins, writes schemaVersion 1 handoff, and closes window', async () => {
    const { ui, state } = createUiSpy();
    const google = createMockGoogle(true);
    const closeWindow = vi.fn();

    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. /config.json
      .mockResolvedValueOnce(
        jsonResponse({
          clientId: 'client-1',
          apiKey: 'api-key-1',
          appId: 'app-1',
          env: 'prod',
        }),
      )
      // 2. staging folder query
      .mockResolvedValueOnce(
        jsonResponse({
          files: [{ id: 'staging-prod-1' }],
        }),
      )
      // 3. files.get fallback for doc without parentId
      .mockResolvedValueOnce(
        jsonResponse({
          parents: ['staging-prod-1'],
        }),
      )
      // 4. uploadType=multipart handoff write
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'handoff-1',
        }),
      );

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

    await google.tokenClientConfigs[0]!.callback({
      access_token: 'tok-valid',
      scope: 'https://www.googleapis.com/auth/drive.file',
    } as TokenResponse);

    // Verify 3-tab Picker configuration
    expect(google.pickerCalls.appId).toBe('app-1');
    expect(google.pickerCalls.oauthToken).toBe('tok-valid');
    expect(google.pickerCalls.developerKey).toBe('api-key-1');
    expect(google.pickerCalls.features).toContain('multiselect');
    expect(google.pickerCalls.docsViews).toEqual([
      {
        viewId: 'docs',
        parent: 'root',
        includeFolders: true,
        selectFolderEnabled: true,
      },
      {
        viewId: 'docs',
        enableDrives: true,
        includeFolders: true,
        selectFolderEnabled: true,
      },
    ]);
    expect(google.pickerCalls.uploadViews).toEqual([{ parent: 'staging-prod-1' }]);
    expect(google.pickerCalls.visible).toBe(true);

    // Simulate Picker PICKED event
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

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[3]!;
    expect(String(uploadUrl)).toBe(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    );
    const uploadBody = String(uploadInit?.body);
    expect(uploadBody).toContain('"schemaVersion":1');
    expect(uploadBody).toContain('"contextKey":"drive:items:item-9"');
    expect(uploadBody).toContain('"origin":"drive"');
    expect(uploadBody).toContain('"origin":"uploaded"');
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(state.done).toBe(true);
  });

  it('resets busy state and leaves handoff unwritten when Picker is canceled', async () => {
    const { ui, state } = createUiSpy();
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

    expect(state.launchEnabled).toBe(true);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
