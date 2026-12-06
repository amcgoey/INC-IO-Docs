import { Type, type Static, type TSchema, type TTuple } from '@sinclair/typebox';
import { TypeCompiler, type TypeCheck } from '@sinclair/typebox/compiler';
import { Value } from '@sinclair/typebox/value';
import type {
  DeepReadonly,
  UiManifestPort,
  UiViewSchemaAdapterPort,
  UiViewAdapterContext,
  OptionsFetcherPort,
  UiContextQueryPort,
  DynamicOptionQuery,
  DynamicOptionItem,
  DynamicOptionResolution,
} from './ports';
import {
  SelectionItemSchema,
  GenerateViewRequestSchema,
  type GenerateViewRequest,
} from './ports';

export {
  SelectionItemSchema,
};
import { DEFAULT_MESSAGE_CATALOG, formatStatusSectionMessage } from './message-catalog';

// --- JSON Logic Schema ---

const DataVarString = Type.String({ pattern: '^data(\\..+)?$' });

const createBinaryOp = <K extends string, S extends TSchema>(op: K, schema: S) =>
  Type.Object(
    { [op]: Type.Tuple([schema, schema]) } as { [P in K]: TTuple<[S, S]> },
    {
      additionalProperties: false,
    }
  );

export const JSONLogicRuleType = Type.Recursive(
  (Self) => {
    const RuleOrPlainObject = Type.Union([
      Self,
      Type.Record(Type.String(), Type.Unknown()),
    ]);

    return Type.Union([
      // Primitives
      Type.String(),
      Type.Number(),
      Type.Boolean(),
      Type.Null(),
      Type.Array(Self),
      // Comparison Operators
      createBinaryOp('==', Self),
      createBinaryOp('!=', Self),
      createBinaryOp('<', Self),
      createBinaryOp('>', Self),
      createBinaryOp('<=', Self),
      createBinaryOp('>=', Self),
      // Arithmetic Operators
      Type.Object({ '+': Type.Array(Self, { minItems: 1 }) }, { additionalProperties: false }),
      Type.Object({ '-': Type.Union([Type.Tuple([Self]), Type.Tuple([Self, Self])]) }, { additionalProperties: false }),
      Type.Object({ '*': Type.Array(Self, { minItems: 2 }) }, { additionalProperties: false }),
      createBinaryOp('/', Self),
      createBinaryOp('%', Self),
      // Logical Operators
      Type.Object({ and: Type.Array(Self, { minItems: 1 }) }, { additionalProperties: false }),
      Type.Object({ or: Type.Array(Self, { minItems: 1 }) }, { additionalProperties: false }),
      Type.Object({ '!': Type.Union([Self, Type.Tuple([Self])]) }, { additionalProperties: false }),
      Type.Object({ '!!': Type.Union([Self, Type.Tuple([Self])]) }, { additionalProperties: false }),
      // Data Access
      Type.Object(
        {
          var: Type.Union([
            DataVarString,
            Type.Tuple([DataVarString]),
            Type.Tuple([DataVarString, RuleOrPlainObject]),
          ]),
        },
        { additionalProperties: false }
      ),
      // Utility Operators
      Type.Object({ cat: Type.Array(Self, { minItems: 1 }) }, { additionalProperties: false }),
      Type.Object({ in: Type.Tuple([Self, RuleOrPlainObject]) }, { additionalProperties: false }),
      Type.Object({ log: Type.Union([Self, Type.Tuple([Self])]) }, { additionalProperties: false }),
    ]);
  },
  { $id: 'SchemaDrivenUiJSONLogicRule' }
);

// --- UI Field & Event Schemas ---

export const UiFieldSchema = Type.Object({
  widget: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  props: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  showIf: Type.Optional(JSONLogicRuleType),
  disableIf: Type.Optional(JSONLogicRuleType),
  computeValue: Type.Optional(JSONLogicRuleType),
  onChange: Type.Optional(Type.Union([Type.Boolean(), Type.String()])),
});

export type UiField = Static<typeof UiFieldSchema>;

export const UiEventRuleType = Type.Object({
  matchFields: Type.Optional(Type.Record(Type.String(), Type.String())),
  workflow: Type.String(),
});

