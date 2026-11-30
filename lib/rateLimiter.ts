// In-memory sliding window rate limiter
// Tracks timestamps per key (IP / user) with zero external dependencies
// Provides lightweight, non-blocking rate limiting for Next.js API routes

interface RateLimitOptions {
  windowMs?: number; // Time window in ms (default: 60,000 ms = 1 minute)
  max?: number;      // Maximum requests allowed in window (default: 30)
}

interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

const clientRequestLogs = new Map<string, number[]>();

// Periodically clean up stale client entries every 5 minutes to prevent memory leaks
let cleanupTimer: NodeJS.Timeout | null = null;
function scheduleCleanup() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of clientRequestLogs.entries()) {
      const recent = timestamps.filter((t) => now - t < 120000);
      if (recent.length === 0) {
        clientRequestLogs.delete(key);
      } else {
        clientRequestLogs.set(key, recent);
      }
    }
  }, 300000);
  if (cleanupTimer.unref) cleanupTimer.unref();
}

/**
 * Check whether a request from the given key is allowed under the rate limit.
 */
export function checkRateLimit(
  key: string,
  options: RateLimitOptions = {}
): RateLimitResult {
  scheduleCleanup();

  const windowMs = options.windowMs || 60000;
  const max = options.max || 30;
  const now = Date.now();

  const existing = clientRequestLogs.get(key) || [];
  const recent = existing.filter((timestamp) => now - timestamp < windowMs);

  if (recent.length >= max) {
    const oldest = recent[0];
    const resetMs = Math.max(0, windowMs - (now - oldest));
    return {
      allowed: false,
      remaining: 0,
      resetMs,
    };
  }

  recent.push(now);
  clientRequestLogs.set(key, recent);

  return {
    allowed: true,
    remaining: max - recent.length,
    resetMs: windowMs,
  };
}

/**
 * Extract client IP from common proxy headers (Vercel, Cloudflare, standard proxies)
 */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  return "127.0.0.1";
}
