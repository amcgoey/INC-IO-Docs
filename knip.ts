import type { KnipConfig } from 'knip' with { 'resolution-mode': 'import' };

const config: KnipConfig = {
  ignoreExportsUsedInFile: true,
  treatConfigHintsAsErrors: true,
  workspaces: {
    '.': {
      entry: [
        'src/app/server.ts!',
        'infra/admin/*/src/app/cli.ts',
        'test/e2e/workspace-action-e2e.ts',
      ],
      project: [
        'src/**/*.ts!',
        '!src/**/*.test.ts!',
        'infra/*.ts',
        'infra/admin/*/src/**/*.ts',
        'test/**/*.ts',
      ],
      includeEntryExports: true,
      ignoreBinaries: ['semgrep', 'gcloud'],
    },
    'infra/pulumi': {
      project: ['**/*.ts!', '!**/*.test.ts!'],
      includeEntryExports: false,
    },
    picker: {
      entry: ['src/server/index.ts!', 'src/client/main.ts!'],
      project: ['src/**/*.ts!', '!src/**/*.test.ts!'],
      includeEntryExports: false,
    },
  },
};

export default config;
