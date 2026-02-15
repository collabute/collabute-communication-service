import { Logger } from '@nestjs/common';

export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  backoffMultiplier: number;
}

export interface SlackApiError extends Error {
  code?: string;
  data?: {
    error?: string;
    retry_after?: number;
  };
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  backoffMultiplier: 2,
};

// Errors that are worth retrying
const RETRYABLE_ERRORS = new Set([
  'rate_limited',
  'service_unavailable',
  'internal_error',
  'request_timeout',
  'fatal_error',
]);

// Errors that should not be retried
const NON_RETRYABLE_ERRORS = new Set([
  'invalid_auth',
  'token_revoked',
  'account_inactive',
  'channel_not_found',
  'user_not_found',
  'not_in_channel',
  'is_archived',
  'missing_scope',
  'not_authed',
]);

export function isRetryableError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const slackError = error as SlackApiError;
  const errorCode = slackError.data?.error ?? slackError.code;

  if (!errorCode) {
    // Network errors are retryable
    return (
      error.message.includes('ECONNRESET') ||
      error.message.includes('ETIMEDOUT') ||
      error.message.includes('ENOTFOUND') ||
      error.message.includes('socket hang up')
    );
  }

  if (NON_RETRYABLE_ERRORS.has(errorCode)) {
    return false;
  }

  return RETRYABLE_ERRORS.has(errorCode);
}

export function getRetryAfter(error: unknown): number | null {
  if (!(error instanceof Error)) {
    return null;
  }

  const slackError = error as SlackApiError;

  // Check for rate_limited error with retry_after
  if (
    slackError.data?.error === 'rate_limited' &&
    slackError.data.retry_after
  ) {
    return slackError.data.retry_after;
  }

  return null;
}

export function calculateBackoff(
  attempt: number,
  config: RetryConfig = DEFAULT_RETRY_CONFIG,
): number {
  // Exponential backoff with jitter
  const exponentialDelay =
    config.baseDelayMs * Math.pow(config.backoffMultiplier, attempt - 1);
  const jitter = Math.random() * 0.3 * exponentialDelay; // 0-30% jitter
  const delay = Math.min(exponentialDelay + jitter, config.maxDelayMs);

  return Math.floor(delay);
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: {
    logger?: Logger;
    config?: Partial<RetryConfig>;
    operationName?: string;
    onRetryAfter?: (seconds: number) => void;
  } = {},
): Promise<T> {
  const config = { ...DEFAULT_RETRY_CONFIG, ...options.config };
  const logger = options.logger ?? new Logger('SlackRetry');
  const operationName = options.operationName ?? 'Slack API call';

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      // Check if we should retry
      if (!isRetryableError(error)) {
        logger.debug(
          `${operationName} failed with non-retryable error: ${lastError.message}`,
        );
        throw lastError;
      }

      // Check if this is the last attempt
      if (attempt === config.maxAttempts) {
        logger.warn(
          `${operationName} failed after ${config.maxAttempts} attempts: ${lastError.message}`,
        );
        throw lastError;
      }

      // Check for Retry-After header
      const retryAfter = getRetryAfter(error);
      let delayMs: number;

      if (retryAfter) {
        delayMs = retryAfter * 1000;
        options.onRetryAfter?.(retryAfter);
        logger.warn(
          `${operationName} rate limited, retry after ${retryAfter}s (attempt ${attempt}/${config.maxAttempts})`,
        );
      } else {
        delayMs = calculateBackoff(attempt, config);
        logger.debug(
          `${operationName} failed, retrying in ${delayMs}ms (attempt ${attempt}/${config.maxAttempts}): ${lastError.message}`,
        );
      }

      // Wait before retry
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  // Should never reach here, but TypeScript needs it
  throw lastError ?? new Error(`${operationName} failed`);
}

export { DEFAULT_RETRY_CONFIG };
