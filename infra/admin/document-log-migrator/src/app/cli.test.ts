import { describe, expect, it } from 'vitest';
import { parseCliArgs } from './cli';

describe('document-log-migrator CLI argument parsing', () => {
  it('parses --mode on apply for replace-tab and merge', () => {
    const replaceTab = parseCliArgs(['apply', '--project', 'TestProj', '--mode', 'replace-tab']);
    expect(replaceTab.command).toBe('apply');
    if (replaceTab.command === 'apply') {
      expect(replaceTab.targetMode).toBe('replace-tab');
    }

    const merge = parseCliArgs(['apply', '--project', 'TestProj', '--mode', 'merge']);
    expect(merge.command).toBe('apply');
    if (merge.command === 'apply') {
      expect(merge.targetMode).toBe('merge');
    }
  });

  it('rejects invalid --mode values on apply', () => {
    expect(() =>
      parseCliArgs(['apply', '--project', 'TestProj', '--mode', 'invalid-mode'])
    ).toThrow(/invalid.*mode/i);
  });
});
