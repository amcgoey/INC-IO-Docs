import type { CacheMode } from './cache-session';

export type CacheOperationOutcome =
  | 'hit'
  | 'miss'
  | 'bypass'
  | 'coalesced'
  | 'error'
  | 'oversized'
  | 'negative';

export interface CacheNamespaceStats {
  hits: number;
  misses: number;
  bypasses: number;
  coalesced: number;
  errors: number;
  loaderMs: number;
}

export interface CacheTelemetryStoreStats {
  entries: number;
  bytes: number;
  evictionsDelta: number;
}

export interface CacheTurnSummaryInput {
  traceHeader?: string | undefined;
  endpoint: string;
  actionName?: string | undefined;
  turnDurationMs: number;
  cacheMode: CacheMode;
  namespaces: Record<string, CacheNamespaceStats>;
  invalidatedTagPrefixes: readonly string[];
  invalidatedTagsCount: number;
  store: CacheTelemetryStoreStats;
}

export interface CacheInvalidationLogInput {
  traceHeader?: string | undefined;
  source: string;
  invalidatedTagPrefixes: readonly string[];
  invalidatedTagsCount: number;
  evictedEntries: number;
  store: CacheTelemetryStoreStats;
}

export interface CacheOperationLogInput {
  namespace: string;
  outcome: CacheOperationOutcome;
  loaderMs: number;
  entryBytes: number;
}

export interface CacheTurnSummaryLogEntry {
  severity: 'INFO';
  event: 'cache_turn_summary';
  'logging.googleapis.com/trace'?: string;
  endpoint: string;
  actionName: string | null;
  turnDurationMs: number;
  cacheMode: CacheMode;
  namespaces: Record<string, CacheNamespaceStats>;
  invalidatedTagPrefixes: string[];
  invalidatedTagsCount: number;
  store: CacheTelemetryStoreStats;
}

export interface CacheInvalidationLogEntry {
  severity: 'INFO';
  event: 'cache_invalidation';
  'logging.googleapis.com/trace'?: string;
  source: string;
  invalidatedTagPrefixes: string[];
  invalidatedTagsCount: number;
  evictedEntries: number;
  store: CacheTelemetryStoreStats;
}

export interface CacheOperationLogEntry {
  severity: 'DEBUG';
  event: 'cache_operation';
  namespace: string;
  outcome: CacheOperationOutcome;
  loaderMs: number;
  entryBytes: number;
}

export type CacheTelemetryLogEntry =
  | CacheTurnSummaryLogEntry
  | CacheInvalidationLogEntry
  | CacheOperationLogEntry;

export interface CacheTelemetryLoggerPort {
  logTurnSummary(input: CacheTurnSummaryInput): void;
  logInvalidation(input: CacheInvalidationLogInput): void;
  logOperation(input: CacheOperationLogInput): void;
}

export interface CacheTelemetryLoggerOptions {
  enabled?: boolean | undefined;
  sink?: ((entry: CacheTelemetryLogEntry) => void) | undefined;
  projectId?: string | undefined;
}

const REDACTED = '[REDACTED]';
const BEARER_TOKEN_PATTERN = /\bBearer\s+\S+/gi;
const OAUTH_TOKEN_PATTERN = /\bya29\.[A-Za-z0-9._-]+/g;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PRINCIPAL_OR_SUB_PATTERN = /\b(?:user|dev|sha256|sub):[^\s:]+/gi;
const FILE_NAME_PATTERN =
  /\b[^\s/:]+\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|png|jpe?g|gif|zip|eml|msg)\b/gi;

