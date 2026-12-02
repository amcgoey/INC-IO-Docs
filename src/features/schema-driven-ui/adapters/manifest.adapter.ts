import type { TSchema, Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { deepFreeze, type DeepReadonly } from '../../../infrastructure/validation/json-schema';
import type { UiManifestPort, DocumentTypeDisplayNameResolverPort } from '../ports';
import { AbstractDataSchema } from '../ports';
import { UiSchema } from '../domain';

export interface RawManifestProviderPort {
  getRawManifest(): Promise<unknown>;
  readParsedSchema(relPath: string): Promise<unknown>;
}

export type EvaluationOrderEnsurer = (
  uiSchema: UiSchema,
  documentSchema?: DeepReadonly<AbstractDataSchema>
) => UiSchema;

export type RawDocumentTypeSchema = {
  key?: string;
  name?: string;
  displayName?: string;
  documentSchema?: unknown;
  documentUiSchema?: unknown;
};

export class ManifestUiAdapter implements UiManifestPort, DocumentTypeDisplayNameResolverPort {
  private initialized = false;
  private initPromise: Promise<void> | undefined;
  private uiSchemaCache = new Map<string, DeepReadonly<UiSchema>>();
  private docSchemaCache = new Map<string, DeepReadonly<AbstractDataSchema>>();
  private displayNameCache = new Map<string, string>();

  constructor(
    private readonly manifestProvider: RawManifestProviderPort,
    private readonly evaluationOrderEnsurer?: EvaluationOrderEnsurer
  ) {}

  private cleanAndCheck<T extends TSchema>(rawData: unknown, schema: T): Static<T> | undefined {
    if (!rawData) {
      return undefined;
    }
    const cleaned = Value.Clean(schema, structuredClone(rawData));
    if (!Value.Check(schema, cleaned)) {
      return undefined;
    }
    return cleaned as Static<T>;
  }

  private async hydrate(): Promise<void> {
    const rawManifest = (await this.manifestProvider.getRawManifest()) as
      | { documentTypes?: string[] }
      | undefined;
    const documentTypes = rawManifest?.documentTypes ?? [];

    const stagedUiSchemas = new Map<string, DeepReadonly<UiSchema>>();
    const stagedDocSchemas = new Map<string, DeepReadonly<AbstractDataSchema>>();
    const stagedDisplayNames = new Map<string, string>();
    const seenKeys = new Set<string>();

    for (const relPath of documentTypes) {
      const rawDoc = (await this.manifestProvider.readParsedSchema(relPath)) as
        | RawDocumentTypeSchema
        | undefined;
      if (!rawDoc || rawDoc.key === undefined || seenKeys.has(rawDoc.key)) {
        continue;
      }
      seenKeys.add(rawDoc.key);

      const displayName = rawDoc.name ?? rawDoc.displayName ?? rawDoc.key;
      stagedDisplayNames.set(rawDoc.key, displayName);

      const docSchema = this.cleanAndCheck(rawDoc.documentSchema, AbstractDataSchema);
      const frozenDocSchema = docSchema !== undefined ? deepFreeze(docSchema) : undefined;
      if (frozenDocSchema !== undefined) {
        stagedDocSchemas.set(rawDoc.key, frozenDocSchema);
      }

      let uiSchema = this.cleanAndCheck(rawDoc.documentUiSchema, UiSchema);
      if (uiSchema !== undefined) {
        if (this.evaluationOrderEnsurer) {
          uiSchema = this.evaluationOrderEnsurer(uiSchema, frozenDocSchema);
        }
        stagedUiSchemas.set(rawDoc.key, deepFreeze(uiSchema));
      }
    }

    this.uiSchemaCache = stagedUiSchemas;
    this.docSchemaCache = stagedDocSchemas;
    this.displayNameCache = stagedDisplayNames;
    this.initialized = true;
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (!this.initPromise) {
      this.initPromise = this.hydrate().catch((err) => {
        this.initPromise = undefined;
        throw err;
      });
    }
    await this.initPromise;
  }

  async getUiSchema(documentTypeKey: string): Promise<DeepReadonly<UiSchema> | undefined> {
    if (!this.initialized) {
      await this.initialize();
    }
    return this.uiSchemaCache.get(documentTypeKey);
  }

  async getDocumentSchema(
    documentTypeKey: string
  ): Promise<DeepReadonly<AbstractDataSchema> | undefined> {
    if (!this.initialized) {
      await this.initialize();
    }
    return this.docSchemaCache.get(documentTypeKey);
  }

  async getDisplayName(documentTypeKey: string): Promise<string | undefined> {
    if (!this.initialized) {
      await this.initialize();
    }
    return this.displayNameCache.get(documentTypeKey);
  }
}
