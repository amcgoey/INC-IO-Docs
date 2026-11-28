import type { KnipConfig } from 'knip' with { 'resolution-mode': 'import' };

const config: KnipConfig = {
  entry: ['infra/admin/*/src/app/cli.ts'],
  project: ['src/**/*.ts', 'test/**/*.ts', 'infra/admin/*/src/**/*.ts'],
  vitest: {
    entry: ['test/**/*.test.ts', 'src/**/*.test.ts', 'infra/admin/**/*.test.ts', 'test/e2e/**/*-e2e.ts'],
  },
  ignoreBinaries: ['semgrep'],
};

export default config;
