import { CacheStore } from '../infrastructure/cache/cache-store';
import { CacheSession } from '../infrastructure/cache/cache-session';
import {
  CacheTelemetryLogger,
  type CacheTelemetryLoggerPort,
} from '../infrastructure/cache/cache-telemetry';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';

export interface AppCacheWiringOptions {
  store?: CacheStore | undefined;
  enabled?: boolean | undefined;
  telemetryLogger?: CacheTelemetryLoggerPort | undefined;
  loggingEnabled?: boolean | undefined;
}

export interface AppCacheWiring {
  store: CacheStore;
  telemetryLogger: CacheTelemetryLoggerPort;
  getSession: (requestContext: WorkspaceExecutionContext) => CacheSession;
}

/**
 * Instantiates the process-wide Live API Cache store, telemetry logger, and a
 * WeakMap-backed per-request CacheSession resolver keyed strictly on the original requestContext.
 */
export function createAppCacheWiring(options?: AppCacheWiringOptions): AppCacheWiring {
  const store = options?.store ?? new CacheStore();
  const telemetryLogger =
    options?.telemetryLogger ?? new CacheTelemetryLogger({ enabled: options?.loggingEnabled });
  const sessions = new WeakMap<WorkspaceExecutionContext, CacheSession>();

  const getSession = (requestContext: WorkspaceExecutionContext): CacheSession => {
    const existing = sessions.get(requestContext);
    if (existing) {
      return existing;
    }
    const bypassRead =
      requestContext.actionName === 'refresh' || requestContext.actionName === 'startOver';
    const session = new CacheSession({
      store,
      principalKey: requestContext.principalKey,
      enabled: options?.enabled,
      bypassRead,
      telemetryLogger,
    });
    sessions.set(requestContext, session);
    return session;
  };

  return {
    store,
    telemetryLogger,
    getSession,
  };
}
