import type { DocumentSpaceService } from '../features/document-space/domain';
import type { InjectedDocumentService } from './document.wiring';
import {
  WorkspaceAddonAdapter,
  ManifestAdapter,
  FormEvaluatorAdapter,
  type UiProcessOrchestratorPort,
  type UiProcessEventContext,
  type UiProcessResult,
  type UiProcessSpaceProviderPort,
  type UiProcessConfigProviderPort,
  type UiProcessDocumentRunnerPort,
  type UiProcessFormEvaluatorPort,
  type RawManifestProviderPort,
  type UiProcessSpaceItem,
  type UiProcessDocumentSpaceDto,
  type UiProcessDocumentLogPort,
  type UiProcessGmailPort,
  type UiProcessGmailMessageDescriptor,
  type UiProcessSourceParserPort,
  type UiProcessLockedFieldsPort,
  type UiProcessSourceFileDto,
  type UiProcessDocumentExecutionOutcome,
  type UiProcessDocumentExecutionResult,
  type UiProcessExecutionFileLocator,
  type UiProcessExecutionLogWrite,
  type UiProcessExecutionStepResult,
} from '../features/ui-process-manager';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import {
  createSchemaDrivenUiWiring,
} from './schema-driven-ui.wiring';
import type {
  SchemaDrivenUiService,
  UiView,
  UiViewButton,
  UiViewColor,
  UiViewOnClick,
  UiViewOpenLink,
} from '../features/schema-driven-ui/domain';
import {
  translateUiViewToNavigationAction,
  translateUiViewToUpdateCardAction,
  type UiView as WorkspaceUiView,
  type UiViewWidget,
  type UiAction,
  type UiButton,
  type UiColor,
  type UiOnClick,
  type UiOpenLink,
} from '../infrastructure/workspace-addon/translator';
import type { WorkspaceConfigProviderPort } from '../infrastructure/workspace-addon/config';
import type { FormChangeEvaluatorFn as FormChangeEvaluator } from '../features/ui-process-manager';
import type {
  OptionsFetcherPort,
  UiContextQueryPort,
  DocumentExecutionOutcome as SchemaDrivenDocumentExecutionOutcome,
} from '../features/schema-driven-ui/ports';
import type { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import type {
  GmailThreadDetails,
  GmailMessageDetails,
} from '../infrastructure/gmail/types';
import { GoogleGmailClient } from '../infrastructure/gmail/gmail-client';
import { PdfProcessor } from '../infrastructure/pdf/pdf-processor';
import type {
  CompiledSchemaRegistryPort,
  DocumentSchemaRegistryPort,
  DocumentDynamicValidationPort,
  DynamicValidationMessageFormatter,
  DocumentModel,
  FileLocator,
  ProcessDocumentResult,
  SourceFile,
} from '../features/document/ports';

function extractNonEmptyStrings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function mapFileLocatorToOutcomeFile(file: FileLocator): UiProcessExecutionFileLocator {
  return {
    id: file.id,
    name: file.name,
    ...(file.parentId !== undefined ? { parentId: file.parentId } : {}),
    ...(file.parentName !== undefined ? { parentName: file.parentName } : {}),
    ...(file.parentUri !== undefined ? { parentUri: file.parentUri } : {}),
    ...(file.mimeType !== undefined ? { mimeType: file.mimeType } : {}),
    ...(file.uri !== undefined ? { uri: file.uri } : {}),
  };
}

function mapLogWriteContext(raw: unknown): UiProcessExecutionLogWrite | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const sheetName = typeof record.sheetName === 'string' ? record.sheetName : undefined;
  const sheetId = typeof record.sheetId === 'number' ? record.sheetId : undefined;
  const rowNumber = typeof record.rowNumber === 'number' ? record.rowNumber : undefined;
  const action =
    record.action === 'inserted' || record.action === 'updated' ? record.action : undefined;
  const uri = typeof record.uri === 'string' ? record.uri : undefined;
  return {
    ...(sheetName !== undefined ? { sheetName } : {}),
    ...(sheetId !== undefined ? { sheetId } : {}),
    ...(rowNumber !== undefined ? { rowNumber } : {}),
    ...(action !== undefined ? { action } : {}),
    ...(uri !== undefined ? { uri } : {}),
  };
}

