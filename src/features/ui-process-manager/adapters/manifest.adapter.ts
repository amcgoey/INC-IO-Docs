import type { UiProcessManifestPort, RawManifestProviderPort } from '../ports';
import { deepFreeze, type DeepReadonly } from '../../../infrastructure/validation/json-schema';
import {
  ensureEvaluationOrder,
  type SchemaOrKeys,
} from '../../../infrastructure/validation/json-logic-graph';

interface RawDocDef {
  key: string;
  name?: string | undefined;
  displayName?: string | undefined;
  documentSchema?: unknown;
  documentUiSchema?: unknown;
  allowEmptySourceFiles?: boolean | undefined;
  maxSourceFiles?: number | undefined;
}

interface DocumentTypeSummary {
  key: string;
  name?: string | undefined;
  displayName?: string | undefined;
}

interface DocumentTypeSchemasResult {
  docSchema?: unknown;
  uiSchema?: unknown;
  allowEmptySourceFiles?: boolean | undefined;
  maxSourceFiles?: number | undefined;
}

export class ManifestAdapter implements UiProcessManifestPort {
  private static readonly EMPTY_SCHEMAS: DeepReadonly<DocumentTypeSchemasResult> = deepFreeze({});

  private initialized = false;
  private initPromise: Promise<void> | undefined;
  private cachedDocTypes: DeepReadonly<DocumentTypeSummary[]> = deepFreeze([]);
  private cachedSchemasByKey = new Map<string, DeepReadonly<DocumentTypeSchemasResult>>();

  constructor(private readonly manifestProvider: RawManifestProviderPort) {}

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

  private async hydrate(): Promise<void> {
    const defs = await this.loadAllRawDocDefs();

    const nextDocTypes: DocumentTypeSummary[] = [];
    const nextSchemasByKey = new Map<string, DeepReadonly<DocumentTypeSchemasResult>>();

    for (const def of defs) {
      nextDocTypes.push({
        key: def.key,
        ...(def.name ? { name: def.name } : {}),
        ...(def.displayName ? { displayName: def.displayName } : {}),
      });

      const uiSchema =
        def.documentUiSchema !== undefined
          ? ensureEvaluationOrder(
              def.documentUiSchema as {
                readonly layout?: readonly string[];
                readonly fields?: Readonly<Record<string, unknown>>;
                readonly evaluationOrder?: readonly string[];
              },
              def.documentSchema as SchemaOrKeys | undefined
            )
          : undefined;

      nextSchemasByKey.set(
        def.key,
        deepFreeze({
          docSchema: def.documentSchema,
          uiSchema,
          ...(def.allowEmptySourceFiles !== undefined
            ? { allowEmptySourceFiles: def.allowEmptySourceFiles }
            : {}),
          ...(def.maxSourceFiles !== undefined ? { maxSourceFiles: def.maxSourceFiles } : {}),
        })
      );
    }

    this.cachedDocTypes = deepFreeze(nextDocTypes);
    this.cachedSchemasByKey = nextSchemasByKey;
    this.initialized = true;
  }

  private async loadAllRawDocDefs(): Promise<RawDocDef[]> {
    const raw = (await this.manifestProvider.getRawManifest()) as
      | {
          documentTypes?:
            | string[]
            | Record<
                string,
                {
                  name?: string;
                  displayName?: string;
                  documentSchema?: unknown;
                  documentUiSchema?: unknown;
                  allowEmptySourceFiles?: boolean;
                  maxSourceFiles?: number;
                }
              >;
        }
      | undefined;

    if (!raw?.documentTypes) {
      return [];
    }

    const result: RawDocDef[] = [];

    if (Array.isArray(raw.documentTypes)) {
      for (const relPath of raw.documentTypes) {
        let parsed:
          | {
              key?: string;
              name?: string;
              displayName?: string;
              documentSchema?: unknown;
              documentUiSchema?: unknown;
              allowEmptySourceFiles?: boolean;
              maxSourceFiles?: number;
            }
          | undefined;
        try {
          parsed = (await this.manifestProvider.readParsedSchema(relPath)) as typeof parsed;
        } catch {
          // ignore unreadable/invalid schemas
          continue;
        }
        if (parsed?.key) {
          result.push({
            key: parsed.key,
            name: parsed.name,
            displayName: parsed.displayName,
            documentSchema: parsed.documentSchema,
            documentUiSchema: parsed.documentUiSchema,
            ...(parsed.allowEmptySourceFiles !== undefined
              ? { allowEmptySourceFiles: parsed.allowEmptySourceFiles }
              : {}),
            ...(typeof parsed.maxSourceFiles === 'number'
              ? { maxSourceFiles: parsed.maxSourceFiles }
              : {}),
          });
        }
      }
    } else if (typeof raw.documentTypes === 'object') {
      for (const [key, def] of Object.entries(raw.documentTypes)) {
        result.push({
          key,
          name: def?.name,
          displayName: def?.displayName,
          documentSchema: def?.documentSchema,
          documentUiSchema: def?.documentUiSchema,
          ...(def?.allowEmptySourceFiles !== undefined
            ? { allowEmptySourceFiles: def.allowEmptySourceFiles }
            : {}),
          ...(typeof def?.maxSourceFiles === 'number'
            ? { maxSourceFiles: def.maxSourceFiles }
            : {}),
        });
      }
    }

    return result;
  }

  async resolveDocumentTypeKey(nameOrKey: string): Promise<string | undefined> {
    const all = await this.getAllDocumentTypes();
    const found = all.find(
      (d) => d.key === nameOrKey || d.name === nameOrKey || d.displayName === nameOrKey
    );
    return found?.key ?? nameOrKey;
  }

  async getAllDocumentTypes(): Promise<DeepReadonly<DocumentTypeSummary[]>> {
    await this.initialize();
    return this.cachedDocTypes;
  }

  async getDocumentTypeSchemas(
    documentTypeKey: string
  ): Promise<DeepReadonly<DocumentTypeSchemasResult>> {
    if (!documentTypeKey) {
      return ManifestAdapter.EMPTY_SCHEMAS;
    }

    await this.initialize();
    return this.cachedSchemasByKey.get(documentTypeKey) ?? ManifestAdapter.EMPTY_SCHEMAS;
  }
}
