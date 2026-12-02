import { Type, type Static } from '@sinclair/typebox';

export const UiSelectionItemSchema = Type.Object({
  text: Type.String(),
  value: Type.String(),
  selected: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
});
export type UiSelectionItem = Static<typeof UiSelectionItemSchema>;

export const UiSelectionStateSchema = Type.Object({
  spaceTypes: Type.Array(UiSelectionItemSchema),
  spaces: Type.Array(Type.String()),
  documentTypes: Type.Array(UiSelectionItemSchema),
  files: Type.Optional(Type.Union([Type.Array(UiSelectionItemSchema), Type.Undefined()])),
  fileSources: Type.Optional(Type.Union([Type.Array(UiSelectionItemSchema), Type.Undefined()])),
  threadMessages: Type.Optional(Type.Union([Type.Array(UiSelectionItemSchema), Type.Undefined()])),
});
export type UiSelectionState = Static<typeof UiSelectionStateSchema>;

export const UiProcessSpaceItemSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  typeId: Type.Optional(Type.String()),
  abstractStorageId: Type.Optional(Type.String()),
});
export type UiProcessSpaceItem = Static<typeof UiProcessSpaceItemSchema>;

export const UiProcessSpaceTypeSchema = Type.Object({
  id: Type.String(),
  displayName: Type.String(),
  spaceSchema: Type.Object({
    allowedDocumentTypes: Type.Array(Type.String()),
    defaultDocumentType: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  }),
});
export type UiProcessSpaceType = Static<typeof UiProcessSpaceTypeSchema>;

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

export const ProcessUiStateConfigSchema = Type.Object({
  defaultDocumentType: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  defaultDocumentSpaceType: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});
export type ProcessUiStateConfig = Static<typeof ProcessUiStateConfigSchema>;

export const UiStateResolutionContextSchema = Type.Object({
  formData: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Undefined()])),
  config: Type.Optional(Type.Union([ProcessUiStateConfigSchema, Type.Undefined()])),
  activeSpaceType: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  parameters: Type.Optional(Type.Union([Type.Record(Type.String(), Type.String()), Type.Undefined()])),
  spaces: Type.Optional(Type.Union([Type.Array(UiProcessSpaceItemSchema), Type.Undefined()])),
  spaceTypes: Type.Optional(Type.Union([Type.Array(UiProcessSpaceTypeSchema), Type.Undefined()])),
});
export type UiStateResolutionContext = Omit<
  Static<typeof UiStateResolutionContextSchema>,
  'spaceTypes'
> & {
  spaceTypes?: readonly DeepReadonly<UiProcessSpaceType>[] | undefined;
};

export const UiProcessGmailEventContextSchema = Type.Object({
  messageId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  threadId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  accessToken: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});

export const UiProcessGmailAttachmentDescriptorSchema = Type.Object({
  id: Type.String(),
  partId: Type.Optional(Type.String()),
  attachmentId: Type.Optional(Type.String()),
  title: Type.String(),
  mimeType: Type.String(),
});
export type UiProcessGmailAttachmentDescriptor = Static<typeof UiProcessGmailAttachmentDescriptorSchema>;

export const UiProcessGmailMessageDescriptorSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  threadId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  subject: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  from: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  to: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  cc: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  date: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  plainTextBody: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  htmlBody: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  labels: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
  attachments: Type.Array(UiProcessGmailAttachmentDescriptorSchema),
});
export type UiProcessGmailMessageDescriptor = Static<typeof UiProcessGmailMessageDescriptorSchema>;

export const ProcessUiStateEventSchema = Type.Object({
  actionName: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  formData: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Undefined()])),
  parameters: Type.Optional(Type.Union([Type.Record(Type.String(), Type.String()), Type.Undefined()])),
  validationErrors: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
  statusMessages: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
  isUpdateCard: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
  hostApp: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  gmail: Type.Optional(Type.Union([UiProcessGmailEventContextSchema, Type.Undefined()])),
  userOAuthToken: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  selectedItems: Type.Optional(
    Type.Union([
      Type.Array(
        Type.Object({
          id: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
          title: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
          mimeType: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
        })
      ),
      Type.Undefined(),
    ])
  ),
});
export type ProcessUiStateEvent = Static<typeof ProcessUiStateEventSchema>;

export const ProcessUiStateInputSchema = Type.Object({
  context: ProcessUiStateEventSchema,
  resolvedDocumentTypeKey: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  resolvedSpaceType: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  config: Type.Optional(Type.Union([ProcessUiStateConfigSchema, Type.Undefined()])),
  spaceTypes: Type.Array(UiProcessSpaceTypeSchema),
  spaces: Type.Array(UiProcessSpaceItemSchema),
  threadMessages: Type.Optional(Type.Union([Type.Array(UiProcessGmailMessageDescriptorSchema), Type.Undefined()])),
  isResetOrInitial: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
});
export type ProcessUiStateInput = Omit<Static<typeof ProcessUiStateInputSchema>, 'spaceTypes'> & {
  spaceTypes: readonly DeepReadonly<UiProcessSpaceType>[];
};

export const ProcessUiStateOutputSchema = Type.Object({
  viewId: Type.String(),
  documentTypeKey: Type.String(),
  spaceId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  selectionState: UiSelectionStateSchema,
  formData: Type.Record(Type.String(), Type.Unknown()),
  isUpdateCard: Type.Boolean(),
  validationErrors: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
  statusMessages: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
  selectedMessageId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});
export type ProcessUiStateOutput = Static<typeof ProcessUiStateOutputSchema>;

export const DRIVE_WORKSPACE_ADDON_VIEW_ID = 'drive-document-process-card';
export const GMAIL_WORKSPACE_ADDON_VIEW_ID = 'gmail-document-process-card';
export const DOCUMENT_SUCCESS_CARD_VIEW_ID = 'document-success-card';