function mapProcessDocumentResultToExecutionResult(
  result: ProcessDocumentResult,
  fallback: { spaceName: string; documentData: Record<string, unknown> }
): UiProcessDocumentExecutionResult {
  const notices = extractNonEmptyStrings(result.contextVariables?.notices);
  const logWrite = mapLogWriteContext(result.contextVariables?.documentLogWrite);
  const rawStepResults: UiProcessExecutionStepResult[] = Array.isArray(result.stepResults)
    ? result.stepResults.map((step) => {
        const stepNotices = extractNonEmptyStrings(step.output?.contextVariables?.notices);
        return {
          ...(step.stepId !== undefined ? { stepId: step.stepId } : {}),
          activityType: step.activityType,
          files: Array.isArray(step.output?.files)
            ? step.output.files.map(mapFileLocatorToOutcomeFile)
            : [],
          ...(stepNotices.length > 0 ? { notices: stepNotices } : {}),
        };
      })
    : [];

  const completedStepCount =
    typeof result.completedStepCount === 'number'
      ? result.completedStepCount
      : rawStepResults.length;

  const stepResults: UiProcessExecutionStepResult[] =
    rawStepResults.length === 0 && Array.isArray(result.files) && result.files.length > 0
      ? [
          {
            activityType: 'UNKNOWN',
            files: result.files.map(mapFileLocatorToOutcomeFile),
          },
        ]
      : rawStepResults;
  const workflowName =
    typeof result.workflowName === 'string' ? result.workflowName : undefined;
  const failedStepId =
    !result.success && typeof result.failedStepId === 'string' ? result.failedStepId : undefined;
  const errors = !result.success && Array.isArray(result.errors) ? result.errors : [];
  const documentData = result.data?.data ?? fallback.documentData;

  const executionOutcome: UiProcessDocumentExecutionOutcome = {
    success: result.success,
    ...(workflowName !== undefined ? { workflowName } : {}),
    completedStepCount,
    ...(failedStepId !== undefined ? { failedStepId } : {}),
    spaceName: fallback.spaceName,
    documentData,
    stepResults,
    notices,
    ...(logWrite !== undefined ? { logWrite } : {}),
    errors,
  };

  return {
    success: result.success,
    ...(!result.success && Array.isArray(result.errors) ? { errors: result.errors } : {}),
    ...(result.contextVariables !== undefined ? { contextVariables: result.contextVariables } : {}),
    executionOutcome,
  };
}

function mapUiProcessExecutionOutcomeToSchemaDrivenOutcome(
  outcome: UiProcessDocumentExecutionOutcome
): SchemaDrivenDocumentExecutionOutcome {
  return {
    success: outcome.success,
    ...(outcome.workflowName !== undefined ? { workflowName: outcome.workflowName } : {}),
    completedStepCount: outcome.completedStepCount,
    ...(outcome.failedStepId !== undefined ? { failedStepId: outcome.failedStepId } : {}),
    spaceName: outcome.spaceName,
    documentData: outcome.documentData,
    stepResults: outcome.stepResults.map((step) => ({
      ...(step.stepId !== undefined ? { stepId: step.stepId } : {}),
      activityType: step.activityType,
      files: step.files.map((file) => ({
        id: file.id,
        name: file.name,
        ...(file.parentId !== undefined ? { parentId: file.parentId } : {}),
        ...(file.parentName !== undefined ? { parentName: file.parentName } : {}),
        ...(file.parentUri !== undefined ? { parentUri: file.parentUri } : {}),
        ...(file.mimeType !== undefined ? { mimeType: file.mimeType } : {}),
        ...(file.uri !== undefined ? { uri: file.uri } : {}),
      })),
      ...(step.notices !== undefined ? { notices: step.notices } : {}),
    })),
    notices: outcome.notices,
    ...(outcome.logWrite !== undefined
      ? {
          logWrite: {
            ...(outcome.logWrite.sheetName !== undefined
              ? { sheetName: outcome.logWrite.sheetName }
              : {}),
            ...(outcome.logWrite.sheetId !== undefined
              ? { sheetId: outcome.logWrite.sheetId }
              : {}),
            ...(outcome.logWrite.rowNumber !== undefined
              ? { rowNumber: outcome.logWrite.rowNumber }
              : {}),
            ...(outcome.logWrite.action !== undefined ? { action: outcome.logWrite.action } : {}),
            ...(outcome.logWrite.uri !== undefined ? { uri: outcome.logWrite.uri } : {}),
          },
        }
      : {}),
    errors: outcome.errors,
  };
}

