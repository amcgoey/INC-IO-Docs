import * as fs from 'node:fs/promises';
import * as path from 'node:path';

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
