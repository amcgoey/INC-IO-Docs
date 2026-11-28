import * as path from 'node:path';
import type {
  ConfigWriteMode,
  DraftMigrationPlan,
  ExpectedWarningManifest,
  InspectMigrationResult,
  MigrationPlan,
  MigrationPlanRefinements,
  TargetWriteMode,
} from '../features/migration/ports';
import { createMigrationCliWiring } from './migration.wiring';
import {
  fileExists,
  readJsonFile,
  resolveProjectWorkspaceDir,
  writeApplyScratchArtifact,
  writeDryRunScratchArtifacts,
  writeInspectScratchArtifacts,
  writePlanScratchArtifact,
  writeVerifyScratchArtifact,
} from '../infrastructure/scratch-workspace';

type ParsedCliArgs =
  | {
      command: 'inspect';
      documentTypeKey: string;
      legacySpreadsheetId: string;
      spaceNameOrId: string;
      selectedLogId?: string | undefined;
      manifestPath?: string | undefined;
      scratchRootDir: string;
    }
  | {
      command: 'plan';
      workspaceDir?: string | undefined;
      projectSlug?: string | undefined;
      refinementsPath?: string | undefined;
      targetMode?: TargetWriteMode | undefined;
      configWriteMode?: ConfigWriteMode | undefined;
      presets: string[];
      manifestPath?: string | undefined;
      scratchRootDir: string;
    }
  | {
      command: 'dry-run' | 'apply' | 'verify';
      workspaceDir?: string | undefined;
      projectSlug?: string | undefined;
      spaceNameOrId?: string | undefined;
      selectedLogId?: string | undefined;
      targetMode?: TargetWriteMode | undefined;
      manifestPath?: string | undefined;
      scratchRootDir: string;
    };

