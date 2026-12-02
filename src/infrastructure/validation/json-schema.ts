import { Value } from '@sinclair/typebox/value';
import { TypeCompiler, type TypeCheck } from '@sinclair/typebox/compiler';
import type { Static, TSchema } from '@sinclair/typebox';

export interface JsonParseContext {
  filePath?: string;
  description?: string;
}

export function parseJson(content: string, context: JsonParseContext): unknown {
  try {
    return JSON.parse(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    let contextDesc: string;
    if (context.description && context.filePath) {
      contextDesc = `${context.description} at "${context.filePath}"`;
    } else if (context.filePath) {
      contextDesc = `file at "${context.filePath}"`;
    } else if (context.description) {
      contextDesc = context.description;
    } else {
      contextDesc = 'content';
    }
    throw new Error(`Invalid JSON in ${contextDesc}: ${message}`, { cause: err });
  }
}

export function formatValidationErrors<T extends TSchema>(schema: T, value: unknown): string[] {
  return [...Value.Errors(schema, value)].map((e) => `${e.path}: ${e.message}`);
}

export function validateAndCleanSchema<T extends TSchema>(
  schema: T,
  value: unknown,
  errorMessage: string
): Static<T> {
  const cloned = structuredClone(value);
  const cleaned = Value.Clean(schema, cloned);
  if (!Value.Check(schema, cleaned)) {
    const errors = formatValidationErrors(schema, cleaned).join(', ');
    throw new Error(`${errorMessage}: ${errors}`);
  }
  return cleaned as Static<T>;
}

/**
 * Lazily compiles a TypeBox schema via `TypeCompiler.Compile` on first use.
 */
export function compileValidator<T extends TSchema>(
  schema: T
): {
  check(value: unknown): value is Static<T>;
  errors(value: unknown): string[];
  validate(value: unknown, errorMessage: string): Static<T>;
} {
  let compiled: TypeCheck<T> | undefined;
  const getCompiled = (): TypeCheck<T> => {
    if (!compiled) {
      compiled = TypeCompiler.Compile(schema);
    }
    return compiled;
  };
  const collectErrors = (validator: TypeCheck<T>, value: unknown): string[] =>
    [...validator.Errors(value)].map((e) => `${e.path}: ${e.message}`);

  return {
    check(value: unknown): value is Static<T> {
      return getCompiled().Check(value);
    },
    errors(value: unknown): string[] {
      return collectErrors(getCompiled(), value);
    },
    validate(value: unknown, errorMessage: string): Static<T> {
      const validator = getCompiled();
      if (!validator.Check(value)) {
        throw new Error(`${errorMessage}: ${collectErrors(validator, value).join(', ')}`);
      }
      return value;
    },
  };
}

/**
 * Recursively marks object properties and arrays as `readonly`.
 */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

function deepFreezeInternal(value: unknown, visited: WeakSet<object>): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (visited.has(value)) {
    return;
  }
  visited.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeInternal(item, visited);
    }
  } else {
    for (const key of Object.keys(value)) {
      deepFreezeInternal((value as Record<string, unknown>)[key], visited);
    }
  }
  Object.freeze(value);
}

/**
 * Recursively freezes an object or array in place and returns it typed as `DeepReadonly<T>`.
 */
export function deepFreeze<T>(value: T): DeepReadonly<T> {
  deepFreezeInternal(value, new WeakSet<object>());
  return value as DeepReadonly<T>;
}
