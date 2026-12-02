import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, it, expect } from 'vitest';

const ROOT_DIR = path.resolve(__dirname, '../..');
const SEMGREP_CONFIG = path.join(ROOT_DIR, 'semgrep.yml');

interface SemgrepResult {
  check_id: string;
  path: string;
  extra?: {
    severity?: string;
  };
}

interface SemgrepJsonOutput {
  results?: SemgrepResult[];
}

function writeFixture(baseDir: string, relPath: string, content: string): void {
  const fullPath = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

describe('Semgrep live-api-cache-seam rule', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'semgrep-cache-seam-'));

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects Live API Cache imports outside caching-*.adapter.ts, src/app/, src/infrastructure/cache/, and tests', () => {
    // Disallowed locations
    writeFixture(
      tempDir,
      'src/features/document-space/domain.ts',
      "import { CacheSession } from '../../../infrastructure/cache/cache-session';\nexport const x = CacheSession;\n"
    );
    writeFixture(
      tempDir,
      'src/features/document-space/ports.ts',
      "import type { CacheStore } from '../../../infrastructure/cache/cache-store';\nexport type T = CacheStore;\n"
    );
    writeFixture(
      tempDir,
      'src/features/document-space/adapters/google-drive-storage-adapter.ts',
      "import { buildCacheKey } from '../../../infrastructure/cache/cache-key';\nexport const k = buildCacheKey;\n"
    );
    writeFixture(
      tempDir,
      'src/infrastructure/drive/drive-client.ts',
      "import { CacheStore } from '../cache/cache-store';\nexport const s = CacheStore;\n"
    );
    writeFixture(
      tempDir,
      'src/infrastructure/workspace-addon/api.ts',
      "import { CacheSession } from '../cache';\nexport const s = CacheSession;\n"
    );
    writeFixture(
      tempDir,
      'infra/admin/document-log-migrator/src/app/cli.ts',
      "import { CacheStore } from '../../../../../src/infrastructure/cache/cache-store';\nexport const s = CacheStore;\n"
    );
    writeFixture(
      tempDir,
      'infra/admin/document-log-migrator/src/features/log/adapters/caching-log.adapter.ts',
      "import { CacheSession } from '../../../../../../src/infrastructure/cache/cache-session';\nexport const s = CacheSession;\n"
    );

    // Allowed locations
    writeFixture(
      tempDir,
      'src/features/document-space/adapters/caching-document-space-storage.adapter.ts',
      "import { buildCacheKey } from '../../../infrastructure/cache/cache-key';\nimport type { CacheSession } from '../../../infrastructure/cache/cache-session';\nexport const ok = [buildCacheKey];\nexport type OkSession = CacheSession;\n"
    );
    writeFixture(
      tempDir,
      'src/app/cache.wiring.ts',
      "import { CacheStore } from '../infrastructure/cache/cache-store';\nexport const store = CacheStore;\n"
    );
    writeFixture(
      tempDir,
      'src/infrastructure/cache/cache-session.ts',
      "import type { CacheStore } from './cache-store';\nexport type S = CacheStore;\n"
    );
    writeFixture(
      tempDir,
      'src/features/document-space/adapters/google-drive-storage-adapter.test.ts',
      "import { CacheSession } from '../../../infrastructure/cache/cache-session';\nexport const t = CacheSession;\n"
    );
    writeFixture(
      tempDir,
      'test/cache-integration.test.ts',
      "import { CacheStore } from '../src/infrastructure/cache/cache-store';\nexport const t = CacheStore;\n"
    );

    const stdout = execFileSync(
      'semgrep',
      ['scan', '--config', SEMGREP_CONFIG, '--json', '--no-git-ignore', '.'],
      {
        cwd: tempDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
      }
    );

    const parsed = JSON.parse(stdout) as SemgrepJsonOutput;
    const cacheSeamFindings = (parsed.results ?? []).filter((r) =>
      r.check_id.endsWith('live-api-cache-seam')
    );

    const flaggedPaths = cacheSeamFindings
      .map((r) => r.path.replace(/\\/g, '/'))
      .sort();

    expect(flaggedPaths).toEqual([
      'infra/admin/document-log-migrator/src/app/cli.ts',
      'infra/admin/document-log-migrator/src/features/log/adapters/caching-log.adapter.ts',
      'src/features/document-space/adapters/google-drive-storage-adapter.ts',
      'src/features/document-space/domain.ts',
      'src/features/document-space/ports.ts',
      'src/infrastructure/drive/drive-client.ts',
      'src/infrastructure/workspace-addon/api.ts',
    ]);

    for (const finding of cacheSeamFindings) {
      expect(finding.extra?.severity).toBe('ERROR');
    }
  });
});
