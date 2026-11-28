import * as path from 'node:path';
import { createMigrationCliWiring } from './migration.wiring';
import { writeInspectScratchArtifacts } from '../infrastructure/scratch-workspace';

interface ParsedInspectArgs {
  command: 'inspect';
  documentTypeKey: string;
  legacySpreadsheetId: string;
  spaceNameOrId: string;
  selectedLogId?: string | undefined;
  manifestPath?: string | undefined;
  scratchRootDir: string;
}

function parseCliArgs(argv: readonly string[]): ParsedInspectArgs {
  const [command, ...rest] = argv;
  if (command !== 'inspect') {
    throw new Error(
      `Unsupported or missing command "${command ?? ''}". Usage: inspect --type <documentTypeKey> --legacy-id <spreadsheetId> --space <spaceNameOrId> [--log-id <id>] [--manifest <path>] [--scratch-dir <dir>]`
    );
  }

  let documentTypeKey = '';
  let legacySpreadsheetId = '';
  let spaceNameOrId = '';
  let selectedLogId: string | undefined;
  let manifestPath: string | undefined;
  let scratchRootDir = path.resolve(process.cwd(), 'scratch/document-log-migrator');

  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!flag?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid CLI argument near "${flag ?? ''}".`);
    }
    i++;
    switch (flag) {
      case '--type':
        documentTypeKey = value;
        break;
      case '--legacy-id':
        legacySpreadsheetId = value;
        break;
      case '--space':
        spaceNameOrId = value;
        break;
      case '--log-id':
        selectedLogId = value;
        break;
      case '--manifest':
        manifestPath = path.resolve(value);
        break;
      case '--scratch-dir':
        scratchRootDir = path.resolve(value);
        break;
      default:
        throw new Error(`Unknown CLI flag "${flag}".`);
    }
  }

  if (!documentTypeKey || !legacySpreadsheetId || !spaceNameOrId) {
    throw new Error('Missing required flags: --type, --legacy-id, and --space are all required.');
  }

  return {
    command,
    documentTypeKey,
    legacySpreadsheetId,
    spaceNameOrId,
    ...(selectedLogId !== undefined ? { selectedLogId } : {}),
    ...(manifestPath !== undefined ? { manifestPath } : {}),
    scratchRootDir,
  };
}

export async function runMigratorCli(argv: readonly string[]): Promise<void> {
  const args = parseCliArgs(argv);
  const { logMigrationPort } = createMigrationCliWiring({
    ...(args.manifestPath !== undefined ? { manifestPath: args.manifestPath } : {}),
  });

  const inspection = await logMigrationPort.inspect({
    documentTypeKey: args.documentTypeKey,
    legacySpreadsheetId: args.legacySpreadsheetId,
    spaceNameOrId: args.spaceNameOrId,
    ...(args.selectedLogId !== undefined ? { selectedLogId: args.selectedLogId } : {}),
  });

  const projectSlug =
    inspection.target.status === 'ready' ||
    inspection.target.status === 'ambiguous' ||
    inspection.target.status === 'missing_log'
      ? inspection.target.space.name
      : args.spaceNameOrId;

  const artifacts = await writeInspectScratchArtifacts({
    scratchRootDir: args.scratchRootDir,
    projectSlug,
    inspection,
    draftPlan: inspection.draftPlan,
  });

  console.log(
    JSON.stringify(
      {
        documentTypeKey: inspection.documentTypeKey,
        primarySheetName: inspection.primarySheetName,
        rowCount: inspection.rows.length,
        skippedBlankOrErrorRows: inspection.skippedBlankOrErrorRows,
        targetStatus: inspection.target.status,
        deviations: inspection.deviations,
        warningCount: inspection.warnings.length,
        artifacts,
      },
      null,
      2
    )
  );
}

if (require.main === module) {
  runMigratorCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
