import jsonLogic from 'json-logic-js';
import { computeEvaluationOrder } from '../validation/json-logic-graph';

export interface FormEvaluationResult {
  computedData: Record<string, unknown>;
  hiddenFields: string[];
  disabledFields: string[];
}

interface DataFieldLike {
  readonly key: string;
  readonly defaultValue?: unknown;
}

interface DataSchemaLike {
  readonly fields?: readonly DataFieldLike[] | Readonly<Record<string, unknown>>;
}

interface UiFieldLike {
  readonly computeValue?: unknown;
  readonly showIf?: unknown;
  readonly disableIf?: unknown;
}

interface UiSchemaLike {
  readonly layout?: readonly string[];
  readonly fields?: Readonly<Record<string, UiFieldLike>>;
  readonly evaluationOrder?: readonly string[];
}

/**
 * Deep module that evaluates JSON Logic expressions across form fields.
 * Uses precomputed `uiSchema.evaluationOrder` when present, falling back to
 * topological execution order computation, then applies computeValue, showIf, and disableIf rules.
 */
export function evaluateFormChange(
  rawFormData: Readonly<Record<string, unknown>>,
  dataSchema?: unknown,
  uiSchema?: unknown
): FormEvaluationResult {
  const typedDataSchema = dataSchema as DataSchemaLike | undefined;
  const typedUiSchema = uiSchema as UiSchemaLike | undefined;

  const evaluationOrder =
    typedUiSchema?.evaluationOrder ??
    computeEvaluationOrder(
      typedDataSchema as
        | readonly string[]
        | { readonly fields?: readonly { readonly key: string }[] | Readonly<Record<string, unknown>> }
        | Readonly<Record<string, unknown>>
        | undefined,
      typedUiSchema as
        | {
            readonly layout?: readonly string[];
            readonly fields?: Readonly<Record<string, unknown>>;
            readonly evaluationOrder?: readonly string[];
          }
        | undefined
    );

  const computedData: Record<string, unknown> = {};

  // 1. Seed defaults from dataSchema if present
  if (typedDataSchema?.fields && Array.isArray(typedDataSchema.fields)) {
    for (const field of typedDataSchema.fields) {
      if (field.defaultValue !== undefined) {
        computedData[field.key] = field.defaultValue;
      }
    }
  }

  // 2. Overlay raw form data
  for (const [key, value] of Object.entries(rawFormData)) {
    if (value !== undefined) {
      computedData[key] = value;
    }
  }

  const hiddenFields: string[] = [];
  const disabledFields: string[] = [];

  // 3. Evaluate in topological order
  for (const fieldKey of evaluationOrder) {
    const uiField = typedUiSchema?.fields?.[fieldKey];
    if (!uiField) {
      continue;
    }

    if (uiField.computeValue !== undefined) {
      const computedValue = jsonLogic.apply(uiField.computeValue, {
        data: computedData,
      });
      computedData[fieldKey] = computedValue;
    }

    if (uiField.showIf !== undefined) {
      const isVisible = Boolean(
        jsonLogic.apply(uiField.showIf, { data: computedData })
      );
      if (!isVisible) {
        hiddenFields.push(fieldKey);
      }
    }

    if (uiField.disableIf !== undefined) {
      const isDisabled = Boolean(
        jsonLogic.apply(uiField.disableIf, { data: computedData })
      );
      if (isDisabled) {
        disabledFields.push(fieldKey);
      }
    }
  }

  return {
    computedData,
    hiddenFields,
    disabledFields,
  };
}
