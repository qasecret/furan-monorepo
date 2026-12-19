import type { RedisLike } from "./user-auth-cache.js";

/**
 * Optional cache for the set of project ids a user has a grant on, direct or
 * through a group (`listProjectGrants`). The storage proxy
 * (`GET /api/v1/storage/:key`) authorizes every image fetch against this set,
 * and the diff viewer fetches many images per page — without a cache each fetch
 * re-runs the identical grants lookup. The set is stable per user between grant
 * changes, so a short TTL eliminates the N round-trips. It holds ids only: the
 * proxy needs read access, which every role gives.
 *
 * Absent (tests, or a deploy without it wired) → callers fall through to a
 * direct DB read, so behavior is unchanged. A change to one user's direct
 * grants clears that user's entry (`del`, best-effort). Anything else, such as
 * a missed `del`, self-heals within the TTL: that is how long someone can still
 * be served images of a project they just lost, so keep it short.
 */
export interface MemberProjectsCache {
  get(userId: string): Promise<string[] | null>;
  set(userId: string, projectIds: string[]): Promise<void>;
  del(userId: string): Promise<void>;
}

const cacheKey = (userId: string) => `auth:member-projects:${userId}`;

/**
 * Redis-backed {@link MemberProjectsCache}. All ops are best-effort: a get/set
 * failure is swallowed and treated as a cache miss (the request proceeds via
 * the DB), so a Redis blip never fails authorization.
 */
export function createRedisMemberProjectsCache(
  redis: RedisLike,
  ttlSec = 30,
): MemberProjectsCache {
  return {
    async get(userId) {
      try {
        const raw = await redis.get(cacheKey(userId));
        if (!raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed)
          ? parsed.filter((v): v is string => typeof v === "string")
          : null;
      } catch {
        return null; // treat any cache error as a miss
      }
    },
    async set(userId, projectIds) {
      try {
        await redis.set(
          cacheKey(userId),
          JSON.stringify(projectIds),
          "EX",
          ttlSec,
        );
      } catch {
        // best-effort — a failed write just means the next read hits the DB
      }
    },
    async del(userId) {
      try {
        await redis.del(cacheKey(userId));
      } catch {
        // best-effort — a missed invalidation self-heals at TTL
      }
    },
  };
}
