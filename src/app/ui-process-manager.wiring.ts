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
  type UiProcessSourceParserPort,
  type UiProcessLockedFieldsPort,
  type UiProcessSourceFileDto,
  type UiProcessDocumentExecutionOutcome,
  type UiProcessDocumentExecutionResult,
  type UiProcessExecutionFileLocator,
  type UiProcessExecutionLogWrite,
  type UiProcessExecutionStepResult,
  type PickerHandoffPort,
} from '../features/ui-process-manager';
import { DrivePickerHandoffAdapter } from '../features/ui-process-manager/adapters/drive-picker-handoff.adapter';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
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
  UiViewPickerLaunch,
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
import { GoogleGmailClient } from '../infrastructure/gmail/gmail-client';
import type { CacheSession } from '../infrastructure/cache/cache-session';
import { createGmailPortForToken } from '../features/ui-process-manager/adapters/google-gmail.adapter';
import { GmailLabelMapAdapter } from '../features/ui-process-manager/adapters/gmail-label-map.adapter';
import { CachingGmailLabelMapAdapter } from '../features/ui-process-manager/adapters/caching-gmail-labels.adapter';
import { CachingUiProcessGmailAdapter } from '../features/ui-process-manager/adapters/caching-gmail.adapter';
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
    origin: file.origin,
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

export interface PickerConfig {
  pickerUrl: string;
  pickerEnv: 'dev' | 'prod';
}

export interface PickerConfigInput {
  pickerConfig?: PickerConfig | undefined;
  pickerUrl?: string | undefined;
  pickerEnv?: string | undefined;
}

export function resolvePickerConfig(
  input?: PickerConfigInput,
  options?: { requireInProduction?: boolean | undefined }
): PickerConfig | undefined {
  const rawUrl =
    input?.pickerConfig !== undefined
      ? input.pickerConfig.pickerUrl
      : input?.pickerUrl !== undefined
        ? input.pickerUrl
        : process.env.PICKER_URL;
  const rawEnv =
    input?.pickerConfig !== undefined
      ? input.pickerConfig.pickerEnv
      : input?.pickerEnv !== undefined
        ? input.pickerEnv
        : process.env.PICKER_ENV;

  const trimmedUrl = rawUrl?.trim();
  const trimmedEnv = rawEnv?.trim();
  const hasUrl = trimmedUrl !== undefined && trimmedUrl.length > 0;
  const hasEnv = trimmedEnv !== undefined && trimmedEnv.length > 0;

  if (!hasUrl && !hasEnv) {
    if (options?.requireInProduction && process.env.NODE_ENV === 'production') {
      throw new Error('PICKER_URL and PICKER_ENV must be configured in production.');
    }
    return undefined;
  }

  if (hasUrl !== hasEnv) {
    throw new Error(
      'PICKER_URL and PICKER_ENV must both be configured when enabling Picker (only one was set).'
    );
  }

  const normalizedUrl = trimmedUrl!.replace(/\/+$/, '');
  if (!/^https:\/\/\S+$/.test(normalizedUrl)) {
    throw new Error(
      `PICKER_URL must be a valid HTTPS URL starting with "https://", received: "${rawUrl}"`
    );
  }
  try {
    const parsed = new URL(normalizedUrl);
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      throw new Error('Invalid HTTPS URL');
    }
  } catch {
    throw new Error(
      `PICKER_URL must be a valid HTTPS URL starting with "https://", received: "${rawUrl}"`
    );
  }

  if (trimmedEnv !== 'dev' && trimmedEnv !== 'prod') {
    throw new Error(`Invalid PICKER_ENV "${rawEnv}": expected "dev" or "prod".`);
  }

  return {
    pickerUrl: normalizedUrl,
    pickerEnv: trimmedEnv,
  };
}