function sanitizeTelemetryString(value: string): string {
  return value
    .replace(BEARER_TOKEN_PATTERN, REDACTED)
    .replace(OAUTH_TOKEN_PATTERN, REDACTED)
    .replace(JWT_PATTERN, REDACTED)
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(PRINCIPAL_OR_SUB_PATTERN, REDACTED)
    .replace(FILE_NAME_PATTERN, REDACTED);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sanitizeNamespace(rawNamespace: string): string {
  const trimmed = rawNamespace.trim();
  if (!trimmed) {
    return 'unknown';
  }
  if (/^(?:user|dev|sha256|sub):/i.test(trimmed) || /^Bearer\s+/i.test(trimmed)) {
    return REDACTED;
  }

  const colonIndex = trimmed.indexOf(':');
  const firstSegment = colonIndex >= 0 ? trimmed.slice(0, colonIndex) : trimmed;
  if (firstSegment.includes('%3A') || firstSegment.includes('%3a')) {
    const decoded = safeDecode(firstSegment);
    const decodedScrubbed = sanitizeTelemetryString(decoded);
    return decodedScrubbed.includes(REDACTED) ? REDACTED : decodedScrubbed;
  }

  if (colonIndex >= 0) {
    const rest = trimmed.slice(colonIndex + 1);
    const secondColon = rest.indexOf(':');
    const twoSegments = secondColon >= 0 ? `${firstSegment}:${rest.slice(0, secondColon)}` : trimmed;
    const sanitized = sanitizeTelemetryString(twoSegments);
    return sanitized.includes(REDACTED) ? REDACTED : sanitized;
  }

  const scrubbed = sanitizeTelemetryString(trimmed);
  return scrubbed.includes(REDACTED) ? REDACTED : scrubbed;
}

export function extractTagPrefix(rawTag: string): string {
  const trimmed = rawTag.trim();
  if (!trimmed || /^(?:user|dev|sha256|sub):/i.test(trimmed)) {
    return `${REDACTED}:`;
  }
  const colonIndex = trimmed.indexOf(':');
  if (colonIndex < 0) {
    return REDACTED;
  }
  const prefix = `${trimmed.slice(0, colonIndex + 1)}`;
  const sanitized = sanitizeTelemetryString(prefix);
  return sanitized.includes(REDACTED) ? `${REDACTED}:` : sanitized;
}

function sanitizeTagPrefixes(tagsOrPrefixes: readonly string[]): string[] {
  const set = new Set<string>();
  for (const raw of tagsOrPrefixes) {
    set.add(extractTagPrefix(raw));
  }
  return Array.from(set);
}

function sanitizeEndpoint(rawEndpoint: string): string {
  const withoutQuery = rawEndpoint.split('?')[0] ?? rawEndpoint;
  return sanitizeTelemetryString(withoutQuery);
}

function sanitizeActionName(rawActionName: string | undefined): string | null {
  if (rawActionName === undefined) {
    return null;
  }
  const trimmed = rawActionName.trim();
  if (!trimmed) {
    return null;
  }
  if (/^(?:user|dev|sha256|sub):/i.test(trimmed) || trimmed.includes(':') || trimmed.includes('%3A')) {
    return REDACTED;
  }
  const scrubbed = sanitizeTelemetryString(trimmed);
  return scrubbed.includes(REDACTED) ? REDACTED : scrubbed;
}

function sanitizeNamespaces(
  namespaces: Record<string, CacheNamespaceStats>
): Record<string, CacheNamespaceStats> {
  const result: Record<string, CacheNamespaceStats> = {};
  for (const [rawKey, stats] of Object.entries(namespaces)) {
    const key = sanitizeNamespace(rawKey);
    const existing = result[key];
    if (existing) {
      existing.hits += stats.hits;
      existing.misses += stats.misses;
      existing.bypasses += stats.bypasses;
      existing.coalesced += stats.coalesced;
      existing.errors += stats.errors;
      existing.loaderMs = Math.round((existing.loaderMs + stats.loaderMs) * 100) / 100;
    } else {
      result[key] = {
        hits: stats.hits,
        misses: stats.misses,
        bypasses: stats.bypasses,
        coalesced: stats.coalesced,
        errors: stats.errors,
        loaderMs: stats.loaderMs,
      };
    }
  }
  return result;
}

function formatCloudTrace(
  traceHeader: string | undefined,
  explicitProjectId: string | undefined
): string | undefined {
  if (!traceHeader) {
    return undefined;
  }
  const traceId = traceHeader.split('/')[0]?.split(';')[0]?.trim();
  if (!traceId) {
    return undefined;
  }
  if (sanitizeTelemetryString(traceId) !== traceId) {
    return undefined;
  }
  const projectId = (explicitProjectId ?? process.env.GOOGLE_CLOUD_PROJECT)?.trim();
  if (projectId) {
    return `projects/${projectId}/traces/${traceId}`;
  }
  return traceId;
}

function isTestEnvironment(): boolean {
  return (
    process.env.NODE_ENV === 'test' ||
    process.env.VITEST === 'true' ||
    process.env.VITEST_WORKER_ID !== undefined
  );
}

/**
 * Structured, zero-PII Cloud Logging telemetry emitter for the Live API Cache.
 * Defaults to single-line JSON on stdout when logging is enabled and no-ops in tests
 * unless a spy sink is injected.
 */
export class CacheTelemetryLogger implements CacheTelemetryLoggerPort {
  private readonly enabled: boolean;
  private readonly sink?: ((entry: CacheTelemetryLogEntry) => void) | undefined;
  private readonly projectId?: string | undefined;

  constructor(options?: CacheTelemetryLoggerOptions) {
    this.sink = options?.sink;
    this.projectId = options?.projectId;
    if (options?.sink) {
      this.enabled = options.enabled ?? true;
    } else if (options?.enabled !== undefined) {
      this.enabled = options.enabled;
    } else {
      this.enabled = !isTestEnvironment();
    }
  }

  private emit(entry: CacheTelemetryLogEntry): void {
    if (!this.enabled) {
      return;
    }
    if (this.sink) {
      this.sink(entry);
      return;
    }
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  }

  logTurnSummary(input: CacheTurnSummaryInput): void {
    if (!this.enabled) {
      return;
    }
    const trace = formatCloudTrace(input.traceHeader, this.projectId);
    const entry: CacheTurnSummaryLogEntry = {
      severity: 'INFO',
      event: 'cache_turn_summary',
      ...(trace !== undefined ? { 'logging.googleapis.com/trace': trace } : {}),
      endpoint: sanitizeEndpoint(input.endpoint),
      actionName: sanitizeActionName(input.actionName),
      turnDurationMs: input.turnDurationMs,
      cacheMode: input.cacheMode,
      namespaces: sanitizeNamespaces(input.namespaces),
      invalidatedTagPrefixes: sanitizeTagPrefixes(input.invalidatedTagPrefixes),
      invalidatedTagsCount: input.invalidatedTagsCount,
      store: {
        entries: input.store.entries,
        bytes: input.store.bytes,
        evictionsDelta: input.store.evictionsDelta,
      },
    };
    this.emit(entry);
  }

  logInvalidation(input: CacheInvalidationLogInput): void {
    if (!this.enabled) {
      return;
    }
    const trace = formatCloudTrace(input.traceHeader, this.projectId);
    const entry: CacheInvalidationLogEntry = {
      severity: 'INFO',
      event: 'cache_invalidation',
      ...(trace !== undefined ? { 'logging.googleapis.com/trace': trace } : {}),
      source: sanitizeTelemetryString(input.source),
      invalidatedTagPrefixes: sanitizeTagPrefixes(input.invalidatedTagPrefixes),
      invalidatedTagsCount: input.invalidatedTagsCount,
      evictedEntries: input.evictedEntries,
      store: {
        entries: input.store.entries,
        bytes: input.store.bytes,
        evictionsDelta: input.store.evictionsDelta,
      },
    };
    this.emit(entry);
  }

  logOperation(input: CacheOperationLogInput): void {
    if (!this.enabled || process.env.CACHE_DEBUG_LOGS !== 'true') {
      return;
    }
    const entry: CacheOperationLogEntry = {
      severity: 'DEBUG',
      event: 'cache_operation',
      namespace: sanitizeNamespace(input.namespace),
      outcome: input.outcome,
      loaderMs: input.loaderMs,
      entryBytes: input.entryBytes,
    };
    this.emit(entry);
  }
}