export const DRIVE_ROUTING_FALLBACK_NOTICE =
  'Could not inspect Google Drive folder hierarchy; please verify Document Space and Document Type.';

export const DRIVE_METADATA_FALLBACK_NOTICE =
  'Could not read Google Drive file metadata or document form fields to pre-populate fields; you can enter them manually.';

export const PROPOSAL_OPPORTUNITY_MARKERS_REGEX =
  /\b(?:proposal|proposals|opportunity|opportunities|rfp|rfps)\b/i;

export function extractTextFromHtml(html?: string): string {
  if (!html || typeof html !== 'string') {
    return '';
  }
  let text = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
  return text.replace(/\s+/g, ' ').trim();
}

export function isSystemLabel(label: string): boolean {
  const upper = label.toUpperCase();
  return (
    upper === 'INBOX' ||
    upper === 'SENT' ||
    upper === 'DRAFT' ||
    upper === 'TRASH' ||
    upper === 'SPAM' ||
    upper === 'UNREAD' ||
    upper === 'STARRED' ||
    upper === 'IMPORTANT' ||
    upper === 'CHAT' ||
    upper.startsWith('CATEGORY_')
  );
}

export function hasProposalOpportunityMarkers(
  subject?: string,
  plainTextBody?: string,
  htmlBody?: string,
  labels?: string[]
): boolean {
  if (labels && labels.length > 0) {
    for (const label of labels) {
      if (typeof label !== 'string') continue;
      const trimmed = label.trim();
      if (!trimmed || isSystemLabel(trimmed)) continue;
      if (PROPOSAL_OPPORTUNITY_MARKERS_REGEX.test(trimmed)) {
        return true;
      }
      const segments = trimmed.split('/');
      for (const seg of segments) {
        const segTrimmed = seg.trim();
        if (segTrimmed && segTrimmed !== trimmed && PROPOSAL_OPPORTUNITY_MARKERS_REGEX.test(segTrimmed)) {
          return true;
        }
      }
    }
  }

  if (subject && PROPOSAL_OPPORTUNITY_MARKERS_REGEX.test(subject)) {
    return true;
  }
  const cleanPlain = typeof plainTextBody === 'string' ? plainTextBody.trim() : '';
  if (cleanPlain.length > 0 && PROPOSAL_OPPORTUNITY_MARKERS_REGEX.test(cleanPlain)) {
    return true;
  }
  if (htmlBody && typeof htmlBody === 'string') {
    const sanitizedHtml = extractTextFromHtml(htmlBody);
    if (PROPOSAL_OPPORTUNITY_MARKERS_REGEX.test(sanitizedHtml)) {
      return true;
    }
  }
  return false;
}

export const SELECT_FILES_KEY = 'SelectFiles';
export const SELECT_FILE_SOURCE_KEY = 'SelectFileSource';
export const SELECT_ATTACHMENTS_KEY = 'SelectAttachments';
export const INPUT_DRIVE_URL_KEY = 'InputDriveURL';
export const SAVE_EMAIL_TO_PDF_KEY = 'SaveEmailToPdf';
export const SELECT_EMAIL_MESSAGE_KEY = 'SelectEmailMessage';
export const SELECT_DOCUMENT_LOG_KEY = 'SelectDocumentLog';

export const EPHEMERAL_UI_SELECTION_KEYS = new Set([
  SELECT_FILES_KEY,
  SELECT_FILE_SOURCE_KEY,
  SELECT_ATTACHMENTS_KEY,
  INPUT_DRIVE_URL_KEY,
  SAVE_EMAIL_TO_PDF_KEY,
  SELECT_EMAIL_MESSAGE_KEY,
  SELECT_DOCUMENT_LOG_KEY,
]);

export const SELECTION_KEY_PREFIX = 'SelectDocument';
export const SELECT_DOCUMENT_SPACE_TYPE_KEY = 'SelectDocumentSpaceType';
export const SELECT_DOCUMENT_SPACE_KEY = 'SelectDocumentSpace';
export const SELECT_DOCUMENT_TYPE_KEY = 'SelectDocumentType';
export const SELECT_DOCUMENT_SPACE_PREFIX = `${SELECT_DOCUMENT_SPACE_KEY}_`;
export const SELECT_DOCUMENT_TYPE_PREFIX = `${SELECT_DOCUMENT_TYPE_KEY}_`;

export function getSpaceSelectorKey(spaceType: string): string {
  return `${SELECT_DOCUMENT_SPACE_PREFIX}${spaceType}`;
}

export function getDocTypeSelectorKey(spaceType: string): string {
  return `${SELECT_DOCUMENT_TYPE_PREFIX}${spaceType}`;
}

export function isSelectionKey(key: string): boolean {
  return key.startsWith(SELECTION_KEY_PREFIX) || EPHEMERAL_UI_SELECTION_KEYS.has(key);
}

/**
 * Parses a Google Drive file, folder, or Google Workspace collaborative doc URL.
 * Returns { id, resourceType: 'file' | 'folder' } or undefined if invalid.
 */
