import { describe, it, expect } from 'vitest';
import { CacheStore } from '../infrastructure/cache/cache-store';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import { createAppCacheWiring } from './cache.wiring';

describe('createAppCacheWiring', () => {
  it('memoizes CacheSession per original requestContext object identity', () => {
    const store = new CacheStore();
    const wiring = createAppCacheWiring({ store });

    const req1: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    const req2: WorkspaceExecutionContext = { principalKey: 'user:alice' };

    const session1a = wiring.getSession(req1);
    const session1b = wiring.getSession(req1);
    const session2 = wiring.getSession(req2);

    expect(session1a).toBe(session1b);
    expect(session1a).not.toBe(session2);
    expect(session1a.cacheMode).toBe('enabled');
    expect(wiring.store).toBe(store);
  });

  it('creates disabled pass-through CacheSession when principalKey is undefined', () => {
    const wiring = createAppCacheWiring();
    const req: WorkspaceExecutionContext = {};

    const session = wiring.getSession(req);
    expect(session.cacheMode).toBe('disabled');
  });

  it('sets bypassRead=true only when actionName is refresh or startOver', () => {
    const wiring = createAppCacheWiring();

    expect(wiring.getSession({ principalKey: 'user:alice' }).bypassRead).toBe(false);
    expect(
      wiring.getSession({ principalKey: 'user:alice', actionName: 'selectSpace' }).bypassRead
    ).toBe(false);
    expect(
      wiring.getSession({ principalKey: 'user:alice', actionName: 'refresh' }).bypassRead
    ).toBe(true);
    expect(
      wiring.getSession({ principalKey: 'user:alice', actionName: 'startOver' }).bypassRead
    ).toBe(true);
  });
});
