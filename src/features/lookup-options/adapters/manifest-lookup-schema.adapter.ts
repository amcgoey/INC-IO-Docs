import { Value } from '@sinclair/typebox/value';
import { deepFreeze, type DeepReadonly } from '../../../infrastructure/validation/json-schema';
import {
  LookupDocumentSchemaSchema,
  type LookupDocumentSchema,
  type LookupManifestPort,
} from '../ports';

export interface RawLookupManifestProviderPort {
  getRawManifest(): Promise<unknown>;
  readParsedSchema(relPath: string): Promise<unknown>;
}

interface RawDocumentTypeCandidate {
  key?: unknown;
  documentSchema?: unknown;
}

export class ManifestLookupSchemaAdapter implements LookupManifestPort {
  private readonly schemas = new Map<string, DeepReadonly<LookupDocumentSchema>>();
  private initialized = false;
  private initPromise: Promise<void> | undefined;

  constructor(private readonly manifestProvider: RawLookupManifestProviderPort) {}

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this.performInitialize().finally(() => {
      this.initPromise = undefined;
    });
    return this.initPromise;
  }

  private async performInitialize(): Promise<void> {
    const rawManifest = (await this.manifestProvider.getRawManifest()) as
      | { documentTypes?: unknown }
      | undefined;
    const documentTypes = Array.isArray(rawManifest?.documentTypes)
      ? rawManifest.documentTypes
      : [];

    const nextSchemas = new Map<string, DeepReadonly<LookupDocumentSchema>>();

    for (const relPath of documentTypes) {
      if (typeof relPath !== 'string') {
        continue;
      }
      const rawDoc = (await this.manifestProvider.readParsedSchema(relPath)) as
        | RawDocumentTypeCandidate
        | undefined;
      if (typeof rawDoc?.key !== 'string' || !rawDoc.documentSchema) {
        continue;
      }
      const cleaned = Value.Clean(
        LookupDocumentSchemaSchema,
        structuredClone(rawDoc.documentSchema)
      );
      if (!Value.Check(LookupDocumentSchemaSchema, cleaned)) {
        continue;
      }
      nextSchemas.set(rawDoc.key, deepFreeze(cleaned as LookupDocumentSchema));
    }

    this.schemas.clear();
    for (const [key, schema] of nextSchemas) {
      this.schemas.set(key, schema);
    }
    this.initialized = true;
  }

  async getDocumentSchema(
    documentTypeKey: string
  ): Promise<DeepReadonly<LookupDocumentSchema> | undefined> {
    if (!this.initialized) {
      await this.initialize();
    }
    return this.schemas.get(documentTypeKey);
  }
}