export function parseGoogleDriveUrl(
  url: string
): { id: string; resourceType: 'file' | 'folder' } | undefined {
  if (typeof url !== 'string') {
    return undefined;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return undefined;
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (hostname !== 'drive.google.com' && hostname !== 'docs.google.com') {
    return undefined;
  }

  const pathname = parsedUrl.pathname as string;

  if (hostname === 'drive.google.com') {
    // 2. Standard Drive Folders:
    // https://drive.google.com/(?:drive/)?(?:u/\d+/)?folders/([a-zA-Z0-9_-]+)
    const folderMatch = pathname.match(/^(?:\/(?:drive|u\/\d+))*\/folders\/([a-zA-Z0-9_-]+)(?:\/.*)?$/);
    if (folderMatch) {
      return { id: folderMatch[1], resourceType: 'folder' };
    }

    // 3. Drive Open ID:
    // https://drive.google.com/open?.*id=([a-zA-Z0-9_-]+) (or query parameter id=<id>)
    if (/^(?:\/u\/\d+)?\/open(?:\/.*)?$/.test(pathname)) {
      const idParam = parsedUrl.searchParams.get('id');
      if (idParam && /^[a-zA-Z0-9_-]+$/.test(idParam)) {
        return { id: idParam, resourceType: 'file' };
      }
    }

    // 1. Standard Drive Files:
    // https://drive.google.com/(?:file/)?(?:u/\d+/)?d/([a-zA-Z0-9_-]+)
    const fileMatch = pathname.match(/^(?:\/(?:file|u\/\d+))*\/d\/([a-zA-Z0-9_-]+)(?:\/.*)?$/);
    if (fileMatch) {
      return { id: fileMatch[1], resourceType: 'file' };
    }
  }

  if (hostname === 'docs.google.com') {
    // 4. Google Workspace Collaborative Docs:
    // https://docs.google.com/(?:document|spreadsheets|presentation|forms)/(?:u/\d+/)?d/([a-zA-Z0-9_-]+)
    const docsMatch = pathname.match(
      /^(?:\/u\/\d+)?\/(?:document|spreadsheets|presentation|forms)(?:\/u\/\d+)?\/d\/([a-zA-Z0-9_-]+)(?:\/.*)?$/
    );
    if (docsMatch) {
      return { id: docsMatch[1], resourceType: 'file' };
    }
  }

  return undefined;
}

/**
 * Checks whether an event context corresponds to a Gmail context.
 */
export function isGmailContext(context?: {
  hostApp?: string | undefined;
  gmail?: { messageId?: string | undefined } | undefined;
} | undefined): boolean {
  if (!context) {
    return false;
  }
  return context.hostApp?.toUpperCase() === 'GMAIL' || Boolean(context.gmail?.messageId);
}

export const IN_CARD_ACTIONS: ReadonlySet<string> = new Set([
  'onSpaceTypeChange',
  'onDocumentTypeChange',
  'onFormChange',
  'onFileSourceChange',
  'onEmailMessageChange',
  'copyDocumentLog',
  'processDocument',
  'viewJson',
]);

export function isInCardAction(actionName: string | undefined): boolean {
  return actionName !== undefined && IN_CARD_ACTIONS.has(actionName);
}

/**
 * Determines whether an event represents an initial card open or a refresh event
 * (which re-evaluates automatic Pass 1 routing heuristics).
 */
export function isResetOrInitialLoad(context?: ProcessUiStateEvent): boolean {
  if (!context) {
    return true;
  }
  const action = context.actionName ?? context.parameters?.action;
  const isRefresh = action === 'refresh' || action === 'startOver';
  const hasInCardAction = isInCardAction(action);
  const hasSelectionKeysInFormData = Boolean(
    context.formData &&
    Object.keys(context.formData).some((k) => isSelectionKey(k))
  );

  return isRefresh || (!hasInCardAction && !hasSelectionKeysInFormData);
}

/**
 * Normalizes formData[keyName] (string | string[] | undefined) into a Set of non-empty trimmed strings.
 */
export function extractSelectFilesSet(
  formData?: Record<string, unknown>,
  keyName: string = SELECT_FILES_KEY
): Set<string> {
  const raw = formData?.[keyName];
  const set = new Set<string>();
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      set.add(trimmed);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed.length > 0) {
          set.add(trimmed);
        }
      }
    }
  }
  return set;
}

function isDriveFileSelected(
  fileId: string,
  resetOrInitialLoad: boolean,
  selectedFilesSet: Set<string>
): boolean {
  return resetOrInitialLoad || selectedFilesSet.has(fileId);
}

/**
 * Resolves checked Drive items using the same SelectFiles semantics as evaluateProcessUiState:
 * initial load and refresh include all valid selectedItems; in-card actions treat an omitted
 * SelectFiles key as zero selected items.
 */
export function resolveCheckedDriveItems<T extends { id?: string | undefined }>(params: {
  selectedItems?: readonly T[] | undefined;
  formData?: Record<string, unknown> | undefined;
  isResetOrInitial: boolean;
}): Array<T & { id: string }> {
  const validItems = (params.selectedItems ?? []).filter(
    (item): item is T & { id: string } =>
      typeof item?.id === 'string' && item.id.trim().length > 0
  );
  if (params.isResetOrInitial) {
    return validItems;
  }
  const selectedFilesSet = extractSelectFilesSet(params.formData, SELECT_FILES_KEY);
  return validItems.filter((item) =>
    isDriveFileSelected(item.id.trim(), false, selectedFilesSet)
  );
}

const NAMED_TIMEZONE_OFFSETS: Record<string, number> = {
  EDT: -240,
  EST: -300,
  CDT: -300,
  CST: -360,
  MDT: -360,
  MST: -420,
  PDT: -420,
  PST: -480,
  GMT: 0,
  UT: 0,
  UTC: 0,
};

