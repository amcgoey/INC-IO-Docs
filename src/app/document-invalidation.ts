import type { CacheStore } from '../infrastructure/cache/cache-store';
import type { CacheSession } from '../infrastructure/cache/cache-session';
import type { CacheTelemetryLoggerPort } from '../infrastructure/cache/cache-telemetry';
import type {
  ActivityDispatcherPort,
  DocumentServicePort,
  ProcessDocumentResult,
} from '../features/document/ports';

export interface DocumentInvalidationOptions {
  cacheStore: CacheStore;
  session?: CacheSession | undefined;
  telemetryLogger?: CacheTelemetryLoggerPort | undefined;
  logSource?: string | undefined;
  getDispatchCount?: (() => number) | undefined;
}

export interface TrackedActivityDispatcher {
  dispatcher: ActivityDispatcherPort;
  getDispatchCount: () => number;
}

function addNonEmptyStringTag(tags: Set<string>, prefix: string, value: unknown): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      tags.add(`${prefix}${trimmed}`);
    }
  }
}

function collectSpaceTags(tags: Set<string>, space: unknown): void {
  if (typeof space !== 'object' || space === null) {
    return;
  }
  const record = space as Record<string, unknown>;
  addNonEmptyStringTag(tags, 'space-type:', record.typeId);
  addNonEmptyStringTag(tags, 'space:', record.abstractStorageId);
  addNonEmptyStringTag(tags, 'space:', record.id);
}

function collectFileIdTags(tags: Set<string>, items: unknown): void {
  if (!Array.isArray(items)) {
    return;
  }
  for (const item of items) {
    if (typeof item === 'object' && item !== null) {
      addNonEmptyStringTag(tags, 'file:', (item as Record<string, unknown>).id);
    }
  }
}

function extractDocumentMutationTags(
  payload: unknown,
  result?: ProcessDocumentResult
): string[] {
  const tags = new Set<string>();

  if (typeof payload === 'object' && payload !== null) {
    const inputRecord = payload as Record<string, unknown>;
    collectSpaceTags(tags, inputRecord.space);
    collectFileIdTags(tags, inputRecord.sourceFiles);
  }

  if (result) {
    collectSpaceTags(tags, result.data?.space);
    collectFileIdTags(tags, result.data?.sourceFiles);
    collectFileIdTags(tags, result.files);
    if (Array.isArray(result.stepResults)) {
      for (const step of result.stepResults) {
        collectFileIdTags(tags, step.output?.files);
      }
    }
  }

  return Array.from(tags);
}

function isMutatingWorkflowExecution(result: ProcessDocumentResult): boolean {
  return (
    result.workflowName !== undefined ||
    (result.stepResults?.length ?? 0) > 0 ||
    (result.files?.length ?? 0) > 0 ||
    result.success
  );
}

function applyInvalidation(tags: readonly string[], options: DocumentInvalidationOptions): void {
  if (tags.length === 0) {
    return;
  }

  const evictedEntries = options.session
    ? options.session.invalidateByTags(tags)
    : options.cacheStore.invalidateByTags(tags);

  if (options.logSource && options.telemetryLogger) {
    const storeStats = options.cacheStore.getStats();
    options.telemetryLogger.logInvalidation({
      source: options.logSource,
      invalidatedTagPrefixes: tags,
      invalidatedTagsCount: tags.length,
      evictedEntries,
      store: {
        entries: storeStats.entries,
        bytes: storeStats.bytes,
        evictionsDelta: storeStats.evictionsDelta,
      },
    });
  }
}

/**
 * Wraps an ActivityDispatcherPort to count dispatch invocations so mutation
 * invalidation can distinguish post-dispatch throws from pre-dispatch failures.
 */
export function trackActivityDispatches(
  dispatcher: ActivityDispatcherPort
): TrackedActivityDispatcher {
  let dispatchCount = 0;
  return {
    dispatcher: {
      dispatch: (activity, context) => {
        dispatchCount += 1;
        return dispatcher.dispatch(activity, context);
      },
    },
    getDispatchCount: () => dispatchCount,
  };
}

/**
 * Wraps a DocumentServicePort's processDocument() method to invalidate affected
 * Drive Live API Cache tags instance-wide on mutating workflows and post-dispatch throws.
 */
export function wrapDocumentServiceWithInvalidation<T extends DocumentServicePort>(
  service: T,
  options: DocumentInvalidationOptions
): T {
  const wrappedProcessDocument: DocumentServicePort['processDocument'] = async (
    payload,
    eventName
  ) => {
    const dispatchCountBefore = options.getDispatchCount ? options.getDispatchCount() : undefined;
    try {
      const result = await service.processDocument(payload, eventName);
      if (isMutatingWorkflowExecution(result)) {
        applyInvalidation(extractDocumentMutationTags(payload, result), options);
      }
      return result;
    } catch (error) {
      const didDispatch =
        dispatchCountBefore === undefined ||
        (options.getDispatchCount !== undefined &&
          options.getDispatchCount() > dispatchCountBefore);
      if (didDispatch) {
        applyInvalidation(extractDocumentMutationTags(payload), options);
      }
      throw error;
    }
  };

  return new Proxy(service, {
    get(target, prop, receiver) {
      if (prop === 'processDocument') {
        return wrappedProcessDocument;
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