function toDocumentSourceFiles(
  sourceFiles: readonly UiProcessSourceFileDto[] | undefined
): SourceFile[] | undefined {
  if (sourceFiles === undefined) {
    return undefined;
  }
  return sourceFiles.map((file) => ({
    id: file.id,
    ...(file.name !== undefined ? { name: file.name } : {}),
    ...(file.mimeType !== undefined ? { mimeType: file.mimeType } : {}),
    ...(file.content !== undefined ? { content: file.content } : {}),
  }));
}

export function resolveActionRoute(route: string, baseUrl?: string): string {
  try {
    // If already an absolute URL (e.g., starts with http:// or https://), return as-is
    const parsed = new URL(route);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Not an absolute URL, continue to resolve with baseUrl
  }
  if (baseUrl) {
    try {
      return new URL(route, baseUrl).toString();
    } catch {
      // Fallback to route if URL construction fails
    }
  }
  return route;
}

function mapSelectionItems(
  items: Array<{ text: string; value: string; selected?: boolean | undefined }>
) {
  return items.map((item) => ({
    text: item.text,
    value: item.value,
    ...(item.selected !== undefined ? { selected: item.selected } : {}),
  }));
}

function mapUiAction(
  action?: { action: string; parameters?: Record<string, unknown> | undefined } | undefined,
  baseUrl?: string | undefined
): UiAction | undefined {
  if (!action) {
    return undefined;
  }
  const parameters: Record<string, string> | undefined = action.parameters
    ? Object.fromEntries(
        Object.entries(action.parameters)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => [k, String(v)])
      )
    : undefined;

  const rawRoute = action.action === 'onFormChange' ? '/workspace/on-form-change' : '/workspace/action';
  const route = resolveActionRoute(rawRoute, baseUrl);

  return {
    action: action.action,
    route,
    ...(parameters !== undefined ? { parameters } : {}),
  };
}

function mapUiOpenLink(openLink: UiViewOpenLink): UiOpenLink {
  return {
    openLink: {
      url: openLink.openLink.url,
      ...(openLink.openLink.openAs !== undefined ? { openAs: openLink.openLink.openAs } : {}),
      ...(openLink.openLink.onClose !== undefined ? { onClose: openLink.openLink.onClose } : {}),
    },
  };
}

function mapUiOnClick(
  onClick: UiViewOnClick | undefined,
  baseUrl?: string | undefined
): UiOnClick | undefined {
  if (!onClick) {
    return undefined;
  }
  if ('openLink' in onClick) {
    return mapUiOpenLink(onClick);
  }
  return mapUiAction(onClick, baseUrl);
}

function mapUiColor(color: UiViewColor): UiColor {
  return {
    red: color.red,
    green: color.green,
    blue: color.blue,
    ...(color.alpha !== undefined ? { alpha: color.alpha } : {}),
  };
}

function mapUiButton(btn: UiViewButton, baseUrl?: string | undefined): UiButton {
  const mappedOnClick = mapUiOnClick(btn.onClick, baseUrl);
  return {
    text: btn.text,
    ...(mappedOnClick !== undefined ? { onClick: mappedOnClick } : {}),
    ...(btn.color !== undefined ? { color: mapUiColor(btn.color) } : {}),
    ...(btn.disabled !== undefined ? { disabled: btn.disabled } : {}),
  };
}

