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

  it('parses valid --target-mode and --config-mode on plan', () => {
    const parsedReplace = parseCliArgs([
      'plan',
      '--project',
      'TestProj',
      '--target-mode',
      'create',
      '--config-mode',
      'replace',
    ]);
    expect(parsedReplace.command).toBe('plan');
    if (parsedReplace.command === 'plan') {
      expect(parsedReplace.targetMode).toBe('create');
      expect(parsedReplace.configWriteMode).toBe('replace');
    }

    const parsedAdditive = parseCliArgs([
      'plan',
      '--project',
      'TestProj',
      '--target-mode',
      'merge',
      '--config-mode',
      'additive',
    ]);
    expect(parsedAdditive.command).toBe('plan');
    if (parsedAdditive.command === 'plan') {
      expect(parsedAdditive.targetMode).toBe('merge');
      expect(parsedAdditive.configWriteMode).toBe('additive');
    }
  });

  it('rejects invalid --target-mode values on plan', () => {
    expect(() =>
      parseCliArgs(['plan', '--project', 'TestProj', '--target-mode', 'bad-target-mode'])
    ).toThrow(/invalid.*--target-mode/i);
  });

  it('rejects invalid --config-mode values on plan', () => {
    expect(() =>
      parseCliArgs(['plan', '--project', 'TestProj', '--config-mode', 'bad-config-mode'])
    ).toThrow(/invalid.*--config-mode/i);
  });
});
