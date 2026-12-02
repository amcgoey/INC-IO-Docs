import {
  type UiViewSection,
  type UiSchema,
  type UiViewWidget,
  type UiField,
  type UiViewAction,
  normalizeDynamicOptionResolution,
  isDynamicLookupField,
} from '../domain';
import type {
  AbstractDataSchema,
  AbstractDataField,
  DeepReadonly,
  StandardWidgetCustomProps,
  SelectionItem,
  DynamicOptionItem,
  DynamicOptionResolution,
} from '../ports';
import { DEFAULT_MESSAGE_CATALOG, formatFieldHint } from '../message-catalog';
import { PRIMARY_ACTION_BUTTON_COLOR, withOnChangeAction } from './common';

export interface DocumentInfoOptions {
  sectionHeader?: string | undefined;
  formData?: Record<string, unknown> | undefined;
  hiddenFields?: string[] | undefined;
  lockedFields?: Record<string, string> | undefined;
  onProcessAction?: UiViewAction | string | undefined;
  processDisabled?: boolean | undefined;
  documentTypeKey?: string | undefined;
  dynamicOptions?: Record<string, DynamicOptionResolution | DynamicOptionItem[]> | undefined;
  onChangeActionParameters?: Record<string, unknown> | undefined;
}

export function getDocumentInfoWidgetName(fieldKey: string, documentTypeKey?: string): string {
  return documentTypeKey ? `${fieldKey}_${documentTypeKey}` : fieldKey;
}

export function camelCaseToTitleCase(str: string): string {
  return str
    .replace(/([A-Z]+)/g, ' $1')
    .replace(/([0-9]+)/g, ' $1')
    .replace(/^./, (s) => s.toUpperCase())
    .trim()
    .replace(/\s+/g, ' ');
}

export function inferDefaultWidget(
  field: DeepReadonly<AbstractDataField>
): 'textInput' | 'selectionInput' {
  if ((field.options !== undefined && field.options !== null) || field.type === 'boolean') {
    return 'selectionInput';
  }
  return 'textInput';
}

interface WidgetBuilderContext {
  field: DeepReadonly<AbstractDataField>;
  label: string;
  widgetName: string;
  uiField: DeepReadonly<UiField> | undefined;
  customProps: StandardWidgetCustomProps;
  onChangeAction: UiViewAction | undefined;
  formValue: unknown | undefined;
  dataSchema?: DeepReadonly<AbstractDataSchema> | undefined;
  dynamicOptions?: Record<string, DynamicOptionResolution | DynamicOptionItem[]> | undefined;
  onChangeActionParameters?: Record<string, unknown> | undefined;
}

type WidgetBuilder = (ctx: WidgetBuilderContext) => UiViewWidget;

