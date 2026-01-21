import { Injectable, Logger } from '@nestjs/common';

interface TokenBucket {
  tokens: number;
  lastRefillTime: number;
  retryAfter: number | null;
}

interface RateLimitConfig {
  maxTokens: number;
  refillRate: number; // tokens per second
  refillInterval: number; // ms between refills
}

const DEFAULT_CONFIG: RateLimitConfig = {
  maxTokens: 50, // Slack's tier 2 limit is ~20/min, we use 50 as buffer
  refillRate: 1, // 1 token per second
  refillInterval: 1000,
};

@Injectable()
export class SlackRateLimiterService {
  private readonly logger = new Logger(SlackRateLimiterService.name);
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly config: RateLimitConfig;

  constructor() {
    this.config = DEFAULT_CONFIG;
  }

  /**
   * Attempt to acquire a token for the given workspace
   * Returns true if request can proceed, false if rate limited
   */
  async acquire(workspaceId: string): Promise<boolean> {
    const bucket = this.getOrCreateBucket(workspaceId);

    // Check if we're in a Retry-After period
    if (bucket.retryAfter && Date.now() < bucket.retryAfter) {
      const waitTime = bucket.retryAfter - Date.now();
      this.logger.warn(
        `Rate limited for workspace ${workspaceId}, retry after ${waitTime}ms`,
      );
      return false;
    }

    // Clear retry-after if expired
    if (bucket.retryAfter && Date.now() >= bucket.retryAfter) {
      bucket.retryAfter = null;
    }

    // Refill tokens based on time elapsed
    this.refillBucket(bucket);

    // Check if we have tokens
    if (bucket.tokens < 1) {
      this.logger.debug(
        `No tokens available for workspace ${workspaceId}, tokens: ${bucket.tokens}`,
      );
      return false;
    }

    // Consume a token
    bucket.tokens -= 1;
    return true;
  }

  /**
   * Wait until a token is available (with timeout)
   */
  async acquireWithWait(
    workspaceId: string,
    maxWaitMs: number = 30000,
  ): Promise<boolean> {
    const startTime = Date.now();

    while (Date.now() - startTime < maxWaitMs) {
      if (await this.acquire(workspaceId)) {
        return true;
      }

      // Calculate wait time
      const bucket = this.buckets.get(workspaceId);
      let waitTime = this.config.refillInterval;

      if (bucket?.retryAfter) {
        waitTime = Math.min(bucket.retryAfter - Date.now(), maxWaitMs);
      }

      // Wait before retry
      await this.sleep(Math.min(waitTime, 1000));
    }

    this.logger.warn(
      `Timed out waiting for rate limit token for workspace ${workspaceId}`,
    );
    return false;
  }

  /**
   * Set Retry-After based on Slack's response header
   */
  setRetryAfter(workspaceId: string, retryAfterSeconds: number): void {
    const bucket = this.getOrCreateBucket(workspaceId);
    bucket.retryAfter = Date.now() + retryAfterSeconds * 1000;
    bucket.tokens = 0; // Drain tokens when rate limited

    this.logger.warn(
      `Workspace ${workspaceId} rate limited, retry after ${retryAfterSeconds}s`,
    );
  }

  /**
   * Get current bucket state (for monitoring)
   */
  getBucketState(workspaceId: string): {
    tokens: number;
    isRateLimited: boolean;
    retryAfterMs: number | null;
  } {
    const bucket = this.buckets.get(workspaceId);
    if (!bucket) {
      return {
        tokens: this.config.maxTokens,
        isRateLimited: false,
        retryAfterMs: null,
      };
    }

    this.refillBucket(bucket);

    return {
      tokens: bucket.tokens,
      isRateLimited: bucket.retryAfter ? Date.now() < bucket.retryAfter : false,
      retryAfterMs: bucket.retryAfter ? bucket.retryAfter - Date.now() : null,
    };
  }

  /**
   * Clear rate limit state for a workspace (e.g., on reconnect)
   */
  clearWorkspace(workspaceId: string): void {
    this.buckets.delete(workspaceId);
  }

  private getOrCreateBucket(workspaceId: string): TokenBucket {
    let bucket = this.buckets.get(workspaceId);

    if (!bucket) {
      bucket = {
        tokens: this.config.maxTokens,
        lastRefillTime: Date.now(),
        retryAfter: null,
      };
      this.buckets.set(workspaceId, bucket);
    }

    return bucket;
  }

  private refillBucket(bucket: TokenBucket): void {
    const now = Date.now();
    const timePassed = now - bucket.lastRefillTime;
    const tokensToAdd = Math.floor(
      (timePassed / 1000) * this.config.refillRate,
    );

    if (tokensToAdd > 0) {
      bucket.tokens = Math.min(
        bucket.tokens + tokensToAdd,
        this.config.maxTokens,
      );
      bucket.lastRefillTime = now;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
