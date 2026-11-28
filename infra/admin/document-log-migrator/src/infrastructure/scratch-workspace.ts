import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Static, TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

export function sanitizeProjectSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
}

export interface ScratchArtifactWriteResult {
  workspaceDir: string;
  inspectionPath: string;
  draftPlanPath: string;
}

/**
 * Writes per-project inspection output and initial draft `MigrationPlan` to the git-ignored scratch workspace.
 */
export async function writeInspectScratchArtifacts(params: {
  scratchRootDir: string;
  projectSlug: string;
  inspection: unknown;
  draftPlan: unknown;
}): Promise<ScratchArtifactWriteResult> {
  const slug = sanitizeProjectSlug(params.projectSlug);
  const workspaceDir = path.resolve(params.scratchRootDir, slug);
  await fs.mkdir(workspaceDir, { recursive: true });

  const inspectionPath = path.join(workspaceDir, 'inspection.json');
  const draftPlanPath = path.join(workspaceDir, 'migration-plan.draft.json');

  await Promise.all([
    fs.writeFile(inspectionPath, JSON.stringify(params.inspection, null, 2) + '\n', 'utf-8'),
    fs.writeFile(draftPlanPath, JSON.stringify(params.draftPlan, null, 2) + '\n', 'utf-8'),
  ]);

  return {
    workspaceDir,
    inspectionPath,
    draftPlanPath,
  };
}

export function resolveProjectWorkspaceDir(params: {
  workspaceDir?: string | undefined;
  scratchRootDir: string;
  projectSlug?: string | undefined;
}): string {
  if (params.workspaceDir) {
    return path.resolve(params.workspaceDir);
  }
  if (!params.projectSlug) {
    throw new Error('Either --workspace or --project is required.');
  }
  return path.resolve(params.scratchRootDir, sanitizeProjectSlug(params.projectSlug));
}

export async function readJsonFile<T extends TSchema>(
  filePath: string,
  schema: T
): Promise<Static<T>> {
  const raw = await fs.readFile(filePath, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in "${filePath}": ${message}`, { cause: error });
  }

  if (!Value.Check(schema, parsed)) {
    const errors = [...Value.Errors(schema, parsed)]
      .map((e) => `${e.path}: ${e.message}`)
      .join(', ');
    throw new Error(`Invalid JSON schema in "${filePath}": ${errors}`);
  }

  return parsed;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function writePlanScratchArtifact(params: {
  workspaceDir: string;
  plan: unknown;
}): Promise<{ planPath: string }> {
  await fs.mkdir(params.workspaceDir, { recursive: true });
  const planPath = path.join(params.workspaceDir, 'plan.json');
  await fs.writeFile(planPath, JSON.stringify(params.plan, null, 2) + '\n', 'utf-8');
  return { planPath };
}

export async function writeDryRunScratchArtifacts(params: {
  workspaceDir: string;
  reportMarkdown: string;
  manifest: unknown;
}): Promise<{ reportPath: string; manifestPath: string }> {
  await fs.mkdir(params.workspaceDir, { recursive: true });
  const reportPath = path.join(params.workspaceDir, 'dry-run-report.md');
  const manifestPath = path.join(params.workspaceDir, 'expected-warnings.manifest.json');
  await Promise.all([
    fs.writeFile(reportPath, params.reportMarkdown, 'utf-8'),
    fs.writeFile(manifestPath, JSON.stringify(params.manifest, null, 2) + '\n', 'utf-8'),
  ]);
  return { reportPath, manifestPath };
}

export async function writeApplyScratchArtifact(params: {
  workspaceDir: string;
  applyResult: unknown;
}): Promise<{ applyResultPath: string }> {
  await fs.mkdir(params.workspaceDir, { recursive: true });
  const applyResultPath = path.join(params.workspaceDir, 'apply-result.json');
  await fs.writeFile(applyResultPath, JSON.stringify(params.applyResult, null, 2) + '\n', 'utf-8');
  return { applyResultPath };
}

export async function writeVerifyScratchArtifact(params: {
  workspaceDir: string;
  verifyResult: unknown;
}): Promise<{ verifyResultPath: string }> {
  await fs.mkdir(params.workspaceDir, { recursive: true });
  const verifyResultPath = path.join(params.workspaceDir, 'verify-result.json');
  await fs.writeFile(verifyResultPath, JSON.stringify(params.verifyResult, null, 2) + '\n', 'utf-8');
  return { verifyResultPath };
}
