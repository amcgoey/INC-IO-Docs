import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const PLUGIN_ROOT = path.join(REPO_ROOT, '.agents/plugins/document-log-migrator');

function parseFrontmatter(markdown: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!match?.[1]) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colonIndex = line.indexOf(':');
    if (colonIndex > 0) {
      const key = line.slice(0, colonIndex).trim();
      const value = line.slice(colonIndex + 1).trim();
      result[key] = value;
    }
  }
  return result;
}

function extractRelativeMarkdownLinks(markdown: string): string[] {
  const links: string[] = [];
  const regex = /\[[^\]]+\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const target = match[1]?.trim();
    if (target && !target.startsWith('http://') && !target.startsWith('https://') && !target.startsWith('#')) {
      const pathOnly = target.split('#')[0];
      if (pathOnly) {
        links.push(pathOnly);
      }
    }
  }
  return links;
}

describe('document-log-migrator workspace plugin bundle', () => {
  it('has a valid plugin.json manifest', () => {
    const manifestPath = path.join(PLUGIN_ROOT, 'plugin.json');
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
    expect(manifest['name']).toBe('document-log-migrator');
    expect(typeof manifest['displayName']).toBe('string');
    expect(typeof manifest['version']).toBe('string');
    expect(typeof manifest['description']).toBe('string');
  });

  it('has co-located GLOSSARY.md glossary', () => {
    const glossaryPath = path.join(REPO_ROOT, 'infra/admin/document-log-migrator/GLOSSARY.md');
    expect(fs.existsSync(glossaryPath)).toBe(true);
    expect(fs.readFileSync(glossaryPath, 'utf-8').trim().length).toBeGreaterThan(0);
  });

  it('enforces invocation gates and valid relative links across all three skills', () => {
    const skills: Array<{ name: string; disableModelInvocation: boolean }> = [
      { name: 'migrate-inspect', disableModelInvocation: false },
      { name: 'migrate-plan', disableModelInvocation: true },
      { name: 'migrate-apply', disableModelInvocation: true },
    ];

    for (const skill of skills) {
      const skillDir = path.join(PLUGIN_ROOT, 'skills', skill.name);
      const skillFilePath = path.join(skillDir, 'SKILL.md');
      expect(fs.existsSync(skillFilePath)).toBe(true);

      const content = fs.readFileSync(skillFilePath, 'utf-8');
      const frontmatter = parseFrontmatter(content);
      expect(frontmatter['name']).toBe(skill.name);
      expect(typeof frontmatter['description']).toBe('string');

      if (skill.disableModelInvocation) {
        expect(frontmatter['disable-model-invocation']).toBe('true');
      } else {
        expect(frontmatter['disable-model-invocation']).not.toBe('true');
      }

      const links = extractRelativeMarkdownLinks(content);
      expect(links.length).toBeGreaterThan(0);
      for (const relLink of links) {
        const resolved = path.resolve(skillDir, relLink);
        expect(fs.existsSync(resolved), `Broken link "${relLink}" in ${skill.name}/SKILL.md`).toBe(true);
      }
    }
  });
});