export function parseRfc2822DateToYymmdd(dateString?: string): string {
  if (!dateString || typeof dateString !== 'string') {
    return 'Unknown Date';
  }
  const trimmed = dateString.trim();
  if (trimmed.length === 0) {
    return 'Unknown Date';
  }

  let offsetMinutes: number | undefined;
  const numericMatch = trimmed.match(/([+-])(\d{2}):?(\d{2})\b/);
  if (numericMatch) {
    const sign = numericMatch[1] === '-' ? -1 : 1;
    const hours = parseInt(numericMatch[2], 10);
    const minutes = parseInt(numericMatch[3], 10);
    offsetMinutes = sign * (hours * 60 + minutes);
  } else {
    const namedMatch = trimmed.match(/\b(EDT|EST|CDT|CST|MDT|MST|PDT|PST|GMT|UT|UTC)\b/);
    if (namedMatch && NAMED_TIMEZONE_OFFSETS[namedMatch[1]] !== undefined) {
      offsetMinutes = NAMED_TIMEZONE_OFFSETS[namedMatch[1]];
    }
  }

  let parsed: Date;
  if (offsetMinutes === undefined) {
    if (trimmed.includes('T')) {
      parsed = new Date(trimmed.endsWith('Z') || trimmed.endsWith('z') ? trimmed : `${trimmed}Z`);
    } else {
      parsed = new Date(`${trimmed} UTC`);
    }
    if (isNaN(parsed.getTime())) {
      parsed = new Date(trimmed);
    }
  } else {
    parsed = new Date(trimmed);
    if (isNaN(parsed.getTime())) {
      const namedMatch = trimmed.match(/\b(EDT|EST|CDT|CST|MDT|MST|PDT|PST|GMT|UT|UTC)\b/);
      if (namedMatch && NAMED_TIMEZONE_OFFSETS[namedMatch[1]] !== undefined) {
        const offsetMin = NAMED_TIMEZONE_OFFSETS[namedMatch[1]];
        const sign = offsetMin < 0 ? '-' : '+';
        const absMin = Math.abs(offsetMin);
        const h = String(Math.floor(absMin / 60)).padStart(2, '0');
        const m = String(absMin % 60).padStart(2, '0');
        const replaced = trimmed.replace(namedMatch[1], `${sign}${h}${m}`);
        parsed = new Date(replaced);
      }
    }
  }

  if (isNaN(parsed.getTime())) {
    return 'Unknown Date';
  }

  const effectiveOffset = offsetMinutes ?? 0;
  const targetMs = parsed.getTime() + effectiveOffset * 60_000;
  const targetDate = new Date(targetMs);

  const yy = String(targetDate.getUTCFullYear()).slice(-2);
  const mm = String(targetDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(targetDate.getUTCDate()).padStart(2, '0');

  return `${yy}${mm}${dd}`;
}

export function resolveAttachmentId(att: { partId?: string; id?: string; attachmentId?: string }): string {
  return (att.partId && att.partId.trim().length > 0)
    ? att.partId.trim()
    : (att.id && att.id.trim().length > 0)
      ? att.id.trim()
      : (att.attachmentId?.trim() ?? '');
}

export function formatThreadEmailOptionLabel(descriptor: UiProcessGmailMessageDescriptor): string {
  const count = descriptor.attachments ? descriptor.attachments.length : 0;
  let sender = 'Unknown Sender';

  if (descriptor.from && typeof descriptor.from === 'string' && descriptor.from.trim().length > 0) {
    const trimmedFrom = descriptor.from.trim();
    const match = trimmedFrom.match(/^(.*?)\s*<([^>]+)>/);
    if (match) {
      let namePart = match[1].trim();
      if (
        (namePart.startsWith('"') && namePart.endsWith('"')) ||
        (namePart.startsWith("'") && namePart.endsWith("'"))
      ) {
        namePart = namePart.slice(1, -1).trim();
      }
      if (namePart.length > 0) {
        sender = namePart;
      } else {
        const emailPart = match[2].trim();
        if (emailPart.length > 0) {
          sender = emailPart;
        }
      }
    } else {
      let raw = trimmedFrom;
      if (
        (raw.startsWith('"') && raw.endsWith('"')) ||
        (raw.startsWith("'") && raw.endsWith("'"))
      ) {
        raw = raw.slice(1, -1).trim();
      }
      if (raw.length > 0) {
        sender = raw;
      }
    }
  }

  if (sender.length > 24) {
    sender = sender.slice(0, 21) + '...';
  }

  const dateStr = parseRfc2822DateToYymmdd(descriptor.date);

  return `(${count}) ${sender} | ${dateStr}`;
}

function filterFormData(
  formData: Record<string, unknown> | undefined,
  predicate: (key: string) => boolean
): Record<string, unknown> {
  if (!formData) {
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(formData)) {
    if (predicate(key)) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Extracts data fields from formData by stripping selection state keys
 * (keys starting with 'SelectDocument').
 */
export function extractDocumentData(
  formData?: Record<string, unknown>
): Record<string, unknown> {
  return filterFormData(formData, (key) => !isSelectionKey(key));
}

export function sanitizeFormDataForSourceReset(
  formData?: Record<string, unknown>
): Record<string, unknown> {
  return filterFormData(
    formData,
    (key) => (isSelectionKey(key) || key === 'spaceId') && key !== SELECT_DOCUMENT_LOG_KEY
  );
}

export function reconcileDocumentLogSelection(params: {
  formData: Record<string, unknown> | undefined;
  actionName?: string | undefined;
  parameters?: Record<string, string> | undefined;
  currentSpaceId?: string | undefined;
  isSourceReset?: boolean | undefined;
}): { formData: Record<string, unknown> | undefined; cleared: boolean } {
  const rawPrevSpace = params.parameters?.['previousSpaceId'];
  const previousSpaceId =
    typeof rawPrevSpace === 'string' && rawPrevSpace.trim().length > 0
      ? rawPrevSpace.trim()
      : undefined;

  const shouldClear =
    params.actionName === 'onSpaceTypeChange' ||
    params.actionName === 'refresh' ||
    params.actionName === 'startOver' ||
    params.actionName === 'onFileSourceChange' ||
    params.actionName === 'onEmailMessageChange' ||
    Boolean(params.isSourceReset) ||
    (previousSpaceId !== undefined && previousSpaceId !== params.currentSpaceId);

  if (shouldClear) {
    if (params.formData && SELECT_DOCUMENT_LOG_KEY in params.formData) {
      const nextFormData = { ...params.formData };
      delete nextFormData[SELECT_DOCUMENT_LOG_KEY];
      return { formData: nextFormData, cleared: true };
    }
    return { formData: params.formData, cleared: true };
  }

  const rawFormVal = params.formData?.[SELECT_DOCUMENT_LOG_KEY];
  const activeFormVal =
    typeof rawFormVal === 'string' && rawFormVal.trim().length > 0
      ? rawFormVal.trim()
      : undefined;

  if (activeFormVal !== undefined) {
    if (rawFormVal !== activeFormVal) {
      return {
        formData: { ...(params.formData ?? {}), [SELECT_DOCUMENT_LOG_KEY]: activeFormVal },
        cleared: false,
      };
    }
    return { formData: params.formData, cleared: false };
  }

  const rawPrevLog = params.parameters?.['previousSelectedLogId'];
  const previousSelectedLogId =
    typeof rawPrevLog === 'string' && rawPrevLog.trim().length > 0
      ? rawPrevLog.trim()
      : undefined;

  if (previousSelectedLogId !== undefined) {
    return {
      formData: { ...(params.formData ?? {}), [SELECT_DOCUMENT_LOG_KEY]: previousSelectedLogId },
      cleared: false,
    };
  }

  if (params.formData && SELECT_DOCUMENT_LOG_KEY in params.formData) {
    const nextFormData = { ...params.formData };
    delete nextFormData[SELECT_DOCUMENT_LOG_KEY];
    return { formData: nextFormData, cleared: false };
  }

  return { formData: params.formData, cleared: false };
}

export function isInactiveDocTypeFieldKey(
  key: string,
  activeDocTypeKey: string | undefined,
  allKnownDocTypes: Iterable<string>
): boolean {
  for (const dt of allKnownDocTypes) {
    if (dt !== activeDocTypeKey && key.endsWith(`_${dt}`)) {
      return true;
    }
  }
  return false;
}

export function pruneFormDataForTypeSwitch(
  formData: Record<string, unknown>,
  activeDocTypeKey: string | undefined,
  allKnownDocTypes: Iterable<string>,
  activeDocSchemaFields?: Set<string>
): Record<string, unknown> {
  const pruned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(formData)) {
    if (isSelectionKey(key) || key === 'spaceId') {
      pruned[key] = value;
      continue;
    }
    if (isInactiveDocTypeFieldKey(key, activeDocTypeKey, allKnownDocTypes)) {
      pruned[key] = value;
      continue;
    }
    if (activeDocSchemaFields === undefined || activeDocSchemaFields.has(key)) {
      pruned[key] = value;
    }
  }
  return pruned;
}

export function extractActiveTypeExistingData(
  formData: Record<string, unknown> | undefined,
  activeDocTypeKey: string | undefined,
  allKnownDocTypes: Iterable<string>
): Record<string, unknown> {
  if (!formData) {
    return {};
  }
  const existingData: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(formData)) {
    if (
      isSelectionKey(key) ||
      key === 'spaceId' ||
      isInactiveDocTypeFieldKey(key, activeDocTypeKey, allKnownDocTypes)
    ) {
      continue;
    }
    if (
      typeof value === 'string'
        ? value.trim().length > 0
        : value !== undefined && value !== null
    ) {
      existingData[key] = value;
    }
  }
  return existingData;
}

/**
 * Translates a human-readable document type display name into its canonical backend key.
 * If the input is already a backend key or no mapping is found, returns it unchanged.
 */
export function translateDocumentType(
  nameOrKey: string,
  nameToKeyMap?: Record<string, string>
): string {
  if (!nameToKeyMap) {
    return nameOrKey;
  }
  return nameToKeyMap[nameOrKey] ?? nameOrKey;
}

/**
 * Resolves the active space type from context form data or configuration fallback.
 */
export function resolveSpaceType(context?: UiStateResolutionContext): string {
  return (
    (context?.formData?.[SELECT_DOCUMENT_SPACE_TYPE_KEY] as string | undefined) ??
    context?.config?.defaultDocumentSpaceType ??
    context?.spaceTypes?.[0]?.id ??
    ''
  );
}

/**
 * Resolves the active document type from context form data, parameters, or configuration fallback.
 */
export function resolveDocumentType(context?: UiStateResolutionContext): string | undefined {
  const spaceType = context?.activeSpaceType ?? resolveSpaceType(context);
  if (spaceType) {
    const spaceSelectorKey = getDocTypeSelectorKey(spaceType);
    if (
      context?.formData?.[spaceSelectorKey] !== undefined &&
      typeof context.formData[spaceSelectorKey] === 'string'
    ) {
      return context.formData[spaceSelectorKey] as string;
    }
  }

  if (
    context?.formData?.[SELECT_DOCUMENT_TYPE_KEY] !== undefined &&
    typeof context.formData[SELECT_DOCUMENT_TYPE_KEY] === 'string'
  ) {
    return context.formData[SELECT_DOCUMENT_TYPE_KEY] as string;
  }

  if (context?.parameters?.documentTypeKey) {
    return context.parameters.documentTypeKey;
  }

  const activeSpaceTypeObj = spaceType
    ? context?.spaceTypes?.find((t) => t.id === spaceType)
    : undefined;

  return (
    activeSpaceTypeObj?.spaceSchema.defaultDocumentType ??
    activeSpaceTypeObj?.spaceSchema.allowedDocumentTypes[0] ??
    context?.config?.defaultDocumentType
  );
}

function cleanTrimmedString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

export const ResolveSpaceResultSchema = Type.Object({
  spaceId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  matchedSpace: Type.Optional(Type.Union([UiProcessSpaceItemSchema, Type.Undefined()])),
  collisionError: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  notFoundError: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  isIdMatch: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
});
export type ResolveSpaceResult = Static<typeof ResolveSpaceResultSchema>;

/**
 * Detailed space resolution evaluating exact ID matches, case-insensitive name matches,
 * ambiguity collisions, and unknown space rejection.
 */
export function resolveSpace(
  context?: UiStateResolutionContext,
  spaces?: UiProcessSpaceItem[]
): ResolveSpaceResult {
  const spaceList = spaces ?? context?.spaces ?? [];
  // nosemgrep: domain-pass-through-read
  const formData = context?.formData;
  if (!formData) {
    return {};
  }
  const spaceType = context.activeSpaceType ?? resolveSpaceType(context);
  const spaceSelectorKey = spaceType ? getSpaceSelectorKey(spaceType) : undefined;

  let rawInput: string | undefined;
  if (
    spaceSelectorKey &&
    (spaceSelectorKey in formData || formData[spaceSelectorKey] !== undefined)
  ) {
    rawInput = cleanTrimmedString(formData[spaceSelectorKey]);
  } else if (
    SELECT_DOCUMENT_SPACE_KEY in formData ||
    formData[SELECT_DOCUMENT_SPACE_KEY] !== undefined
  ) {
    rawInput = cleanTrimmedString(formData[SELECT_DOCUMENT_SPACE_KEY]);
  } else {
    rawInput = cleanTrimmedString(formData.spaceId);
  }

  if (!rawInput) {
    return {};
  }

  // 1. Exact ID match or abstractStorageId match
  const idMatch = spaceList.find(
    (s) => s.id === rawInput || (s.abstractStorageId !== undefined && s.abstractStorageId === rawInput)
  );
  if (idMatch) {
    return {
      spaceId: idMatch.id,
      matchedSpace: idMatch,
      isIdMatch: true,
    };
  }

  // 2. Case-insensitive name match
  const normalizedRaw = rawInput.toLowerCase();
  const nameMatches = spaceList.filter((s) => s.name.trim().toLowerCase() === normalizedRaw);

  if (nameMatches.length > 1) {
    return {
      collisionError: `Multiple spaces match "${rawInput}". Please choose or enter a unique space identifier.`,
    };
  }

  if (nameMatches.length === 1) {
    return {
      spaceId: nameMatches[0].id,
      matchedSpace: nameMatches[0],
      isIdMatch: false,
    };
  }

  // 3. Unknown space rejection (no unlisted ID fallback)
  return {
    spaceId: undefined,
    matchedSpace: undefined,
    notFoundError: `Document space "${rawInput}" was not found. Please select an existing space.`,
  };
}

/**
 * Resolves the active space ID from context form data.
 * Checks direct 'spaceId', generic 'SelectDocumentSpace', or active space selector 'SelectDocumentSpace_<spaceType>'.
 */
export function resolveSpaceId(
  context?: UiStateResolutionContext,
  spaces?: UiProcessSpaceItem[]
): string | undefined {
  return resolveSpace(context, spaces).spaceId;
}

/**
 * Pure domain state evaluation for CQRS UI Orchestration.
 * Enforces:
 * 1. UI reload (isUpdateCard) on Space Type change.
 * 2. Defaulting Document Type to first allowed type when Space Type changes.
 * 3. Retains all formData across Document Type or Space Type change (dynamic-widget-suffix system prevents collisions).
 * 4. Resolves spaceId, derives selectionState.spaces, and auto-translates raw space ID to display name in effectiveFormData.
 */
export function evaluateProcessUiState(input: ProcessUiStateInput): ProcessUiStateOutput {
  const { context } = input;
  const action = context.actionName ?? context.parameters?.action;
  const isSpaceTypeChange = action === 'onSpaceTypeChange';
  const isDocTypeChange = action === 'onDocumentTypeChange';
  const isFileSourceChange = action === 'onFileSourceChange';
  const isEmailMessageChange = action === 'onEmailMessageChange';

  const currentSpaceType =
    input.resolvedSpaceType ??
    resolveSpaceType({ formData: context.formData, config: input.config, spaceTypes: input.spaceTypes });

  const selectedSpaceTypeObj = input.spaceTypes.find((t) => t.id === currentSpaceType);
  const allowedDocumentTypes = selectedSpaceTypeObj?.spaceSchema.allowedDocumentTypes ?? [];

  const effectiveFormData: Record<string, unknown> = { ...context.formData };
  const isRefresh = action === 'refresh';
  let isUpdateCard = isRefresh
    ? false
    : Boolean(
        action === 'startOver' ||
          context.isUpdateCard ||
          isSpaceTypeChange ||
          isDocTypeChange ||
          isFileSourceChange ||
          isEmailMessageChange
      );

  const rawSelectedDocType =
    resolveDocumentType({
      formData: effectiveFormData,
      config: input.config,
      activeSpaceType: currentSpaceType,
      parameters: context.parameters,
      spaceTypes: input.spaceTypes,
    });

  let currentDocTypeKey = input.resolvedDocumentTypeKey ?? rawSelectedDocType;

  if (isSpaceTypeChange) {
    currentDocTypeKey =
      selectedSpaceTypeObj?.spaceSchema.defaultDocumentType ??
      allowedDocumentTypes[0] ??
      input.config?.defaultDocumentType;
  }

  if (isSpaceTypeChange || isDocTypeChange) {
    effectiveFormData[SELECT_DOCUMENT_SPACE_TYPE_KEY] = currentSpaceType;
  }

  // If still unassigned or invalid, fallback to space default, first allowed or default
  if (!currentDocTypeKey || (allowedDocumentTypes.length > 0 && !allowedDocumentTypes.includes(currentDocTypeKey))) {
    // nosemgrep: domain-pass-through-read
    const spaceDefault = selectedSpaceTypeObj?.spaceSchema.defaultDocumentType;
    currentDocTypeKey =
      (spaceDefault && allowedDocumentTypes.includes(spaceDefault))
        ? spaceDefault
        : (allowedDocumentTypes[0] ?? input.config?.defaultDocumentType ?? '');
  }

  if (currentDocTypeKey) {
    effectiveFormData[SELECT_DOCUMENT_TYPE_KEY] = currentDocTypeKey;
  }

  const spaceTypes: UiSelectionItem[] = input.spaceTypes.map((t) => ({
    text: t.displayName,
    value: t.id,
    selected: t.id === currentSpaceType,
  }));

  const documentTypes: UiSelectionItem[] = allowedDocumentTypes.map((typeKey) => ({
    text: typeKey,
    value: typeKey,
    selected: typeKey === currentDocTypeKey,
  }));

  const resetOrInitialLoad = input.isResetOrInitial ?? isResetOrInitialLoad(context);

  const isGmail = isGmailContext(context);

  // nosemgrep: domain-pass-through-read
  const threadMessages = input.threadMessages;
  let selectedMessageId: string | undefined;
  let threadSelectionItems: UiSelectionItem[] | undefined;
  let matchedThreadMessage: UiProcessGmailMessageDescriptor | undefined;

  if (isGmail && threadMessages && threadMessages.length > 0) {
    if (resetOrInitialLoad) {
      // nosemgrep: domain-pass-through-read
      const initialTarget = context.gmail?.messageId;
      matchedThreadMessage = initialTarget
        ? threadMessages.find((m) => m.id === initialTarget)
        : undefined;
      if (!matchedThreadMessage) {
        matchedThreadMessage = threadMessages[threadMessages.length - 1];
      }
      // nosemgrep: domain-pass-through-read
      selectedMessageId = matchedThreadMessage.id;
    } else {
      const formVal =
        (context.formData?.[SELECT_EMAIL_MESSAGE_KEY] as string | undefined) ??
        context.parameters?.previousMessageId;
      const formTarget = typeof formVal === 'string' && formVal.trim().length > 0 ? formVal.trim() : undefined;
      matchedThreadMessage = formTarget
        ? threadMessages.find((m) => m.id === formTarget)
        : undefined;
      if (!matchedThreadMessage) {
        // nosemgrep: domain-pass-through-read
        const initialTarget = context.gmail?.messageId;
        matchedThreadMessage = initialTarget
          ? threadMessages.find((m) => m.id === initialTarget)
          : undefined;
      }
      if (!matchedThreadMessage) {
        matchedThreadMessage = threadMessages[threadMessages.length - 1];
      }
      // nosemgrep: domain-pass-through-read
      selectedMessageId = matchedThreadMessage.id;
    }

    effectiveFormData[SELECT_EMAIL_MESSAGE_KEY] = selectedMessageId;

    threadSelectionItems = threadMessages.map((m) => ({
      text: formatThreadEmailOptionLabel(m),
      value: m.id,
      selected: m.id === selectedMessageId,
    }));
  }

  const validSelectedItems = (context.selectedItems ?? []).filter(
    (item): item is { id: string; title?: string | undefined; mimeType?: string | undefined } =>
      typeof item?.id === 'string' && item.id.trim().length > 0
  );

  const candidateGmailItems: Array<{ id: string; title?: string | undefined; mimeType?: string | undefined }> =
    isGmail && threadMessages && threadMessages.length > 0
      ? (matchedThreadMessage?.attachments ?? []).map((att) => ({
          id: resolveAttachmentId(att),
          title: att.title,
          mimeType: att.mimeType,
        }))
      : validSelectedItems;

  let fileSources: UiSelectionItem[] | undefined;
  let effectiveFileSource: string | undefined;
  if (isGmail) {
    if (resetOrInitialLoad) {
      effectiveFileSource = 'Email Attachments';
      effectiveFormData[SELECT_FILE_SOURCE_KEY] = 'Email Attachments';
      effectiveFormData[INPUT_DRIVE_URL_KEY] = '';
    } else {
      effectiveFileSource =
        (context.formData?.[SELECT_FILE_SOURCE_KEY] as string) ?? 'Email Attachments';
      effectiveFormData[SELECT_FILE_SOURCE_KEY] = effectiveFileSource;
      if (context.formData?.[INPUT_DRIVE_URL_KEY] !== undefined) {
        effectiveFormData[INPUT_DRIVE_URL_KEY] = String(context.formData[INPUT_DRIVE_URL_KEY]).trim();
      } else if (context.parameters?.previousDriveUrl) {
        // nosemgrep: domain-pass-through-read
        effectiveFormData[INPUT_DRIVE_URL_KEY] = context.parameters.previousDriveUrl;
      } else {
        effectiveFormData[INPUT_DRIVE_URL_KEY] = '';
      }
    }

    fileSources = [
      {
        text: 'Email Attachments',
        value: 'Email Attachments',
        selected: effectiveFileSource === 'Email Attachments',
      },
      {
        text: 'Google Drive URL',
        value: 'Google Drive URL',
        selected: effectiveFileSource === 'Google Drive URL',
      },
    ];
  }

  let files: UiSelectionItem[];
  if (isGmail) {
    const isEmailSwitch =
      !resetOrInitialLoad &&
      (action === 'onEmailMessageChange' ||
        Boolean(
          context.parameters?.previousMessageId &&
            context.parameters.previousMessageId !== selectedMessageId
        ));

    if (isEmailSwitch || isRefresh) {
      effectiveFormData[SELECT_ATTACHMENTS_KEY] = candidateGmailItems.map((item) => item.id);
      files = candidateGmailItems.map((item) => {
        const trimmedTitle = typeof item.title === 'string' ? item.title.trim() : '';
        const fileId = item.id.trim();
        return {
          text: trimmedTitle.length > 0 ? trimmedTitle : fileId,
          value: item.id,
          selected: true,
        };
      });
    } else if (candidateGmailItems.length > 0) {
      const hasAttachmentFormKey = context.formData?.[SELECT_ATTACHMENTS_KEY] !== undefined;
      const selectedSet = hasAttachmentFormKey
        ? extractSelectFilesSet(context.formData, SELECT_ATTACHMENTS_KEY)
        : undefined;

      const shouldRestoreFromPrevious =
        effectiveFileSource === 'Google Drive URL' || isFileSourceChange;

      let parsedParamSet: Set<string> | undefined;
      if (
        !hasAttachmentFormKey &&
        !resetOrInitialLoad &&
        shouldRestoreFromPrevious &&
        context.parameters?.previousAttachments
      ) {
        try {
          const parsed = JSON.parse(context.parameters.previousAttachments);
          if (Array.isArray(parsed)) {
            parsedParamSet = new Set(parsed.map(String));
          }
        } catch {
          // ignore malformed JSON
        }
      }

      files = candidateGmailItems.map((item) => {
        const trimmedTitle = typeof item.title === 'string' ? item.title.trim() : '';
        const fileId = item.id.trim();
        let selected: boolean;
        if (isRefresh) {
          selected = true;
        } else if (hasAttachmentFormKey) {
          selected = selectedSet!.has(fileId) || selectedSet!.has(item.id);
        } else if (!resetOrInitialLoad && parsedParamSet !== undefined) {
          selected = parsedParamSet.has(fileId) || parsedParamSet.has(item.id);
        } else if (resetOrInitialLoad) {
          selected = true;
        } else if (!resetOrInitialLoad && effectiveFileSource === 'Email Attachments') {
          // When submitting in-card action from 'Email Attachments' mode, Google Workspace omits checkbox name when 0 checkboxes are checked
          selected = false;
        } else {
          selected = true;
        }
        return {
          text: trimmedTitle.length > 0 ? trimmedTitle : fileId,
          value: item.id,
          selected,
        };
      });
    } else {
      effectiveFormData[SELECT_ATTACHMENTS_KEY] = [];
      files = [];
    }
  } else {
    const selectedFilesSet = extractSelectFilesSet(context.formData, SELECT_FILES_KEY);
    files = validSelectedItems.map((item) => {
      const trimmedTitle = typeof item.title === 'string' ? item.title.trim() : '';
      const fileId = item.id.trim();
      return {
        text: trimmedTitle.length > 0 ? trimmedTitle : fileId,
        value: item.id,
        selected: isDriveFileSelected(fileId, resetOrInitialLoad, selectedFilesSet),
      };
    });
  }

  const selectionState: UiSelectionState = {
    spaceTypes,
    spaces: (input.spaces ?? []).map((s) => s.name),
    documentTypes,
    files,
    ...(fileSources !== undefined ? { fileSources } : {}),
    ...(threadSelectionItems !== undefined ? { threadMessages: threadSelectionItems } : {}),
  };

  const spaceResolution = resolveSpace(
    {
      formData: effectiveFormData,
      activeSpaceType: currentSpaceType,
      parameters: context.parameters,
    },
    input.spaces ?? []
  );

  const spaceSelectorKey = currentSpaceType ? getSpaceSelectorKey(currentSpaceType) : undefined;

  if (spaceResolution.spaceId === undefined) {
    delete effectiveFormData.spaceId;
  }

  const reconciledLog = reconcileDocumentLogSelection({
    formData: effectiveFormData,
    actionName: action,
    parameters: context.parameters,
    currentSpaceId: spaceResolution.spaceId,
    isSourceReset: resetOrInitialLoad,
  });
  if (reconciledLog.formData && SELECT_DOCUMENT_LOG_KEY in reconciledLog.formData) {
    // nosemgrep: domain-pass-through-read
    effectiveFormData[SELECT_DOCUMENT_LOG_KEY] = reconciledLog.formData[SELECT_DOCUMENT_LOG_KEY];
  } else {
    delete effectiveFormData[SELECT_DOCUMENT_LOG_KEY];
  }

  if (spaceResolution.isIdMatch && spaceResolution.matchedSpace) {
    if (spaceSelectorKey) {
      // nosemgrep: domain-pass-through-read
      effectiveFormData[spaceSelectorKey] = spaceResolution.matchedSpace.name;
    }
    if (effectiveFormData[SELECT_DOCUMENT_SPACE_KEY] !== undefined) {
      // nosemgrep: domain-pass-through-read
      effectiveFormData[SELECT_DOCUMENT_SPACE_KEY] = spaceResolution.matchedSpace.name;
    }
    if (effectiveFormData.spaceId !== undefined) {
      // nosemgrep: domain-pass-through-read
      effectiveFormData.spaceId = spaceResolution.matchedSpace.name;
    }
  }

  const spaceError = spaceResolution.collisionError ?? spaceResolution.notFoundError;
  const validationErrors = [
    ...(context.validationErrors ?? []),
    ...(spaceError && !context.validationErrors?.includes(spaceError)
      ? [spaceError]
      : []),
  ];

  if (!isRefresh && (spaceResolution.collisionError || spaceResolution.notFoundError)) {
    isUpdateCard = true;
  }

  const viewId = isGmail
    ? GMAIL_WORKSPACE_ADDON_VIEW_ID
    : DRIVE_WORKSPACE_ADDON_VIEW_ID;

  if (isGmail) {
    if (resetOrInitialLoad) {
      effectiveFormData[SAVE_EMAIL_TO_PDF_KEY] = false;
    } else {
      const rawSave = context.formData?.[SAVE_EMAIL_TO_PDF_KEY];
      effectiveFormData[SAVE_EMAIL_TO_PDF_KEY] =
        Array.isArray(rawSave)
          ? rawSave.length > 0 && Boolean(rawSave[0]) && rawSave[0] !== 'false'
          : rawSave === 'false'
            ? false
            : Boolean(rawSave);
    }
  }

  return {
    viewId,
    documentTypeKey: currentDocTypeKey,
    ...(spaceResolution.spaceId !== undefined ? { spaceId: spaceResolution.spaceId } : {}),
    selectionState,
    formData: effectiveFormData,
    isUpdateCard,
    ...(validationErrors.length > 0 ? { validationErrors } : {}),
    ...(context.statusMessages && context.statusMessages.length > 0
      ? { statusMessages: context.statusMessages }
      : {}),
    ...(selectedMessageId !== undefined ? { selectedMessageId } : {}),
  };
}