const VALID_TARGET_MODES: readonly TargetWriteMode[] = ['create', 'fresh', 'replace-tab', 'merge'];

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const [command, ...rest] = argv;
  const defaultScratchRootDir = path.resolve(process.cwd(), 'scratch/document-log-migrator');

  if (command === 'inspect') {
    let documentTypeKey = '';
    let legacySpreadsheetId = '';
    let spaceNameOrId = '';
    let selectedLogId: string | undefined;
    let manifestPath: string | undefined;
    let scratchRootDir = defaultScratchRootDir;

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

  if (command === 'plan') {
    let workspaceDir: string | undefined;
    let projectSlug: string | undefined;
    let refinementsPath: string | undefined;
    let targetMode: TargetWriteMode | undefined;
    let configWriteMode: ConfigWriteMode | undefined;
    const presets: string[] = [];
    let manifestPath: string | undefined;
    let scratchRootDir = defaultScratchRootDir;

    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      const value = rest[i + 1];
      if (!flag?.startsWith('--') || value === undefined) {
        throw new Error(`Invalid CLI argument near "${flag ?? ''}".`);
      }
      i++;
      switch (flag) {
        case '--workspace':
          workspaceDir = path.resolve(value);
          break;
        case '--project':
          projectSlug = value;
          break;
        case '--refinements':
          refinementsPath = path.resolve(value);
          break;
        case '--target-mode':
          targetMode = value as TargetWriteMode;
          break;
        case '--config-mode':
          configWriteMode = value as ConfigWriteMode;
          break;
        case '--preset':
          presets.push(value);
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

    return {
      command,
      ...(workspaceDir !== undefined ? { workspaceDir } : {}),
      ...(projectSlug !== undefined ? { projectSlug } : {}),
      ...(refinementsPath !== undefined ? { refinementsPath } : {}),
      ...(targetMode !== undefined ? { targetMode } : {}),
      ...(configWriteMode !== undefined ? { configWriteMode } : {}),
      presets,
      ...(manifestPath !== undefined ? { manifestPath } : {}),
      scratchRootDir,
    };
  }

  if (command === 'dry-run' || command === 'apply' || command === 'verify') {
    let workspaceDir: string | undefined;
    let projectSlug: string | undefined;
    let spaceNameOrId: string | undefined;
    let selectedLogId: string | undefined;
    let targetMode: TargetWriteMode | undefined;
    let manifestPath: string | undefined;
    let scratchRootDir = defaultScratchRootDir;

    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      const value = rest[i + 1];
      if (!flag?.startsWith('--') || value === undefined) {
        throw new Error(`Invalid CLI argument near "${flag ?? ''}".`);
      }
      i++;
      switch (flag) {
        case '--workspace':
          workspaceDir = path.resolve(value);
          break;
        case '--project':
          projectSlug = value;
          break;
        case '--space':
          spaceNameOrId = value;
          break;
        case '--log-id':
          selectedLogId = value;
          break;
        case '--mode':
          if (!VALID_TARGET_MODES.includes(value as TargetWriteMode)) {
            throw new Error(
              `Invalid --mode "${value}". Expected one of: ${VALID_TARGET_MODES.join(', ')}.`
            );
          }
          targetMode = value as TargetWriteMode;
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

    return {
      command,
      ...(workspaceDir !== undefined ? { workspaceDir } : {}),
      ...(projectSlug !== undefined ? { projectSlug } : {}),
      ...(spaceNameOrId !== undefined ? { spaceNameOrId } : {}),
      ...(selectedLogId !== undefined ? { selectedLogId } : {}),
      ...(targetMode !== undefined ? { targetMode } : {}),
      ...(manifestPath !== undefined ? { manifestPath } : {}),
      scratchRootDir,
    };
  }

  throw new Error(
    `Unsupported or missing command "${command ?? ''}". Supported commands: inspect, plan, dry-run, apply, verify.`
  );
}

export async function runMigratorCli(argv: readonly string[]): Promise<void> {
  const args = parseCliArgs(argv);
  const { logMigrationPort } = createMigrationCliWiring({
    ...(args.manifestPath !== undefined ? { manifestPath: args.manifestPath } : {}),
  });

  if (args.command === 'inspect') {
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
    return;
  }

  const workspaceDir = resolveProjectWorkspaceDir({
    workspaceDir: args.workspaceDir,
    scratchRootDir: args.scratchRootDir,
    projectSlug: args.projectSlug,
  });
  const inspection = await readJsonFile<InspectMigrationResult>(
    path.join(workspaceDir, 'inspection.json')
  );

  if (args.command === 'plan') {
    const planJsonPath = path.join(workspaceDir, 'plan.json');
    const draftPlanPath = path.join(workspaceDir, 'migration-plan.draft.json');
    const basePlanPath = (await fileExists(planJsonPath)) ? planJsonPath : draftPlanPath;
    const basePlan = await readJsonFile<MigrationPlan | DraftMigrationPlan>(basePlanPath);

    const fileRefinements = args.refinementsPath
      ? await readJsonFile<MigrationPlanRefinements>(args.refinementsPath)
      : {};

    const refinements: MigrationPlanRefinements = {
      ...fileRefinements,
      ...(args.targetMode !== undefined ? { targetMode: args.targetMode } : {}),
      ...(args.configWriteMode !== undefined ? { configWriteMode: args.configWriteMode } : {}),
      ...(args.presets.length > 0
        ? { presets: [...(fileRefinements.presets ?? []), ...args.presets] }
        : {}),
    };

    const result = await logMigrationPort.plan({
      inspection,
      basePlan,
      refinements,
    });

    const artifacts = await writePlanScratchArtifact({
      workspaceDir,
      plan: result.plan,
    });

    console.log(
      JSON.stringify(
        {
          planDigest: result.planDigest,
          targetMode: result.plan.targetMode,
          configWriteMode: result.plan.configWriteMode,
          appliedPresets: result.appliedPresets,
          excludedRowCount: result.excludedRowCount,
          includedRowCount: result.includedRowCount,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  const plan = await readJsonFile<MigrationPlan>(path.join(workspaceDir, 'plan.json'));

  if (args.command === 'apply') {
    const expectedWarningManifest = await readJsonFile<ExpectedWarningManifest>(
      path.join(workspaceDir, 'expected-warnings.manifest.json')
    );
    const applyResult = await logMigrationPort.apply({
      plan,
      inspection,
      expectedWarningManifest,
      ...(args.targetMode !== undefined ? { targetMode: args.targetMode } : {}),
      ...(args.spaceNameOrId !== undefined ? { spaceNameOrId: args.spaceNameOrId } : {}),
      ...(args.selectedLogId !== undefined ? { selectedLogId: args.selectedLogId } : {}),
    });

    const artifacts = await writeApplyScratchArtifact({
      workspaceDir,
      applyResult,
    });

    if (applyResult.status !== 'applied') {
      process.exitCode = 1;
    }

    console.log(
      JSON.stringify(
        {
          ...applyResult,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  if (args.command === 'verify') {
    const expectedWarningManifest = await readJsonFile<ExpectedWarningManifest>(
      path.join(workspaceDir, 'expected-warnings.manifest.json')
    );
    const verifyResult = await logMigrationPort.verify({
      documentTypeKey: plan.documentTypeKey,
      spaceNameOrId:
        args.spaceNameOrId ??
        plan.targetSpaceId ??
        (inspection.target.status !== 'missing_space' && inspection.target.status !== 'error'
          ? inspection.target.space.id
          : undefined),
      selectedLogId:
        args.selectedLogId ??
        expectedWarningManifest.targetSpreadsheetId ??
        plan.targetSpreadsheetId,
      expectedWarningManifest,
    });

    const artifacts = await writeVerifyScratchArtifact({
      workspaceDir,
      verifyResult,
    });

    if (verifyResult.status !== 'passed') {
      process.exitCode = 1;
    }

    console.log(
      JSON.stringify(
        {
          ...verifyResult,
          artifacts,
        },
        null,
        2
      )
    );
    return;
  }

  const dryRun = await logMigrationPort.dryRun({
    plan,
    inspection,
    ...(args.spaceNameOrId !== undefined ? { spaceNameOrId: args.spaceNameOrId } : {}),
    ...(args.selectedLogId !== undefined ? { selectedLogId: args.selectedLogId } : {}),
  });

  const artifacts = await writeDryRunScratchArtifacts({
    workspaceDir,
    reportMarkdown: dryRun.reportMarkdown,
    manifest: dryRun.manifest,
  });

  if (dryRun.status === 'blocked') {
    process.exitCode = 1;
  }

  console.log(
    JSON.stringify(
      {
        status: dryRun.status,
        planDigest: dryRun.planDigest,
        tier1ErrorCount: dryRun.tier1Errors.length,
        tier2BlockingErrorCount: dryRun.tier2BlockingErrors.length,
        expectedReadStatus: dryRun.manifest.expectedReadStatus,
        expectedWarningCount: dryRun.manifest.expectedWarnings.length,
        diff: dryRun.diff,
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