export function mapUiViewToWorkspaceUiView(view: UiView, baseUrl?: string | undefined): WorkspaceUiView {
  return {
    ...(view.id !== undefined ? { id: view.id } : {}),
    ...(view.header !== undefined
      ? {
          header: {
            title: view.header.title,
            ...(view.header.subtitle !== undefined ? { subtitle: view.header.subtitle } : {}),
            ...(view.header.imageUrl !== undefined ? { imageUrl: view.header.imageUrl } : {}),
            ...(view.header.imageType !== undefined ? { imageType: view.header.imageType } : {}),
          },
        }
      : {}),
    sections: view.sections.map((section) => ({
      ...(section.header !== undefined ? { header: section.header } : {}),
      ...(section.collapsible !== undefined ? { collapsible: section.collapsible } : {}),
      ...(section.uncollapsibleWidgetsCount !== undefined
        ? { uncollapsibleWidgetsCount: section.uncollapsibleWidgetsCount }
        : {}),
      widgets: section.widgets
        .map((widget): UiViewWidget | undefined => {
          if (widget.textParagraph) {
            return {
              textParagraph: {
                text: widget.textParagraph.text,
                ...(widget.textParagraph.maxLines !== undefined
                  ? { maxLines: widget.textParagraph.maxLines }
                  : {}),
              },
            };
          }
          if (widget.textInput) {
            const mappedAction = mapUiAction(widget.textInput.onChangeAction, baseUrl);
            return {
              textInput: {
                name: widget.textInput.name,
                ...(widget.textInput.label !== undefined ? { label: widget.textInput.label } : {}),
                ...(widget.textInput.hintText !== undefined ? { hintText: widget.textInput.hintText } : {}),
                ...(widget.textInput.value !== undefined ? { value: widget.textInput.value } : {}),
                ...(widget.textInput.autocomplete !== undefined
                  ? { autocomplete: mapSelectionItems(widget.textInput.autocomplete) }
                  : {}),
                ...(mappedAction !== undefined ? { onChangeAction: mappedAction } : {}),
              },
            };
          }
          if (widget.selectionInput) {
            const mappedAction = mapUiAction(widget.selectionInput.onChangeAction, baseUrl);
            return {
              selectionInput: {
                name: widget.selectionInput.name,
                ...(widget.selectionInput.label !== undefined ? { label: widget.selectionInput.label } : {}),
                ...(widget.selectionInput.type !== undefined
                  ? {
                      type: widget.selectionInput.type as 'DROPDOWN' | 'RADIO_BUTTON' | 'CHECK_BOX' | 'SWITCH',
                    }
                  : {}),
                ...(widget.selectionInput.items !== undefined
                  ? { items: mapSelectionItems(widget.selectionInput.items) }
                  : {}),
                ...(mappedAction !== undefined ? { onChangeAction: mappedAction } : {}),
              },
            };
          }
          if (widget.buttonList) {
            return {
              buttonList: {
                buttons: widget.buttonList.buttons.map((btn) => mapUiButton(btn, baseUrl)),
              },
            };
          }
          if (widget.decoratedText) {
            const dt = widget.decoratedText;
            const mappedOnClick = mapUiOnClick(dt.onClick, baseUrl);
            return {
              decoratedText: {
                text: dt.text,
                ...(dt.topLabel !== undefined ? { topLabel: dt.topLabel } : {}),
                ...(dt.wrapText !== undefined ? { wrapText: dt.wrapText } : {}),
                ...(dt.bottomLabel !== undefined ? { bottomLabel: dt.bottomLabel } : {}),
                ...(dt.button !== undefined ? { button: mapUiButton(dt.button, baseUrl) } : {}),
                ...(mappedOnClick !== undefined ? { onClick: mappedOnClick } : {}),
              },
            };
          }
          return undefined;
        })
        .filter((w): w is UiViewWidget => w !== undefined),
    })),
    ...(view.evaluationOrder !== undefined ? { evaluationOrder: view.evaluationOrder } : {}),
  };
}

export type DocumentSpaceServiceFactory = (
  context: WorkspaceExecutionContext
) => DocumentSpaceService | Promise<DocumentSpaceService>;

export type DocumentServiceFactory = (
  context: WorkspaceExecutionContext,
  requestContext?: WorkspaceExecutionContext
) => InjectedDocumentService | Promise<InjectedDocumentService>;

export type SchemaDrivenUiServiceFactory = (
  context: WorkspaceExecutionContext
) => SchemaDrivenUiService | Promise<SchemaDrivenUiService>;

export type UiProcessOrchestratorFactory = (
  context: WorkspaceExecutionContext
) => UiProcessOrchestratorPort | Promise<UiProcessOrchestratorPort>;

export interface UiProcessManagerWiringOptions {
  configProvider?: WorkspaceConfigProviderPort | undefined;
  documentSpaceService?: DocumentSpaceService | undefined;
  createDocumentSpaceService?: DocumentSpaceServiceFactory | undefined;
  manifestProvider: RawManifestProviderPort;
  schemaDrivenUiService?: SchemaDrivenUiService | undefined;
  createSchemaDrivenUiService?: SchemaDrivenUiServiceFactory | undefined;
  documentService?: InjectedDocumentService | undefined;
  createDocumentService?: DocumentServiceFactory | undefined;
  evaluateFormChange?: FormChangeEvaluator | undefined;
  createOrchestrator?: UiProcessOrchestratorFactory | undefined;
  optionsFetcher?: OptionsFetcherPort | undefined;
  uiContextQuery?: UiContextQueryPort | undefined;
  documentLogPort?: UiProcessDocumentLogPort | undefined;
  createDocumentLogPort?:
    | ((
        context: WorkspaceExecutionContext
      ) => UiProcessDocumentLogPort | Promise<UiProcessDocumentLogPort>)
    | undefined;
  driveClient?: GoogleDriveClient | undefined;
  gmailClient?: GoogleGmailClient | undefined;
  gmailPort?: UiProcessGmailPort | undefined;
  compiledSchemaRegistry?: CompiledSchemaRegistryPort | undefined;
  documentSchemaRegistry?: DocumentSchemaRegistryPort | undefined;
  dynamicValidator?: DocumentDynamicValidationPort | undefined;
  validationMessageFormatter?: DynamicValidationMessageFormatter | undefined;
  pdfProcessor?: PdfProcessor | undefined;
  sourceParser?: UiProcessSourceParserPort | undefined;
  createSourceParser?: ((context: WorkspaceExecutionContext) => UiProcessSourceParserPort | Promise<UiProcessSourceParserPort>) | undefined;
  lockedFieldsResolver?: UiProcessLockedFieldsPort | undefined;
  createLockedFieldsResolver?:
    | ((context: WorkspaceExecutionContext) => UiProcessLockedFieldsPort | Promise<UiProcessLockedFieldsPort>)
    | undefined;
  getLookupOptionsInvalidator?:
    | ((context: WorkspaceExecutionContext) => { invalidate(scope?: { spaceId?: string | undefined }): void })
    | undefined;
  templateEvaluator?: unknown;
}