export function extractSelectionItems(
  field: DeepReadonly<AbstractDataField>,
  customProps: StandardWidgetCustomProps,
  dataSchema?: DeepReadonly<AbstractDataSchema> | undefined,
  dynamicOptions?: Record<string, DynamicOptionResolution | DynamicOptionItem[]> | undefined
): SelectionItem[] {
  let defaultItems: SelectionItem[] = [];
  if (Array.isArray(field.options)) {
    defaultItems = field.options.map((opt) => {
      if (typeof opt === 'string') {
        return { text: opt, value: opt };
      }
      if (typeof opt === 'object' && opt !== null && 'value' in opt) {
        const typedOpt = opt as { text?: unknown; value: unknown };
        return {
          text: String(typedOpt.text ?? typedOpt.value),
          value: String(typedOpt.value),
        };
      }
      return { text: String(opt), value: String(opt) };
    });
  } else if (
    field.options &&
    typeof field.options === 'object' &&
    'source' in field.options
  ) {
    const sourceKey = (field.options as { source: string }).source;
    if (dynamicOptions && sourceKey in dynamicOptions) {
      const resolution = normalizeDynamicOptionResolution(dynamicOptions[sourceKey]);
      if (resolution) {
        if (resolution.status === 'ready') {
          defaultItems = resolution.items.map((opt) => ({
            text: opt.text,
            value: opt.value,
          }));
        } else if (isDynamicLookupField(field.options, dataSchema)) {
          const optionSource = dataSchema?.optionSources?.[sourceKey];
          const hint = formatFieldHint(
            DEFAULT_MESSAGE_CATALOG,
            resolution.status,
            resolution.targetPath,
            {
              provider: optionSource?.provider,
              sourceKey,
              errorMessage: resolution.errorMessage,
            }
          );
          defaultItems = [{ text: hint ?? '', value: '' }];
        }
      }
    } else if (dataSchema?.options) {
      const rawTuples = dataSchema.options[sourceKey];
      if (Array.isArray(rawTuples)) {
        const optionsObj = field.options as { source: string; key?: string; name?: string };
        const keyProp = optionsObj.key;
        const nameProp = optionsObj.name ?? optionsObj.key;

        defaultItems = rawTuples.map((tuple) => {
          if (typeof tuple === 'object' && tuple !== null) {
            const record = tuple as Record<string, unknown>;
            const value = String(
              (keyProp ? record[keyProp] : undefined) ??
                record.key ??
                record.value ??
                record.name ??
                record.text ??
                ''
            );
            const text = String(
              (nameProp ? record[nameProp] : undefined) ??
                record.name ??
                record.text ??
                record.key ??
                record.value ??
                value
            );
            return { text, value };
          }
          return { text: String(tuple), value: String(tuple) };
        });
      }
    }
  }

  return customProps.items ?? defaultItems;
}

const widgetBuilders: Record<string, WidgetBuilder> = {
  selectionInput: ({ field, label, widgetName, customProps, onChangeAction, formValue, dataSchema, dynamicOptions }) => {
    let baseItems: SelectionItem[];
    if (isDynamicLookupField(field.options, dataSchema)) {
      const rawRes = dynamicOptions?.[field.options.source];
      const resolution = normalizeDynamicOptionResolution(rawRes);
      if (resolution) {
        if (resolution.status === 'ready') {
          baseItems = resolution.items.map((opt) => ({ text: opt.text, value: opt.value }));
        } else {
          const optionSource = dataSchema?.optionSources?.[field.options.source];
          const hint = formatFieldHint(
            DEFAULT_MESSAGE_CATALOG,
            resolution.status,
            resolution.targetPath,
            {
              provider: optionSource?.provider,
              sourceKey: field.options.source,
              fieldLabel: label,
              errorMessage: resolution.errorMessage,
            }
          );
          baseItems = [{ text: hint ?? '', value: '' }];
        }
      } else {
        baseItems = customProps.items ?? [];
      }
    } else {
      baseItems = extractSelectionItems(field, customProps, dataSchema, dynamicOptions);
    }

    const resolvedValue = formValue !== undefined ? formValue : field.defaultValue;
    const items =
      resolvedValue !== undefined
        ? baseItems.map((item) => ({
            ...item,
            selected: String(item.value) === String(resolvedValue),
          }))
        : baseItems;

    return {
      selectionInput: withOnChangeAction(
        {
          name: widgetName,
          label,
          type:
            customProps.type === 'RADIO_BUTTON' ||
            customProps.type === 'CHECK_BOX' ||
            customProps.type === 'SWITCH'
              ? customProps.type
              : 'DROPDOWN',
          items,
        },
        onChangeAction
      ),
    };
  },
  textInput: ({ field, label, widgetName, customProps, onChangeAction, formValue, dataSchema, dynamicOptions }) => {
    let hintText = customProps.placeholder ?? customProps.hintText;
    let autocompleteItems: SelectionItem[] = [];

    if (isDynamicLookupField(field.options, dataSchema)) {
      const rawRes = dynamicOptions?.[field.options.source];
      const resolution = normalizeDynamicOptionResolution(rawRes);
      if (resolution) {
        if (resolution.status === 'ready') {
          autocompleteItems = resolution.items.map((opt) => ({ text: opt.text, value: opt.value }));
        } else {
          const optionSource = dataSchema?.optionSources?.[field.options.source];
          hintText = formatFieldHint(
            DEFAULT_MESSAGE_CATALOG,
            resolution.status,
            resolution.targetPath,
            {
              provider: optionSource?.provider,
              sourceKey: field.options.source,
              fieldLabel: label,
              errorMessage: resolution.errorMessage,
            }
          );
          autocompleteItems = [];
        }
      }
    } else {
      autocompleteItems = extractSelectionItems(field, customProps, dataSchema, dynamicOptions);
    }

    const value =
      formValue !== undefined
        ? String(formValue)
        : field.defaultValue !== undefined
          ? String(field.defaultValue)
          : customProps.value;

    return {
      textInput: withOnChangeAction(
        {
          name: widgetName,
          label,
          ...(hintText !== undefined ? { hintText } : {}),
          ...(value !== undefined ? { value } : {}),
          ...(autocompleteItems.length > 0 ? { autocomplete: autocompleteItems } : {}),
        },
        onChangeAction
      ),
    };
  },
};