export const UiEventType = Type.Object({
  rules: Type.Optional(Type.Array(UiEventRuleType)),
  catchAllWorkflow: Type.Optional(Type.String()),
});

export const DocumentUiSuccessSummarySchema = Type.Object(
  {
    topLabel: Type.Optional(Type.String()),
    text: Type.String(),
    bottomLabel: Type.Optional(Type.String()),
  },
  { additionalProperties: false }
);

export type DocumentUiSuccessSummary = Static<typeof DocumentUiSuccessSummarySchema>;

export const DocumentUiSuccessArtifactSchema = Type.Object(
  {
    stepId: Type.String(),
    label: Type.String(),
    whenWorkflow: Type.Optional(Type.Record(Type.String(), Type.String())),
    fallbackLabel: Type.Optional(Type.String()),
  },
  { additionalProperties: false }
);

export type DocumentUiSuccessArtifact = Static<typeof DocumentUiSuccessArtifactSchema>;

export const DocumentUiSuccessViewSchema = Type.Object(
  {
    summary: Type.Optional(DocumentUiSuccessSummarySchema),
    artifacts: Type.Optional(Type.Array(DocumentUiSuccessArtifactSchema)),
  },
  { additionalProperties: false }
);

export const UiSchema = Type.Object({
  layout: Type.Optional(Type.Array(Type.String())),
  fields: Type.Optional(Type.Record(Type.String(), UiFieldSchema)),
  events: Type.Optional(Type.Record(Type.String(), UiEventType)),
  evaluationOrder: Type.Optional(Type.Array(Type.String())),
  successView: Type.Optional(DocumentUiSuccessViewSchema),
});

export type UiSchema = Static<typeof UiSchema>;

// --- Abstract UI View Schemas ---

export const UiViewHeaderSchema = Type.Object(
  {
    title: Type.String({ minLength: 1 }),
    subtitle: Type.Optional(Type.String()),
    imageUrl: Type.Optional(Type.String()),
    imageType: Type.Optional(
      Type.Union([Type.Literal('SQUARE'), Type.Literal('CIRCLE')])
    ),
  },
  { additionalProperties: false }
);

export type UiViewHeader = Static<typeof UiViewHeaderSchema>;

export const UiViewActionSchema = Type.Object(
  {
    action: Type.String(),
    parameters: Type.Optional(
      Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Undefined()])
    ),
  },
  { additionalProperties: false }
);

export type UiViewAction = Static<typeof UiViewActionSchema>;

export const UiViewOpenLinkTargetSchema = Type.Object(
  {
    url: Type.String({ minLength: 1 }),
    openAs: Type.Optional(
      Type.Union([Type.Literal('FULL_SIZE'), Type.Literal('OVERLAY'), Type.Undefined()])
    ),
    onClose: Type.Optional(
      Type.Union([Type.Literal('NOTHING'), Type.Literal('RELOAD'), Type.Undefined()])
    ),
  },
  { additionalProperties: false }
);

export const UiViewOpenLinkSchema = Type.Object(
  {
    openLink: UiViewOpenLinkTargetSchema,
  },
  { additionalProperties: false }
);

export type UiViewOpenLink = Static<typeof UiViewOpenLinkSchema>;

export const UiViewPickerLaunchSchema = Type.Object(
  {
    pickerLaunch: Type.Object(
      {
        contextKey: Type.String({ minLength: 1 }),
        host: Type.Union([Type.Literal('drive'), Type.Literal('gmail')]),
      },
      { additionalProperties: false }
    ),
  },
  { additionalProperties: false }
);

export type UiViewPickerLaunch = Static<typeof UiViewPickerLaunchSchema>;

export const UiViewOnClickSchema = Type.Union([
  UiViewActionSchema,
  UiViewOpenLinkSchema,
  UiViewPickerLaunchSchema,
]);

export type UiViewOnClick = Static<typeof UiViewOnClickSchema>;

export const UiViewColorSchema = Type.Object(
  {
    red: Type.Number({ minimum: 0, maximum: 1 }),
    green: Type.Number({ minimum: 0, maximum: 1 }),
    blue: Type.Number({ minimum: 0, maximum: 1 }),
    alpha: Type.Optional(
      Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Undefined()])
    ),
  },
  { additionalProperties: false }
);

