import { describe, expect, it } from 'vitest';
import {
  ManifestAliasesSliceSchema,
  ManifestSpaceTypesSliceSchema,
  validateManifestSlice,
} from './migration.wiring';

describe('migration.wiring manifest slice validation', () => {
  it('accepts valid DocumentSpaceTypes and aliases slices (including additional manifest fields)', () => {
    const raw = {
      name: 'My Manifest',
      DocumentSpaceTypes: [{ id: 'projects', name: 'Projects' }],
      aliases: { contacts: 'assets/aliases/contacts.json' },
    };

    const spaceTypes = validateManifestSlice(
      raw,
      ManifestSpaceTypesSliceSchema,
      'DocumentSpaceTypes'
    );
    expect(spaceTypes.DocumentSpaceTypes?.[0]?.id).toBe('projects');

    const aliases = validateManifestSlice(raw, ManifestAliasesSliceSchema, 'aliases');
    expect(aliases.aliases?.['contacts']).toBe('assets/aliases/contacts.json');
  });

  it('throws a clear error when DocumentSpaceTypes has an invalid shape', () => {
    expect(() =>
      validateManifestSlice(
        { DocumentSpaceTypes: 'not-an-array' },
        ManifestSpaceTypesSliceSchema,
        'DocumentSpaceTypes'
      )
    ).toThrow(/Invalid manifest DocumentSpaceTypes/);

    expect(() =>
      validateManifestSlice(
        { DocumentSpaceTypes: [{ id: 123 }] },
        ManifestSpaceTypesSliceSchema,
        'DocumentSpaceTypes'
      )
    ).toThrow(/Invalid manifest DocumentSpaceTypes/);
  });

  it('throws a clear error when aliases has an invalid shape', () => {
    expect(() =>
      validateManifestSlice({ aliases: ['bad'] }, ManifestAliasesSliceSchema, 'aliases')
    ).toThrow(/Invalid manifest aliases/);

    expect(() =>
      validateManifestSlice({ aliases: { contacts: 42 } }, ManifestAliasesSliceSchema, 'aliases')
    ).toThrow(/Invalid manifest aliases/);
  });
});
