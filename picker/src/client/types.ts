export type PickerEnv = 'dev' | 'prod';

export type PickerHost = 'drive' | 'gmail';

export interface ParsedPickerQuery {
  readonly contextKey: string;
  readonly loginHint: string | undefined;
  readonly host: PickerHost | undefined;
}

export interface PickerConfig {
  readonly clientId: string;
  readonly apiKey: string;
  readonly appId: string;
  readonly env: PickerEnv;
}

export type FileOrigin = 'uploaded' | 'drive';

export interface PickerDocumentInfo {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly driveId?: string | undefined;
  readonly parentId?: string | undefined;
}

export interface HandoffFileEntry {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly origin: FileOrigin;
}

export interface DriveHandoffPayload {
  readonly schemaVersion: 1;
  readonly createdAt: string;
  readonly contextKey: string;
  readonly files: readonly HandoffFileEntry[];
}

export interface TokenResponse {
  readonly access_token?: string | undefined;
  readonly scope?: string | undefined;
  readonly error?: string | undefined;
  readonly error_description?: string | undefined;
}

export interface TokenClientError {
  readonly type: string;
  readonly message?: string | undefined;
}

export interface TokenClient {
  requestAccessToken(overrideConfig?: { prompt?: string }): void;
}

export interface TokenClientConfig {
  readonly client_id: string;
  readonly scope: string;
  readonly login_hint?: string | undefined;
  readonly prompt?: string | undefined;
  readonly callback: (response: TokenResponse) => void | Promise<void>;
  readonly error_callback?: (error: TokenClientError) => void;
}

export interface PickerCallbackData {
  readonly action: string;
  readonly docs?: readonly Record<string, unknown>[] | undefined;
}

export interface GoogleDocsView {
  setParent(parent: string): GoogleDocsView;
  setOwnedByMe(ownedByMe: boolean): GoogleDocsView;
  setEnableDrives(enabled: boolean): GoogleDocsView;
  setIncludeFolders(include: boolean): GoogleDocsView;
  setSelectFolderEnabled(enabled: boolean): GoogleDocsView;
  setLabel(label: string): GoogleDocsView;
}

export interface GoogleDocsUploadView {
  setParent(parent: string): GoogleDocsUploadView;
}

export interface GooglePickerInstance {
  setVisible(visible: boolean): void;
}

export interface GooglePickerBuilder {
  setAppId(appId: string): GooglePickerBuilder;
  setOAuthToken(token: string): GooglePickerBuilder;
  setDeveloperKey(apiKey: string): GooglePickerBuilder;
  enableFeature(feature: string): GooglePickerBuilder;
  addView(view: unknown): GooglePickerBuilder;
  setCallback(callback: (data: PickerCallbackData) => void | Promise<void>): GooglePickerBuilder;
  build(): GooglePickerInstance;
}

export interface GoogleRuntime {
  readonly accounts?: {
    readonly oauth2?: {
      initTokenClient(config: TokenClientConfig): TokenClient;
      hasGrantedAllScopes(tokenResponse: TokenResponse, firstScope: string, ...rest: string[]): boolean;
    };
  };
  readonly picker?: {
    readonly Action: {
      readonly PICKED: string;
      readonly CANCEL: string;
    };
    readonly Feature: {
      readonly MULTISELECT_ENABLED: string;
      readonly SUPPORT_DRIVES: string;
    };
    readonly ViewId: {
      readonly DOCS: string;
    };
    readonly DocsView: new (viewId: string) => GoogleDocsView;
    readonly DocsUploadView: new () => GoogleDocsUploadView;
    readonly PickerBuilder: new () => GooglePickerBuilder;
  };
}