export type UiViewColor = Static<typeof UiViewColorSchema>;

export const UiViewButtonSchema = Type.Object(
  {
    text: Type.String(),
    onClick: Type.Optional(Type.Union([UiViewOnClickSchema, Type.Undefined()])),
    color: Type.Optional(Type.Union([UiViewColorSchema, Type.Undefined()])),
    disabled: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
  },
  { additionalProperties: false }
);

export type UiViewButton = Static<typeof UiViewButtonSchema>;

export const UiViewDecoratedTextSchema = Type.Object(
  {
    topLabel: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
    text: Type.String(),
    wrapText: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
    bottomLabel: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
    button: Type.Optional(Type.Union([UiViewButtonSchema, Type.Undefined()])),
    onClick: Type.Optional(Type.Union([UiViewOnClickSchema, Type.Undefined()])),
  },
  { additionalProperties: false }
);

const BaseInputWidgetProps = {
  name: Type.String(),
  label: Type.Optional(Type.String()),
  onChangeAction: Type.Optional(UiViewActionSchema),
};

export const UiViewWidgetSchema = Type.Object(
  {
    type: Type.Optional(Type.String()),
    textParagraph: Type.Optional(
      Type.Object(
        {
          text: Type.String(),
          maxLines: Type.Optional(
            Type.Union([Type.Integer({ minimum: 1 }), Type.Undefined()])
          ),
        },
        { additionalProperties: false }
      )
    ),
    textInput: Type.Optional(
      Type.Object(
        {
          ...BaseInputWidgetProps,
          hintText: Type.Optional(Type.String()),
          value: Type.Optional(Type.String()),
          autocomplete: Type.Optional(Type.Array(SelectionItemSchema)),
        },
        { additionalProperties: false }
      )
    ),
    selectionInput: Type.Optional(
      Type.Object(
        {
          ...BaseInputWidgetProps,
          type: Type.Optional(
            Type.Union([
              Type.Literal('DROPDOWN'),
              Type.Literal('RADIO_BUTTON'),
              Type.Literal('CHECK_BOX'),
              Type.Literal('SWITCH'),
            ])
          ),
          items: Type.Optional(Type.Array(SelectionItemSchema)),
        },
        { additionalProperties: false }
      )
    ),
    buttonList: Type.Optional(
      Type.Object(
        {
          buttons: Type.Array(UiViewButtonSchema),
        },
        { additionalProperties: false }
      )
    ),
    decoratedText: Type.Optional(
      Type.Union([UiViewDecoratedTextSchema, Type.Undefined()])
    ),
  },
  { additionalProperties: false }
);

export type UiViewWidget = Static<typeof UiViewWidgetSchema>;

export const UiViewSectionSchema = Type.Object(
  {
    header: Type.Optional(Type.String()),
    widgets: Type.Array(UiViewWidgetSchema),
    collapsible: Type.Optional(Type.Boolean()),
    uncollapsibleWidgetsCount: Type.Optional(Type.Number()),
  },
  { additionalProperties: false }
);

export type UiViewSection = Static<typeof UiViewSectionSchema>;

export const UiViewModel = Type.Object(
  {
    id: Type.Optional(Type.String()),
    header: Type.Optional(UiViewHeaderSchema),
    sections: Type.Array(UiViewSectionSchema),
    evaluationOrder: Type.Optional(Type.Array(Type.String())),
  },
  { additionalProperties: false }
);

export type UiView = Static<typeof UiViewModel>;

// --- Validation Helpers ---

function formatValidationErrors<T extends TSchema>(schema: T, value: unknown): string[] {
  return [...Value.Errors(schema, value)].map((e) => `${e.path}: ${e.message}`);
}

function validateOrThrow<T extends TSchema>(schema: T, value: unknown, errorMessagePrefix: string): void {
  if (!Value.Check(schema, value)) {
    const errors = formatValidationErrors(schema, value);
    throw new Error(`${errorMessagePrefix}: ${errors.join(', ')}`);
  }
}

