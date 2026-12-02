export type CacheKeyPart = string | number | boolean;

/**
 * Builds a collision-safe canonical cache key by URI-encoding the namespace and each part
 * and joining them with `:`.
 */
export function buildCacheKey(namespace: string, parts: readonly CacheKeyPart[]): string {
  const segments = [namespace, ...parts].map((segment) => encodeURIComponent(String(segment)));
  return segments.join(':');
}
