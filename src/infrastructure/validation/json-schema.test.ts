import { describe, it, expect, vi } from 'vitest';
import { Type } from '@sinclair/typebox';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import {
  parseJson,
  formatValidationErrors,
  validateAndCleanSchema,
  compileValidator,
} from './json-schema';

describe('json-schema utilities', () => {
  describe('parseJson', () => {
    it('parses valid JSON string', () => {
      const result = parseJson('{"name": "test", "count": 42}', { description: 'test payload' });
      expect(result).toEqual({ name: 'test', count: 42 });
    });

    it('throws error with context description on invalid JSON', () => {
      expect(() => parseJson('{ invalid json }', { description: 'test config' })).toThrow(
        /Invalid JSON in test config:/i
      );
    });

    it('throws error with structured context including filePath on invalid JSON', () => {
      expect(() =>
        parseJson('{ invalid json }', {
          filePath: '/path/file.json',
          description: 'config file',
        })
      ).toThrow(/Invalid JSON in config file at "\/path\/file\.json":/i);
    });
  });

  describe('formatValidationErrors', () => {
    const TestSchema = Type.Object({
      name: Type.String(),
      age: Type.Number(),
    });

    it('returns empty array when there are no validation errors', () => {
      const errors = formatValidationErrors(TestSchema, { name: 'Alice', age: 30 });
      expect(errors).toEqual([]);
    });

    it('returns formatted path and message for validation errors', () => {
      const errors = formatValidationErrors(TestSchema, { name: 123 });
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.includes('/name'))).toBe(true);
      expect(errors.some((e) => e.includes('/age'))).toBe(true);
    });
  });

  describe('validateAndCleanSchema', () => {
    const SimpleSchema = Type.Object({
      title: Type.String(),
      score: Type.Optional(Type.Number()),
    });

    it('strips extraneous properties and returns typed object', () => {
      const input = {
        title: 'Hello',
        score: 10,
        extraProp: 'to be removed',
      };
      const cleaned = validateAndCleanSchema(SimpleSchema, input, 'Validation error');
      expect(cleaned).toEqual({ title: 'Hello', score: 10 });
      expect(cleaned).not.toHaveProperty('extraProp');
    });

    it('throws descriptive error on schema validation failure', () => {
      const input = {
        title: 123,
      };
      expect(() =>
        validateAndCleanSchema(SimpleSchema, input, 'Invalid schema structure')
      ).toThrow(/Invalid schema structure: \/title:/i);
    });
  });

  describe('compileValidator', () => {
    const UserSchema = Type.Object(
      {
        name: Type.String({ minLength: 1 }),
        count: Type.Number({ minimum: 0 }),
      },
      { additionalProperties: false }
    );

    it('check returns true for valid input and false for invalid input', () => {
      const validator = compileValidator(UserSchema);

      expect(validator.check({ name: 'Alice', count: 2 })).toBe(true);
      expect(validator.check({ name: '', count: 2 })).toBe(false);
      expect(validator.check({ name: 'Alice', count: 2, extra: true })).toBe(false);
    });

    it('errors returns empty array for valid input and formatted errors for invalid input', () => {
      const validator = compileValidator(UserSchema);

      expect(validator.errors({ name: 'Alice', count: 2 })).toEqual([]);

      const errs = validator.errors({ name: '', count: -1 });
      expect(errs.length).toBeGreaterThan(0);
      expect(errs.some((e) => e.includes('/name:'))).toBe(true);
      expect(errs.some((e) => e.includes('/count:'))).toBe(true);
    });

    it('validate returns typed value when valid and throws prefixed error when invalid', () => {
      const validator = compileValidator(UserSchema);

      expect(validator.validate({ name: 'Alice', count: 2 }, 'Invalid user')).toEqual({
        name: 'Alice',
        count: 2,
      });

      expect(() =>
        validator.validate({ name: '', count: 2 }, 'Invalid user')
      ).toThrow(/Invalid user: \/name:/);
    });

    it('lazily compiles schema once across check, errors, and validate calls', () => {
      const compileSpy = vi.spyOn(TypeCompiler, 'Compile');
      try {
        const validator = compileValidator(UserSchema);
        expect(compileSpy).not.toHaveBeenCalled();

        expect(validator.check({ name: 'Alice', count: 1 })).toBe(true);
        expect(compileSpy).toHaveBeenCalledTimes(1);

        expect(validator.errors({ name: '', count: 1 }).length).toBeGreaterThan(0);
        expect(validator.validate({ name: 'Bob', count: 2 }, 'Invalid user')).toEqual({
          name: 'Bob',
          count: 2,
        });
        expect(validator.check({ name: 'Carol', count: 3 })).toBe(true);
        expect(compileSpy).toHaveBeenCalledTimes(1);
      } finally {
        compileSpy.mockRestore();
      }
    });
  });
});