function createLazyValidator<T extends TSchema>(
  schema: T
): (value: unknown, errorMessagePrefix: string) => void {
  let compiled: TypeCheck<T> | undefined;
  return (value: unknown, errorMessagePrefix: string): void => {
    compiled ??= TypeCompiler.Compile(schema);
    if (!compiled.Check(value)) {
      const errors = [...compiled.Errors(value)].map((e) => `${e.path}: ${e.message}`);
      throw new Error(`${errorMessagePrefix}: ${errors.join(', ')}`);
    }
  };
}

const validateGenerateViewRequest = createLazyValidator(GenerateViewRequestSchema);
const validateUiView = createLazyValidator(UiViewModel);

export function isDynamicLookupField(
  options: unknown,
  docSchema?: { readonly optionSources?: Readonly<Record<string, unknown>> | undefined }
): options is { source: string } {
  if (!options || typeof options !== 'object') return false;
  const record = options as Record<string, unknown>;
  return (
    typeof record.source === 'string' &&
    docSchema?.optionSources?.[record.source] !== undefined
  );
}

export function normalizeDynamicOptionResolution(
  raw: DynamicOptionResolution | DynamicOptionItem[] | undefined
): DynamicOptionResolution | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    return raw.length > 0
      ? { status: 'ready', items: raw }
      : { status: 'empty', items: [] };
  }
  return raw;
}

// --- Domain Service (Guarded Read) ---

export class SchemaDrivenUiService {
  private readonly adapters: ReadonlyMap<string, UiViewSchemaAdapterPort>;

  constructor(
    private readonly manifestPort: UiManifestPort,
    adapters: UiViewSchemaAdapterPort[] = [],
    private readonly optionsFetcher?: OptionsFetcherPort,
    private readonly uiContextQuery?: UiContextQueryPort
  ) {
    const adapterMap = new Map<string, UiViewSchemaAdapterPort>();
    for (const adapter of adapters) {
      if (!adapter.viewId) {
        throw new Error('Cannot register UiViewSchema adapter without a viewId');
      }
      adapterMap.set(adapter.viewId, adapter);
    }
    this.adapters = adapterMap;
  }