export interface UiViewPickerContext {
  pickerConfig?: PickerConfig | undefined;
  userEmail?: string | undefined;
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

function mapUiPickerLaunch(
  pickerLaunch: UiViewPickerLaunch,
  pickerContext: UiViewPickerContext | undefined
): UiOpenLink {
  if (!pickerContext?.pickerConfig) {
    throw new Error('Cannot map pickerLaunch onClick without pickerConfig');
  }
  const normalizedBase = pickerContext.pickerConfig.pickerUrl.replace(/\/+$/, '');
  const url = new URL(`${normalizedBase}/`);
  url.searchParams.set('contextKey', pickerLaunch.pickerLaunch.contextKey);
  url.searchParams.set('host', pickerLaunch.pickerLaunch.host);
  const loginHint = pickerContext.userEmail?.trim();
  if (loginHint) {
    url.searchParams.set('loginHint', loginHint);
  }
  return {
    openLink: {
      url: url.toString(),
      openAs: 'OVERLAY',
      onClose: 'RELOAD',
    },
  };
}

function mapUiOnClick(
  onClick: UiViewOnClick | undefined,
  baseUrl?: string | undefined,
  pickerContext?: UiViewPickerContext | undefined
): UiOnClick | undefined {
  if (!onClick) {
    return undefined;
  }
  if ('openLink' in onClick) {
    return mapUiOpenLink(onClick);
  }
  if ('pickerLaunch' in onClick) {
    return mapUiPickerLaunch(onClick, pickerContext);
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

function mapUiButton(
  btn: UiViewButton,
  baseUrl?: string | undefined,
  pickerContext?: UiViewPickerContext | undefined
): UiButton {
  const mappedOnClick = mapUiOnClick(btn.onClick, baseUrl, pickerContext);
  return {
    text: btn.text,
    ...(mappedOnClick !== undefined ? { onClick: mappedOnClick } : {}),
    ...(btn.color !== undefined ? { color: mapUiColor(btn.color) } : {}),
    ...(btn.disabled !== undefined ? { disabled: btn.disabled } : {}),
  };
}

export function mapUiViewToWorkspaceUiView(
  view: UiView,
  baseUrl?: string | undefined,
  pickerContext?: UiViewPickerContext | undefined
): WorkspaceUiView {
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
                buttons: widget.buttonList.buttons.map((btn) => mapUiButton(btn, baseUrl, pickerContext)),
              },
            };
          }
          if (widget.decoratedText) {
            const dt = widget.decoratedText;
            const mappedOnClick = mapUiOnClick(dt.onClick, baseUrl, pickerContext);
            return {
              decoratedText: {
                text: dt.text,
                ...(dt.topLabel !== undefined ? { topLabel: dt.topLabel } : {}),
                ...(dt.wrapText !== undefined ? { wrapText: dt.wrapText } : {}),
                ...(dt.bottomLabel !== undefined ? { bottomLabel: dt.bottomLabel } : {}),
                ...(dt.button !== undefined ? { button: mapUiButton(dt.button, baseUrl, pickerContext) } : {}),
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
  getCacheSession?: ((context: WorkspaceExecutionContext) => CacheSession) | undefined;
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
  pickerConfig?: PickerConfig | undefined;
  pickerHandoffPort?: PickerHandoffPort | undefined;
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
  schemaDrivenUiService: SchemaDrivenUiService | SchemaDrivenUiServiceResolver,
  pickerConfig?: PickerConfig | undefined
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
      ...(pickerConfig !== undefined && intent.pickerLaunch !== undefined
        ? { pickerLaunch: intent.pickerLaunch }
        : {}),
      ...(intent.pickedFiles !== undefined ? { pickedFiles: intent.pickedFiles } : {}),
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
              ...(intent.selectionState.threadMessages !== undefined
                ? { threadMessages: mapSelectionItems(intent.selectionState.threadMessages) }
                : {}),
            },
          }
        : {}),
    });

    const mappedView = mapUiViewToWorkspaceUiView(view, context.baseUrl, {
      ...(pickerConfig !== undefined ? { pickerConfig } : {}),
      ...(context.userEmail !== undefined ? { userEmail: context.userEmail } : {}),
    });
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
    const rawDriveToken =
      'driveUserOAuthToken' in context
        ? context.driveUserOAuthToken
        : context.userOAuthToken && context.userOAuthToken !== context.gmail?.accessToken
          ? context.userOAuthToken
          : undefined;
    const driveUserOAuthToken =
      typeof rawDriveToken === 'string' && rawDriveToken.trim().length > 0
        ? rawDriveToken.trim()
        : undefined;
    const reqPickerHandoffPort: PickerHandoffPort | undefined =
      options.pickerHandoffPort ??
      (options.pickerConfig && driveUserOAuthToken
        ? new DrivePickerHandoffAdapter({
            driveClient: new GoogleDriveClient({ auth: driveUserOAuthToken }),
            env: options.pickerConfig.pickerEnv,
          })
        : undefined);
    const cacheSession = options.getCacheSession ? options.getCacheSession(context) : undefined;
    let baseGmailPort: UiProcessGmailPort;
    if (options.gmailPort) {
      baseGmailPort = options.gmailPort;
    } else {
      const baseLabelMapPort = new GmailLabelMapAdapter(gmailClient, token);
      const labelMapPort = cacheSession
        ? new CachingGmailLabelMapAdapter(baseLabelMapPort, cacheSession)
        : baseLabelMapPort;
      baseGmailPort = createGmailPortForToken(gmailClient, token, labelMapPort);
    }
    const reqGmailPort: UiProcessGmailPort = cacheSession
      ? new CachingUiProcessGmailAdapter(baseGmailPort, cacheSession)
      : baseGmailPort;

    if (
      !options.createDocumentSpaceService &&
      !options.createDocumentService &&
      !options.createSourceParser &&
      !options.createLockedFieldsResolver &&
      !options.createDocumentLogPort &&
      !options.getLookupOptionsInvalidator &&
      !options.getCacheSession &&
      !reqPickerHandoffPort &&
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
      ...(reqPickerHandoffPort !== undefined
        ? { pickerHandoffPort: reqPickerHandoffPort }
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
    schemaDrivenUiOrResolver,
    options.pickerConfig
  );

  return {
    orchestrator,
    requestScopedWrapper,
    manifestPort,
  };
}