export type UiProcessOrchestratorResolver = (
  context: WorkspaceExecutionContext
) => Promise<UiProcessOrchestratorPort> | UiProcessOrchestratorPort;

export type SchemaDrivenUiServiceResolver = (
  context: WorkspaceExecutionContext
) => Promise<SchemaDrivenUiService> | SchemaDrivenUiService;

export interface RequestScopedUiWrapper {
  (context: WorkspaceExecutionContext): Promise<unknown>;
  processUiEvent(context: WorkspaceExecutionContext): Promise<unknown>;
}

export function createUiProcessRequestWrapper(
  orchestrator: UiProcessOrchestratorPort | UiProcessOrchestratorResolver,
  schemaDrivenUiService: SchemaDrivenUiService | SchemaDrivenUiServiceResolver
): RequestScopedUiWrapper {
  const handler = async (context: WorkspaceExecutionContext): Promise<unknown> => {
    const orchestratorInstance =
      typeof orchestrator === 'function' ? await orchestrator(context) : orchestrator;
    const schemaDrivenUiInstance =
      typeof schemaDrivenUiService === 'function'
        ? await schemaDrivenUiService(context)
        : schemaDrivenUiService;

    const eventContext: UiProcessEventContext = {
      actionName: context.actionName,
      formData: context.formData,
      parameters: context.parameters,
      validationErrors: context.validationErrors,
      hostApp: context.hostApp,
      gmail: context.gmail,
      userOAuthToken: context.userOAuthToken,
      selectedItems: context.selectedItems?.map((item) => ({
        id: item.id,
        ...(item.title !== undefined ? { title: item.title } : {}),
        ...(item.mimeType !== undefined ? { mimeType: item.mimeType } : {}),
      })),
    };

    const intent: UiProcessResult = await orchestratorInstance.processUiEvent(eventContext);

    const view = await schemaDrivenUiInstance.generateView({
      viewId: intent.viewId,
      ...(intent.spaceId !== undefined ? { spaceId: intent.spaceId } : {}),
      ...(intent.documentTypeKey !== undefined ? { documentTypeKey: intent.documentTypeKey } : {}),
      ...(intent.validationErrors !== undefined ? { validationErrors: intent.validationErrors } : {}),
      ...(intent.statusMessages !== undefined ? { statusMessages: intent.statusMessages } : {}),
      ...(intent.formData !== undefined ? { formData: intent.formData } : {}),
      ...(intent.hiddenFields !== undefined ? { hiddenFields: intent.hiddenFields } : {}),
      ...(intent.lockedFields !== undefined ? { lockedFields: intent.lockedFields } : {}),
      ...(intent.executionOutcome !== undefined
        ? { executionOutcome: mapUiProcessExecutionOutcomeToSchemaDrivenOutcome(intent.executionOutcome) }
        : {}),
      ...(intent.selectionState !== undefined
        ? {
            selectionState: {
              spaces: intent.selectionState.spaces,
              spaceTypes: mapSelectionItems(intent.selectionState.spaceTypes),
              documentTypes: mapSelectionItems(intent.selectionState.documentTypes),
              ...(intent.selectionState.files !== undefined
                ? { files: mapSelectionItems(intent.selectionState.files) }
                : {}),
              ...(intent.selectionState.fileSources !== undefined
                ? { fileSources: mapSelectionItems(intent.selectionState.fileSources) }
                : {}),
              ...(intent.selectionState.threadMessages !== undefined
                ? { threadMessages: mapSelectionItems(intent.selectionState.threadMessages) }
                : {}),
            },
          }
        : {}),
    });

    const mappedView = mapUiViewToWorkspaceUiView(view, context.baseUrl);
    if (intent.popToRoot || intent.isUpdateCard) {
      return translateUiViewToUpdateCardAction(mappedView, intent.notification, {
        ...(intent.popToRoot ? { popToRoot: true } : {}),
      });
    }
    return translateUiViewToNavigationAction(mappedView);
  };

  const wrapper = handler as RequestScopedUiWrapper;
  wrapper.processUiEvent = handler;
  return wrapper;
}

