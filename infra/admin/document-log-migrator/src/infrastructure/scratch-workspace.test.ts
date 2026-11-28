import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Type } from '@sinclair/typebox';
import { afterEach, describe, expect, it } from 'vitest';
import { readJsonFile } from './scratch-workspace';

const TestSchema = Type.Object({
  name: Type.String(),
  count: Type.Number(),
});

describe('readJsonFile', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
    );
  });

  async function createTempFile(filename: string, contents: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scratch-workspace-test-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, filename);
    await fs.writeFile(filePath, contents, 'utf-8');
    return filePath;
  }

  it('reads and validates JSON matching the provided Typebox schema', async () => {
    const filePath = await createTempFile('valid.json', JSON.stringify({ name: 'test', count: 3 }));
    const result = await readJsonFile(filePath, TestSchema);
    expect(result).toEqual({ name: 'test', count: 3 });
  });

  it('throws a contextual error naming filePath on malformed JSON', async () => {
    const filePath = await createTempFile('malformed.json', '{ "name": "test", ');
    await expect(readJsonFile(filePath, TestSchema)).rejects.toThrow(
      new RegExp(filePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    );
  });

  it('throws a descriptive error naming filePath when JSON fails Typebox schema validation', async () => {
    const filePath = await createTempFile(
      'invalid-schema.json',
      JSON.stringify({ name: 'test', count: 'not-a-number' })
    );
    await expect(readJsonFile(filePath, TestSchema)).rejects.toThrow(
      new RegExp(`${filePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*\\/count`)
    );
  });
});
