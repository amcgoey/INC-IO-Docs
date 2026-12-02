import { describe, it, expect, vi, afterEach } from 'vitest';
import { evaluateFormChange } from './json-logic-evaluator';
import * as jsonLogicGraph from '../validation/json-logic-graph';
import { deepFreeze } from '../validation/json-schema';

describe('json-logic-evaluator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('evaluates cascaded calculated fields using computeValue and Kahn topological order', () => {
    const rawFormData = {
      baseValue: 'HELLO',
    };

    const dataSchema = {
      fields: [
        { key: 'baseValue' },
        { key: 'step1' },
        { key: 'step2' },
      ],
    };

    const uiSchema = {
      layout: ['baseValue', 'step1', 'step2'],
      fields: {
        step1: {
          computeValue: {
            cat: [{ var: 'data.baseValue' }, ' WORLD'],
          },
        },
        step2: {
          computeValue: {
            cat: [{ var: 'data.step1' }, '!'],
          },
        },
      },
    };

    const result = evaluateFormChange(rawFormData, dataSchema, uiSchema);

    expect(result.computedData).toEqual({
      baseValue: 'HELLO',
      step1: 'HELLO WORLD',
      step2: 'HELLO WORLD!',
    });
    expect(result.hiddenFields).toEqual([]);
    expect(result.disabledFields).toEqual([]);
  });

  it('evaluates showIf condition to populate hiddenFields when falsy', () => {
    const rawFormData = {
      documentType: 'INVOICE',
      contractNumber: 'CNT-123',
    };

    const dataSchema = {
      fields: [
        { key: 'documentType' },
        { key: 'contractNumber' },
        { key: 'invoiceNumber' },
      ],
    };

    const uiSchema = {
      layout: ['documentType', 'contractNumber', 'invoiceNumber'],
      fields: {
        contractNumber: {
          showIf: { '==': [{ var: 'data.documentType' }, 'CONTRACT'] },
        },
        invoiceNumber: {
          showIf: { '==': [{ var: 'data.documentType' }, 'INVOICE'] },
        },
      },
    };

    const result = evaluateFormChange(rawFormData, dataSchema, uiSchema);

    expect(result.hiddenFields).toContain('contractNumber');
    expect(result.hiddenFields).not.toContain('invoiceNumber');
  });

  it('evaluates disableIf condition to populate disabledFields when truthy', () => {
    const rawFormData = {
      status: 'LOCKED',
      notes: 'Some notes',
    };

    const dataSchema = {
      fields: [{ key: 'status' }, { key: 'notes' }],
    };

    const uiSchema = {
      layout: ['status', 'notes'],
      fields: {
        notes: {
          disableIf: { '==': [{ var: 'data.status' }, 'LOCKED'] },
        },
      },
    };

    const result = evaluateFormChange(rawFormData, dataSchema, uiSchema);

    expect(result.disabledFields).toContain('notes');
  });

  it('incorporates default values from dataSchema if not provided in rawFormData', () => {
    const rawFormData = {};

    const dataSchema = {
      fields: [
        { key: 'amount', defaultValue: 100 },
        { key: 'tax' },
      ],
    };

    const uiSchema = {
      layout: ['amount', 'tax'],
      fields: {
        tax: {
          computeValue: {
            '*': [{ var: 'data.amount' }, 0.2],
          },
        },
      },
    };

    const result = evaluateFormChange(rawFormData, dataSchema, uiSchema);

    expect(result.computedData.amount).toBe(100);
    expect(result.computedData.tax).toBe(20);
  });

  it('uses precomputed uiSchema.evaluationOrder without calling computeEvaluationOrder and supports deepFrozen schemas', () => {
    const computeSpy = vi.spyOn(jsonLogicGraph, 'computeEvaluationOrder');

    const dataSchema = deepFreeze({
      fields: [{ key: 'baseValue' }, { key: 'step1' }, { key: 'step2' }],
    });

    const uiSchema = deepFreeze({
      layout: ['baseValue', 'step1', 'step2'],
      evaluationOrder: ['baseValue', 'step1', 'step2'],
      fields: {
        step1: {
          computeValue: { cat: [{ var: 'data.baseValue' }, ' WORLD'] },
        },
        step2: {
          computeValue: { cat: [{ var: 'data.step1' }, '!'] },
        },
      },
    });

    const result = evaluateFormChange({ baseValue: 'HI' }, dataSchema, uiSchema);

    expect(computeSpy).not.toHaveBeenCalled();
    expect(result.computedData).toEqual({
      baseValue: 'HI',
      step1: 'HI WORLD',
      step2: 'HI WORLD!',
    });
  });

  it('falls back to computeEvaluationOrder when uiSchema.evaluationOrder is omitted', () => {
    const computeSpy = vi.spyOn(jsonLogicGraph, 'computeEvaluationOrder');

    const dataSchema = {
      fields: [{ key: 'a' }, { key: 'b' }],
    };

    const uiSchema = {
      layout: ['a', 'b'],
      fields: {
        b: {
          computeValue: { cat: [{ var: 'data.a' }, '-done'] },
        },
      },
    };

    const result = evaluateFormChange({ a: 'start' }, dataSchema, uiSchema);

    expect(computeSpy).toHaveBeenCalledTimes(1);
    expect(result.computedData).toEqual({ a: 'start', b: 'start-done' });
  });
});