export interface UiProcessManagerWiring {
  orchestrator: WorkspaceAddonAdapter;
  requestScopedWrapper: RequestScopedUiWrapper;
  manifestPort: ManifestAdapter;
}

function mapGmailMessageToDescriptor(
  msg: GmailMessageDetails,
  fallbackId: string
): UiProcessGmailMessageDescriptor {
  return {
    id: (msg.id && typeof msg.id === 'string' && msg.id.trim().length > 0)
      ? msg.id
      : (typeof msg.messageId === 'string' ? msg.messageId : fallbackId),
    ...(msg.threadId !== undefined ? { threadId: msg.threadId } : {}),
    ...(msg.subject !== undefined ? { subject: msg.subject } : {}),
    ...(msg.from !== undefined ? { from: msg.from } : {}),
    ...(msg.to !== undefined ? { to: msg.to } : {}),
    ...(msg.cc !== undefined ? { cc: msg.cc } : {}),
    ...(msg.date !== undefined ? { date: msg.date } : {}),
    ...(msg.plainTextBody !== undefined ? { plainTextBody: msg.plainTextBody } : {}),
    ...(msg.htmlBody !== undefined ? { htmlBody: msg.htmlBody } : {}),
    ...(msg.labels !== undefined ? { labels: msg.labels } : {}),
    attachments: (msg.attachments ?? []).map((att) => ({
      id: (att.partId && att.partId.trim().length > 0)
        ? att.partId.trim()
        : att.attachmentId,
      ...(att.partId !== undefined ? { partId: att.partId } : {}),
      ...(att.attachmentId !== undefined ? { attachmentId: att.attachmentId } : {}),
      title: att.filename,
      mimeType: att.mimeType,
    })),
  };
}

export function createGmailPortForToken(
  gmailClient: GoogleGmailClient,
  token?: string
): UiProcessGmailPort {
  return {
    getMessageAttachments: async (messageId: string, accessToken?: string) => {
      const msg = await gmailClient.getMessage(messageId, { auth: accessToken ?? token });
      return (msg.attachments ?? []).map((att) => ({
        id: (att.partId && att.partId.trim().length > 0) ? att.partId.trim() : att.attachmentId,
        partId: att.partId,
        attachmentId: att.attachmentId,
        title: att.filename,
        mimeType: att.mimeType,
      }));
    },
    getThreadMessages: async (threadId: string, opts?: { skipCache?: boolean }) => {
      const clientWithThread = gmailClient as {
        getThread?: (
          threadId: string,
          options?: { auth?: string; skipCache?: boolean }
        ) => Promise<GmailThreadDetails>;
      };
      if (typeof clientWithThread.getThread === 'function') {
        try {
          const details = await clientWithThread.getThread(threadId, {
            ...(token !== undefined ? { auth: token } : {}),
            ...(opts?.skipCache !== undefined ? { skipCache: opts.skipCache } : {}),
          });
          return (details?.messages ?? []).map((msg: GmailMessageDetails) =>
            mapGmailMessageToDescriptor(msg, threadId)
          );
        } catch {
          return [];
        }
      }
      return [];
    },
    getMessageDetails: async (messageId: string, opts?: { skipCache?: boolean }) => {
      const msg = await gmailClient.getMessage(messageId, {
        auth: token,
        skipCache: opts?.skipCache,
      });
      return mapGmailMessageToDescriptor(msg, messageId);
    },
  };
}

