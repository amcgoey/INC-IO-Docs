import {
  classifyPickerDocOrigin,
  DriveApiError,
  ensureStagingFolder,
  sweepExpiredStagingFiles,
  writeHandoffFile,
} from './drive-api.js';
import { getHostCopy, parsePickerQuery, type HostCopy } from './query.js';
import type {
  DriveHandoffPayload,
  GoogleRuntime,
  HandoffFileEntry,
  ParsedPickerQuery,
  PickerCallbackData,
  PickerConfig,
  PickerDocumentInfo,
  TokenClient,
  TokenClientError,
  TokenResponse,
} from './types.js';

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export interface PickerUiAdapter {
  setHeader(copy: HostCopy): void;
  setLaunchEnabled(enabled: boolean): void;
  setConfirmEnabled(enabled: boolean): void;
  setStagedItems(items: readonly HandoffFileEntry[]): void;
  setStatus(message: string): void;
  showError(message: string, options: { readonly canRetry: boolean }): void;
  clearError(): void;
  showDone(): void;
}

export interface PickerAppDependencies {
  readonly locationSearch: string;
  readonly fetchFn: typeof fetch;
  readonly loadGisScript: () => Promise<void>;
  readonly loadPickerApi: () => Promise<void>;
  readonly getGoogleRuntime: () => GoogleRuntime | undefined;
  readonly closeWindow: () => void;
  readonly ui: PickerUiAdapter;
}

export interface PickerAppController {
  init(): Promise<void>;
  onLaunchClick(): void;
  onRemoveItemClick(fileId: string): void;
  onConfirmClick(): Promise<void>;
  onRetryClick(): Promise<void>;
  onCloseClick(): void;
}

function parsePickerConfig(raw: unknown): PickerConfig {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid /config.json payload');
  }
  const obj = raw as Record<string, unknown>;
  const clientId = typeof obj['clientId'] === 'string' ? obj['clientId'].trim() : '';
  const apiKey = typeof obj['apiKey'] === 'string' ? obj['apiKey'].trim() : '';
  const appId = typeof obj['appId'] === 'string' ? obj['appId'].trim() : '';
  const env = obj['env'];

  if (!clientId || !apiKey || !appId || (env !== 'dev' && env !== 'prod')) {
    throw new Error('Incomplete or invalid /config.json configuration');
  }

  return { clientId, apiKey, appId, env };
}

function toPickerDocumentInfo(raw: Record<string, unknown>): PickerDocumentInfo | undefined {
  const id = typeof raw['id'] === 'string' ? raw['id'] : '';
  if (!id) {
    return undefined;
  }
  const name = typeof raw['name'] === 'string' ? raw['name'] : id;
  const mimeType =
    typeof raw['mimeType'] === 'string' ? raw['mimeType'] : 'application/octet-stream';
  const driveId = typeof raw['driveId'] === 'string' && raw['driveId'] ? raw['driveId'] : undefined;
  const parentId =
    typeof raw['parentId'] === 'string' && raw['parentId'] ? raw['parentId'] : undefined;

  return { id, name, mimeType, driveId, parentId };
}

function formatGisError(error: TokenClientError): string {
  if (error.type === 'popup_failed_to_open') {
    return 'Google sign-in popup was blocked by your browser. Allow popups for this site and try again.';
  }
  if (error.type === 'popup_closed') {
    return 'Google sign-in was closed before completing. Click Open Google Picker to try again.';
  }
  return `Google sign-in failed (${error.message ?? error.type}).`;
}

/**
 * Creates the core Google Picker overlay controller with injectable browser boundaries.
 */
