import type { DeepReadonly } from '../../../infrastructure/validation/json-schema';
import type {
  DocumentSpaceManifestRegistryPort,
  DocumentSpaceUiSchemaQueryPort,
  SpaceUiSchema,
} from '../ports';

export class DocumentSpaceUiSchemaQueryAdapter implements DocumentSpaceUiSchemaQueryPort {
  constructor(
    private readonly spaceManifestRegistry: DocumentSpaceManifestRegistryPort
  ) {}

  async getSpaceUiSchema(spaceTypeKey: string): Promise<DeepReadonly<SpaceUiSchema> | undefined> {
    const spaceTypes = await this.spaceManifestRegistry.getDocumentSpaceTypes();
    const space = spaceTypes.find(
      (s) => s.id === spaceTypeKey || (s as unknown as { key?: string }).key === spaceTypeKey
    );
    return space?.spaceUiSchema as DeepReadonly<SpaceUiSchema> | undefined;
  }
}
