import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

const AliasDictionaryFileSchema = Type.Object({
  source: Type.String({ minLength: 1 }),
  mappings: Type.Record(Type.String({ minLength: 1 }), Type.Array(Type.String())),
});
type AliasDictionaryFile = Static<typeof AliasDictionaryFileSchema>;

/**
 * Loads standalone Tier 3 `AliasDictionary` JSON files referenced by the root `manifest.json`.
 */
export async function loadAliasDictionariesFromManifest(
  manifestPath: string,
  aliasPaths: Record<string, string> | undefined,
  sourceKeys: readonly string[]
): Promise<Record<string, Record<string, string[]>>> {
  if (!aliasPaths || sourceKeys.length === 0) {
    return {};
  }

  const manifestDir = path.dirname(manifestPath);
  const result: Record<string, Record<string, string[]>> = {};

  for (const key of sourceKeys) {
    const relPath = aliasPaths[key];
    if (!relPath) {
      continue;
    }
    const resolvedPath = path.resolve(manifestDir, relPath);
    const raw = await fs.readFile(resolvedPath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (!Value.Check(AliasDictionaryFileSchema, parsed)) {
      throw new Error(`Invalid AliasDictionary file at "${resolvedPath}" for source "${key}".`);
    }
    const validated: AliasDictionaryFile = parsed;
    result[key] = validated.mappings;
  }

  return result;
}