export function buildDocumentInfoSection(
  dataSchema: DeepReadonly<AbstractDataSchema>,
  uiSchema?: DeepReadonly<UiSchema> | undefined,
  options?: DocumentInfoOptions | undefined
): UiViewSection {
  const widgets: UiViewWidget[] = [];
  const rawLayout =
    uiSchema?.layout && uiSchema.layout.length > 0
      ? uiSchema.layout
      : dataSchema.fields.map((f) => f.key);

  const hiddenSet = new Set(options?.hiddenFields ?? []);
  const layout = rawLayout.filter((key) => !hiddenSet.has(key));

  const fieldMap = new Map<string, DeepReadonly<AbstractDataField>>();
  for (const field of dataSchema.fields) {
    fieldMap.set(field.key, field);
  }

  for (const fieldKey of layout) {
    const field = fieldMap.get(fieldKey);
    if (!field) {
      continue;
    }

    const uiField = uiSchema?.fields?.[fieldKey];
    const label = uiField?.label ?? camelCaseToTitleCase(field.key);
    const rawLockedValue = options?.lockedFields?.[field.key];
    const lockedValue =
      typeof rawLockedValue === 'string' && rawLockedValue.trim().length > 0
        ? rawLockedValue.trim()
        : undefined;

    if (lockedValue !== undefined) {
      widgets.push({
        decoratedText: {
          topLabel: label,
          text: lockedValue,
          wrapText: true,
        },
      });
      continue;
    }

    const widgetType = uiField?.widget ?? inferDefaultWidget(field);
    const customProps = (uiField?.props as StandardWidgetCustomProps | undefined) ?? {};

    const onChangeAction: UiViewAction | undefined =
      typeof uiField?.onChange === 'string'
        ? {
            action: uiField.onChange,
            ...(options?.onChangeActionParameters ? { parameters: options.onChangeActionParameters } : {}),
          }
        : uiField?.onChange === true
          ? {
              action: 'onFormChange',
              ...(options?.onChangeActionParameters ? { parameters: options.onChangeActionParameters } : {}),
            }
          : undefined;

    const widgetName = getDocumentInfoWidgetName(field.key, options?.documentTypeKey);
    const formValue =
      (options?.documentTypeKey ? options?.formData?.[widgetName] : undefined) ??
      options?.formData?.[field.key];

    const builder = widgetBuilders[widgetType] ?? widgetBuilders.textInput;
    widgets.push(
      builder({
        field,
        label,
        widgetName,
        uiField,
        customProps,
        onChangeAction,
        formValue,
        dataSchema,
        dynamicOptions: options?.dynamicOptions,
      })
    );
  }

  if (options?.onProcessAction !== undefined) {
    const processAction: UiViewAction =
      typeof options.onProcessAction === 'string'
        ? { action: options.onProcessAction }
        : options.onProcessAction;
    widgets.push({
      buttonList: {
        buttons: [
          {
            text: 'Process Document',
            onClick: processAction,
            color: PRIMARY_ACTION_BUTTON_COLOR,
            ...(options.processDisabled ? { disabled: true } : {}),
          },
        ],
      },
    });
  }

  const section: UiViewSection = { widgets };
  if (options?.sectionHeader) {
    section.header = options.sectionHeader;
  }
  return section;
}