export function createPickerApp(deps: PickerAppDependencies): PickerAppController {
  const {
    locationSearch,
    fetchFn,
    loadGisScript,
    loadPickerApi,
    getGoogleRuntime,
    closeWindow,
    ui,
  } = deps;

  let parsedQuery: ParsedPickerQuery | undefined;
  let config: PickerConfig | undefined;
  let tokenClient: TokenClient | undefined;
  let accessToken: string | undefined;
  let stagingFolderId: string | undefined;
  let hasSweptStagingFolder = false;
  let stagedItems: readonly HandoffFileEntry[] = [];
  let isReady = false;
  let isBusy = false;
  let pendingAction: 'picker' | 'handoff' = 'picker';
  let retryMode: 'auth-consent' | 'auth-popup' | 'handoff-write' | 'handoff-reauth' | undefined;

  function formatStagedStatus(count: number): string {
    return `${count} file${count === 1 ? '' : 's'} staged. Add more or confirm to save.`;
  }

  async function fetchConfig(): Promise<PickerConfig> {
    const res = await fetchFn('/config.json', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to load /config.json (${res.status})`);
    }
    return parsePickerConfig(await res.json());
  }

  async function resolveStagingFolder(activeToken: string, env: PickerConfig['env']): Promise<string> {
    if (stagingFolderId) {
      return stagingFolderId;
    }
    stagingFolderId = await ensureStagingFolder(fetchFn, activeToken, env);
    return stagingFolderId;
  }

  async function executeHandoffWrite(activeToken: string): Promise<void> {
    if (!config || !parsedQuery || stagedItems.length === 0) {
      return;
    }
    isBusy = true;
    ui.setLaunchEnabled(false);
    ui.setConfirmEnabled(false);
    ui.clearError();
    ui.setStatus('Saving selection...');

    try {
      const folderId = await resolveStagingFolder(activeToken, config.env);
      const payload: DriveHandoffPayload = {
        schemaVersion: 1,
        createdAt: new Date().toISOString(),
        contextKey: parsedQuery.contextKey,
        files: stagedItems,
      };
      await writeHandoffFile(fetchFn, activeToken, config.env, folderId, payload);
      retryMode = undefined;
      pendingAction = 'picker';
      ui.setStatus('Selection saved — you may close this window.');
      ui.showDone();
      closeWindow();
    } catch (err) {
      isBusy = false;
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      pendingAction = 'handoff';
      if (err instanceof DriveApiError && err.status === 401) {
        accessToken = undefined;
        retryMode = 'handoff-reauth';
      } else {
        retryMode = 'handoff-write';
      }
      const message = err instanceof Error ? err.message : 'Failed to save selected files.';
      ui.showError(message, { canRetry: true });
    }
  }

  async function handlePickerCallback(
    data: PickerCallbackData,
    activeToken: string,
    activeFolderId: string,
  ): Promise<void> {
    const pickerApi = getGoogleRuntime()?.picker;
    if (!pickerApi) {
      return;
    }

    if (data.action === pickerApi.Action.CANCEL) {
      isBusy = false;
      if (stagedItems.length === 0) {
        closeWindow();
        return;
      }
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(true);
      ui.setStatus('Selection canceled. Review staged files or add more.');
      return;
    }

    if (data.action !== pickerApi.Action.PICKED) {
      return;
    }

    try {
      ui.setStatus('Staging selected files...');
      const docs = (data.docs ?? [])
        .map(toPickerDocumentInfo)
        .filter((doc): doc is PickerDocumentInfo => doc !== undefined);

      const classified: HandoffFileEntry[] = await Promise.all(
        docs.map(async (doc) => ({
          id: doc.id,
          name: doc.name,
          mimeType: doc.mimeType,
          origin: await classifyPickerDocOrigin(fetchFn, activeToken, doc, activeFolderId),
        })),
      );

      const existingIds = new Set(stagedItems.map((item) => item.id));
      const nextItems = [...stagedItems];
      for (const entry of classified) {
        if (!existingIds.has(entry.id)) {
          existingIds.add(entry.id);
          nextItems.push(entry);
        }
      }
      stagedItems = nextItems;

      isBusy = false;
      ui.setStagedItems(stagedItems);
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      ui.setStatus(
        stagedItems.length > 0
          ? formatStagedStatus(stagedItems.length)
          : 'No files selected. Open Google Picker to choose files.',
      );
    } catch (err) {
      isBusy = false;
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      const message = err instanceof Error ? err.message : 'Failed to stage selected files.';
      ui.showError(message, { canRetry: true });
    }
  }

  async function openPickerWithToken(activeToken: string): Promise<void> {
    if (!config || !parsedQuery) {
      return;
    }
    const activeConfig = config;
    const pickerApi = getGoogleRuntime()?.picker;
    if (!pickerApi) {
      isBusy = false;
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      ui.showError('Google Picker API is not available.', { canRetry: true });
      return;
    }

    try {
      ui.setStatus('Preparing staging folder...');
      const folderId = await resolveStagingFolder(activeToken, activeConfig.env);

      ui.setStatus('Google Picker is open...');
      const myDriveView = new pickerApi.DocsView(pickerApi.ViewId.DOCS)
        .setParent('root')
        .setIncludeFolders(true)
        .setSelectFolderEnabled(true);

      const sharedDrivesView = new pickerApi.DocsView(pickerApi.ViewId.DOCS)
        .setEnableDrives(true)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(true);

      const uploadView = new pickerApi.DocsUploadView().setParent(folderId);

      const picker = new pickerApi.PickerBuilder()
        .setAppId(activeConfig.appId)
        .setOAuthToken(activeToken)
        .setDeveloperKey(activeConfig.apiKey)
        .enableFeature(pickerApi.Feature.MULTISELECT_ENABLED)
        .addView(myDriveView)
        .addView(sharedDrivesView)
        .addView(uploadView)
        .setCallback((data) => handlePickerCallback(data, activeToken, folderId))
        .build();

      picker.setVisible(true);

      if (!hasSweptStagingFolder) {
        hasSweptStagingFolder = true;
        void sweepExpiredStagingFiles(fetchFn, activeToken, folderId);
      }
    } catch (err) {
      isBusy = false;
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      if (err instanceof DriveApiError && err.status === 401) {
        accessToken = undefined;
      }
      const message = err instanceof Error ? err.message : 'Failed to open Google Picker.';
      ui.showError(message, { canRetry: true });
    }
  }

  async function handleTokenResponse(resp: TokenResponse): Promise<void> {
    const oauth2 = getGoogleRuntime()?.accounts?.oauth2;
    if (resp.error || !resp.access_token) {
      isBusy = false;
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      retryMode = 'auth-consent';
      ui.showError(
        resp.error_description ?? resp.error ?? 'Google authorization did not return an access token.',
        { canRetry: true },
      );
      return;
    }

    if (!oauth2 || !oauth2.hasGrantedAllScopes(resp, DRIVE_FILE_SCOPE)) {
      isBusy = false;
      ui.setLaunchEnabled(true);
      ui.setConfirmEnabled(stagedItems.length > 0);
      retryMode = 'auth-consent';
      ui.showError(
        'Google Drive file permission is required to upload or select files. Please try again and grant access.',
        { canRetry: true },
      );
      return;
    }

    accessToken = resp.access_token;
    retryMode = undefined;
    if (pendingAction === 'handoff') {
      await executeHandoffWrite(accessToken);
      return;
    }
    await openPickerWithToken(accessToken);
  }

  async function preload(): Promise<void> {
    if (!parsedQuery) {
      return;
    }
    isReady = false;
    ui.setLaunchEnabled(false);
    ui.setConfirmEnabled(false);
    ui.clearError();
    ui.setStatus('Loading Google Picker...');

    try {
      const [loadedConfig] = await Promise.all([
        fetchConfig(),
        loadGisScript(),
        loadPickerApi(),
      ]);

      const oauth2 = getGoogleRuntime()?.accounts?.oauth2;
      const pickerApi = getGoogleRuntime()?.picker;
      if (!oauth2 || !pickerApi) {
        throw new Error('Google Identity or Picker libraries failed to initialize.');
      }

      config = loadedConfig;
      tokenClient = oauth2.initTokenClient({
        client_id: loadedConfig.clientId,
        scope: DRIVE_FILE_SCOPE,
        ...(parsedQuery.loginHint ? { login_hint: parsedQuery.loginHint } : {}),
        prompt: '',
        callback: (resp) => handleTokenResponse(resp),
        error_callback: (err) => {
          isBusy = false;
          ui.setLaunchEnabled(true);
          ui.setConfirmEnabled(stagedItems.length > 0);
          retryMode = 'auth-popup';
          ui.showError(formatGisError(err), { canRetry: true });
        },
      });

      isReady = true;
      ui.setLaunchEnabled(true);
      ui.setStatus('Ready.');
    } catch (err) {
      isReady = false;
      ui.setLaunchEnabled(false);
      const message = err instanceof Error ? err.message : 'Failed to load Picker dependencies.';
      ui.showError(message, { canRetry: true });
      ui.setStatus('Load failed.');
    }
  }

  function requestToken(promptOverride?: string): void {
    if (!tokenClient) {
      return;
    }
    isBusy = true;
    ui.setLaunchEnabled(false);
    ui.setConfirmEnabled(false);
    ui.clearError();
    ui.setStatus('Waiting for Google sign-in...');
    // Must be invoked synchronously inside the click gesture without preceding awaits.
    if (promptOverride !== undefined) {
      tokenClient.requestAccessToken({ prompt: promptOverride });
    } else {
      tokenClient.requestAccessToken();
    }
  }

  return {
    async init(): Promise<void> {
      const queryResult = parsePickerQuery(locationSearch);
      if (!queryResult.ok) {
        ui.setHeader(getHostCopy(undefined));
        ui.setLaunchEnabled(false);
        ui.setConfirmEnabled(false);
        ui.setStatus('Cannot launch Picker.');
        ui.showError(queryResult.error, { canRetry: false });
        return;
      }

      parsedQuery = queryResult.query;
      ui.setHeader(getHostCopy(parsedQuery.host));
      await preload();
    },

    onLaunchClick(): void {
      if (!isReady || isBusy || !tokenClient) {
        return;
      }
      pendingAction = 'picker';
      retryMode = undefined;
      isBusy = true;
      ui.setLaunchEnabled(false);
      ui.setConfirmEnabled(false);
      ui.clearError();

      if (accessToken) {
        void openPickerWithToken(accessToken);
        return;
      }

      requestToken();
    },

    onRemoveItemClick(fileId: string): void {
      if (isBusy) {
        return;
      }
      const filtered = stagedItems.filter((item) => item.id !== fileId);
      if (filtered.length === stagedItems.length) {
        return;
      }
      stagedItems = filtered;
      ui.setStagedItems(stagedItems);
      ui.setConfirmEnabled(stagedItems.length > 0);
      ui.setStatus(
        stagedItems.length === 0
          ? 'All staged files removed. Ready to open Google Picker.'
          : formatStagedStatus(stagedItems.length),
      );
    },

    async onConfirmClick(): Promise<void> {
      if (!isReady || isBusy || stagedItems.length === 0) {
        return;
      }
      pendingAction = 'handoff';
      if (!accessToken) {
        requestToken();
        return;
      }
      await executeHandoffWrite(accessToken);
    },

    async onRetryClick(): Promise<void> {
      if (!parsedQuery || isBusy) {
        return;
      }
      if (!isReady) {
        await preload();
        return;
      }
      if (retryMode === 'auth-consent') {
        requestToken('consent');
        return;
      }
      if (retryMode === 'auth-popup' || retryMode === 'handoff-reauth') {
        requestToken();
        return;
      }
      if (retryMode === 'handoff-write' && accessToken) {
        await executeHandoffWrite(accessToken);
        return;
      }
      this.onLaunchClick();
    },

    onCloseClick(): void {
      closeWindow();
    },
  };
}