export function createUiProcessManagerWiring(
  options: UiProcessManagerWiringOptions
): UiProcessManagerWiring {
  if (!options.documentSpaceService && !options.createDocumentSpaceService) {
    throw new Error(
      'Either documentSpaceService or createDocumentSpaceService must be provided to createUiProcessManagerWiring'
    );
  }

  const configProvider: UiProcessConfigProviderPort = {
    getWorkspaceConfig: async () => {
      if (!options.configProvider) {
        return undefined;
      }
      const cfg = await options.configProvider.getWorkspaceConfig();
      if (!cfg) {
        return undefined;
      }
      return {
        defaultDocumentType: cfg.defaultDocumentType,
        defaultDocumentSpaceType: cfg.defaultDocumentSpaceType,
      };
    },
  };

  const manifestPort = new ManifestAdapter(options.manifestProvider);

  const formEvaluator: UiProcessFormEvaluatorPort | undefined = options.evaluateFormChange
    ? new FormEvaluatorAdapter(manifestPort, options.evaluateFormChange)
    : undefined;

  const fallbackSpaceProvider: UiProcessSpaceProviderPort = {
    getAllTypes: () => (options.documentSpaceService ? options.documentSpaceService.getAllTypes() : []),
    getCollection: (typeId: string) => {
      if (!options.documentSpaceService) {
        throw new Error(
          'documentSpaceService was not provided at startup; use requestScopedWrapper with createDocumentSpaceService'
        );
      }
      return options.documentSpaceService.getCollection(typeId);
    },
  };

  function toStructuredDocumentSpace(
    space:
      | UiProcessDocumentSpaceDto
      | UiProcessSpaceItem
      | string
      | undefined
  ): UiProcessDocumentSpaceDto | undefined {
    if (!space) {
      return undefined;
    }
    if (typeof space === 'object') {
      return {
        id: space.id,
        name: space.name,
        typeId: ('typeId' in space && space.typeId) ? space.typeId : 'default',
        abstractStorageId: ('abstractStorageId' in space && space.abstractStorageId)
          ? space.abstractStorageId
          : space.id,
      };
    }
    return {
      id: space,
      name: space,
      typeId: 'default',
      abstractStorageId: space,
    };
  }

  const gmailClient = options.gmailClient ?? new GoogleGmailClient();

  const fallbackDocumentRunner: UiProcessDocumentRunnerPort | undefined = options.documentService
    ? {
        processDocument: async (payload, eventName) => {
          const space = toStructuredDocumentSpace(payload.space);
          const mappedSourceFiles = toDocumentSourceFiles(payload.sourceFiles);
          const documentPayload: DocumentModel = {
            type: payload.type,
            data: payload.data,
            ...(space ? { space } : {}),
            ...(mappedSourceFiles !== undefined ? { sourceFiles: mappedSourceFiles } : {}),
          };

          const result = await options.documentService!.processDocument(
            documentPayload,
            eventName
          );
          return mapProcessDocumentResultToExecutionResult(result, {
            spaceName: space?.name ?? '',
            documentData: payload.data,
          });
        },
      }
    : undefined;

  const gmailPort: UiProcessGmailPort = options.gmailPort ?? createGmailPortForToken(gmailClient, undefined);

  const orchestrator = new WorkspaceAddonAdapter({
    spaceProvider: fallbackSpaceProvider,
    configProvider,
    manifestPort,
    ...(options.documentLogPort !== undefined ? { documentLogPort: options.documentLogPort } : {}),
    documentRunner: fallbackDocumentRunner,
    formEvaluator,
    gmailPort,
    ...(options.sourceParser !== undefined ? { sourceParser: options.sourceParser } : {}),
    ...(options.lockedFieldsResolver !== undefined
      ? { lockedFieldsResolver: options.lockedFieldsResolver }
      : {}),
  });

  const orchestratorResolver: UiProcessOrchestratorResolver = async (
    context: WorkspaceExecutionContext
  ): Promise<UiProcessOrchestratorPort> => {
    if (options.createOrchestrator) {
      return options.createOrchestrator(context);
    }

    const token = context.userOAuthToken ?? context.gmail?.accessToken;
    const reqGmailPort: UiProcessGmailPort = options.gmailPort ?? createGmailPortForToken(gmailClient, token);

    if (
      !options.createDocumentSpaceService &&
      !options.createDocumentService &&
      !options.createSourceParser &&
      !options.createLockedFieldsResolver &&
      !options.createDocumentLogPort &&
      !options.getLookupOptionsInvalidator &&
      !token
    ) {
      return orchestrator;
    }

    const reqDocumentLogPort: UiProcessDocumentLogPort | undefined = options.createDocumentLogPort
      ? await options.createDocumentLogPort(context)
      : options.documentLogPort;

    const reqSourceParser: UiProcessSourceParserPort | undefined = options.createSourceParser
      ? await options.createSourceParser(context)
      : options.sourceParser;

    const docSpaceService = options.createDocumentSpaceService
      ? await options.createDocumentSpaceService(context)
      : options.documentSpaceService;

    const reqSpaceProvider: UiProcessSpaceProviderPort = {
      getAllTypes: () => (docSpaceService ? docSpaceService.getAllTypes() : []),
      getCollection: (typeId: string) => {
        if (!docSpaceService) {
          throw new Error('DocumentSpaceService not provided');
        }
        return docSpaceService.getCollection(typeId);
      },
    };

    const reqDocumentRunner: UiProcessDocumentRunnerPort | undefined =
      options.documentService || options.createDocumentService
        ? {
            processDocument: async (payload, eventName) => {
              const { sourceFiles, targetMessageId, selectedLogId, ...documentPayload } = payload;
              const space = toStructuredDocumentSpace(documentPayload.space);
              const mappedSourceFiles = toDocumentSourceFiles(sourceFiles);
              const targetDocPayload: DocumentModel = {
                type: documentPayload.type,
                data: documentPayload.data,
                ...(space ? { space } : {}),
                ...(mappedSourceFiles !== undefined ? { sourceFiles: mappedSourceFiles } : {}),
              };

              const activeSourceFiles = sourceFiles ?? [];
              const activeContext: WorkspaceExecutionContext = {
                ...context,
                ...(targetMessageId
                  ? {
                      gmail: {
                        ...(context.gmail ?? {}),
                        messageId: targetMessageId,
                      },
                    }
                  : {}),
                selectedLogId,
                sourceFiles: activeSourceFiles,
                selectedItems: activeSourceFiles.map((file) => ({
                  id: file.id,
                  ...(file.name !== undefined ? { title: file.name } : {}),
                  ...(file.mimeType !== undefined ? { mimeType: file.mimeType } : {}),
                })),
              };

              const docService = options.createDocumentService
                ? await options.createDocumentService(activeContext, context)
                : options.documentService;

              if (!docService) {
                throw new Error('DocumentService not provided');
              }

              const result = await docService.processDocument(
                targetDocPayload,
                eventName
              );
              return mapProcessDocumentResultToExecutionResult(result, {
                spaceName: space?.name ?? '',
                documentData: documentPayload.data,
              });
            },
          }
        : undefined;


    const lookupInvalidator = options.getLookupOptionsInvalidator
      ? options.getLookupOptionsInvalidator(context)
      : undefined;

    const reqLockedFieldsResolver: UiProcessLockedFieldsPort | undefined =
      options.createLockedFieldsResolver
        ? await options.createLockedFieldsResolver(context)
        : options.lockedFieldsResolver;

    return new WorkspaceAddonAdapter({
      spaceProvider: reqSpaceProvider,
      configProvider,
      manifestPort,
      ...(reqDocumentLogPort !== undefined ? { documentLogPort: reqDocumentLogPort } : {}),
      documentRunner: reqDocumentRunner,
      formEvaluator,
      gmailPort: reqGmailPort,
      ...(reqSourceParser !== undefined ? { sourceParser: reqSourceParser } : {}),
      ...(reqLockedFieldsResolver !== undefined
        ? { lockedFieldsResolver: reqLockedFieldsResolver }
        : {}),
      ...(lookupInvalidator !== undefined
        ? { onLogCopied: (spaceId: string) => lookupInvalidator.invalidate({ spaceId }) }
        : {}),
    });
  };

  const schemaDrivenUiOrResolver: SchemaDrivenUiService | SchemaDrivenUiServiceResolver = options.createSchemaDrivenUiService
    ? (context: WorkspaceExecutionContext) => options.createSchemaDrivenUiService!(context)
    : (options.schemaDrivenUiService ??
        createSchemaDrivenUiWiring({
          manifestProvider: options.manifestProvider,
          ...(options.optionsFetcher !== undefined ? { optionsFetcher: options.optionsFetcher } : {}),
          ...(options.uiContextQuery !== undefined ? { uiContextQuery: options.uiContextQuery } : {}),
          ...(options.driveClient !== undefined ? { driveClient: options.driveClient } : {}),
          ...(options.templateEvaluator !== undefined
            ? { templateEvaluator: options.templateEvaluator }
            : {}),
        }).schemaDrivenUiService);

  const requestScopedWrapper = createUiProcessRequestWrapper(
    orchestratorResolver,
    schemaDrivenUiOrResolver
  );

  return {
    orchestrator,
    requestScopedWrapper,
    manifestPort,
  };
}