  async generateView(request: GenerateViewRequest): Promise<UiView> {
    validateGenerateViewRequest(request, 'Invalid GenerateViewRequest');

    const adapter = this.adapters.get(request.viewId);
    if (!adapter) {
      throw new Error(`UiViewSchema adapter not registered for viewId "${request.viewId}"`);
    }

    const resolvedSpaceId =
      request.spaceId ??
      (typeof request.formData?.spaceId === 'string' ? request.formData.spaceId : undefined);

    let resolvedUiSchema: DeepReadonly<UiSchema> | undefined = undefined;
    let resolvedDocSchema: UiViewAdapterContext['documentSchema'] = undefined;
    let dynamicOptionsPromise:
      | Promise<Record<string, DynamicOptionResolution | DynamicOptionItem[]>>
      | undefined;

    const requiresDocumentSchema = adapter.requiresDocumentSchema ?? true;
    const requiresUiSchema = adapter.requiresUiSchema ?? 'required';

    if (request.documentTypeKey) {
      if (requiresUiSchema !== 'none') {
        resolvedUiSchema = await this.manifestPort.getUiSchema(request.documentTypeKey);
        if (!resolvedUiSchema) {
          if (requiresUiSchema === 'required') {
            throw new Error(`UiSchema not found for documentTypeKey "${request.documentTypeKey}"`);
          }
        } else if (!Object.isFrozen(resolvedUiSchema)) {
          validateOrThrow(
            UiSchema,
            resolvedUiSchema,
            `Invalid UiSchema for documentTypeKey "${request.documentTypeKey}"`
          );
        }
      }

      if (requiresDocumentSchema) {
        resolvedDocSchema = await this.manifestPort.getDocumentSchema(request.documentTypeKey);

        if (resolvedDocSchema?.fields && this.optionsFetcher) {
          const queries: DynamicOptionQuery[] = [];
          for (const field of resolvedDocSchema.fields) {
            // nosemgrep: domain-pass-through-read
            const options = field.options;
            if (isDynamicLookupField(options, resolvedDocSchema)) {
              if (!queries.some((q) => q.sourceKey === options.source)) {
                const optionSource = resolvedDocSchema.optionSources?.[options.source];
                queries.push({
                  sourceKey: options.source,
                  ...(optionSource !== undefined
                    ? {
                        optionSource: {
                          ...optionSource,
                          properties: optionSource.properties
                            ? [...optionSource.properties]
                            : undefined,
                        },
                      }
                    : {}),
                });
              }
            }
          }

          if (queries.length > 0) {
            const rawSelectedLogId = request.formData?.['SelectDocumentLog'];
            const selectedLogId =
              typeof rawSelectedLogId === 'string' && rawSelectedLogId.trim().length > 0
                ? rawSelectedLogId.trim()
                : undefined;
            dynamicOptionsPromise = this.optionsFetcher.fetchOptions(queries, {
              ...(resolvedSpaceId !== undefined ? { spaceId: resolvedSpaceId } : {}),
              documentTypeKey: request.documentTypeKey,
              ...(selectedLogId !== undefined ? { selectedLogId } : {}),
              ...(request.formData !== undefined ? { formData: request.formData } : {}),
            });
          }
        }
      }
    }

    const uiContextPromise =
      this.uiContextQuery && adapter.contextKeys && adapter.contextKeys.length > 0
        ? this.uiContextQuery.queryContext(adapter.contextKeys, {
            ...(resolvedSpaceId !== undefined ? { spaceId: resolvedSpaceId } : {}),
            ...(request.documentTypeKey !== undefined
              ? { documentTypeKey: request.documentTypeKey }
              : {}),
            ...(request.formData !== undefined ? { formData: request.formData } : {}),
          })
        : undefined;

    const [dynamicOptions, uiContext] = await Promise.all([
      dynamicOptionsPromise,
      uiContextPromise,
    ]);

    const statusMessagesList: string[] = [];
    if (request.statusMessages) {
      statusMessagesList.push(...request.statusMessages);
    }

    if (resolvedDocSchema?.fields && dynamicOptions) {
      const rawLayout =
        resolvedUiSchema?.layout && resolvedUiSchema.layout.length > 0
          ? resolvedUiSchema.layout
          : resolvedDocSchema.fields.map((f) => f.key);
      const hiddenSet = new Set(request.hiddenFields ?? []);
      const visibleLayout = rawLayout.filter((key) => !hiddenSet.has(key));

      const fieldMap = new Map<string, (typeof resolvedDocSchema.fields)[number]>();
      for (const field of resolvedDocSchema.fields) {
        fieldMap.set(field.key, field);
      }

      for (const fieldKey of visibleLayout) {
        const field = fieldMap.get(fieldKey);
        if (!field || !isDynamicLookupField(field.options, resolvedDocSchema)) {
          continue;
        }

        const rawRes = dynamicOptions[field.options.source];
        const resolution = normalizeDynamicOptionResolution(rawRes);
        if (resolution && resolution.status !== 'ready') {
          const optionSource = resolvedDocSchema.optionSources?.[field.options.source];
          const fieldLabel = resolvedUiSchema?.fields?.[fieldKey]?.label ?? field.key;
          const statusMessage = formatStatusSectionMessage(
            DEFAULT_MESSAGE_CATALOG,
            resolution.status,
            resolution.targetPath,
            {
              provider: optionSource?.provider,
              sourceKey: field.options.source,
              fieldLabel,
              errorMessage: resolution.errorMessage,
            }
          );
          if (statusMessage) {
            statusMessagesList.push(statusMessage);
          }
        }
      }
    }

    const deduplicatedStatusMessages = Array.from(new Set(statusMessagesList));

    const adapterContext: UiViewAdapterContext = {
      ...request,
      ...(resolvedUiSchema !== undefined ? { uiSchema: resolvedUiSchema } : {}),
      ...(resolvedDocSchema !== undefined ? { documentSchema: resolvedDocSchema } : {}),
      ...(dynamicOptions !== undefined ? { dynamicOptions } : {}),
      ...(uiContext !== undefined ? { uiContext } : {}),
      ...(deduplicatedStatusMessages.length > 0
        ? { statusMessages: deduplicatedStatusMessages }
        : {}),
    };

    const view = await adapter.composeView(adapterContext);

    validateUiView(view, 'Generated UiView failed validation');

    return view;
  }
}
