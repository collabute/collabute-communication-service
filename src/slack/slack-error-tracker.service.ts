import { Injectable, Logger } from '@nestjs/common';

export type SlackErrorCategory =
  | 'rate_limit'
  | 'auth'
  | 'permission'
  | 'not_found'
  | 'network'
  | 'internal'
  | 'unknown';

export interface SlackErrorEvent {
  timestamp: Date;
  workspaceId: string;
  operation: string;
  errorCode: string;
  category: SlackErrorCategory;
  message: string;
  retryable: boolean;
  metadata?: Record<string, unknown>;
}

interface ErrorMetrics {
  totalErrors: number;
  errorsByCategory: Record<SlackErrorCategory, number>;
  lastError: SlackErrorEvent | null;
  windowStartTime: number;
}

const ERROR_WINDOW_MS = 5 * 60 * 1000; // 5 minute sliding window

// Error code mappings
const ERROR_CATEGORIES: Record<string, SlackErrorCategory> = {
  // Rate limit errors
  rate_limited: 'rate_limit',
  ratelimited: 'rate_limit',

  // Auth errors
  invalid_auth: 'auth',
  token_revoked: 'auth',
  token_expired: 'auth',
  account_inactive: 'auth',
  not_authed: 'auth',

  // Permission errors
  missing_scope: 'permission',
  channel_not_found: 'permission',
  not_in_channel: 'permission',
  is_archived: 'permission',
  restricted_action: 'permission',

  // Not found errors
  user_not_found: 'not_found',
  users_not_found: 'not_found',
  message_not_found: 'not_found',

  // Internal Slack errors
  service_unavailable: 'internal',
  internal_error: 'internal',
  fatal_error: 'internal',
  request_timeout: 'internal',
};

@Injectable()
export class SlackErrorTrackerService {
  private readonly logger = new Logger(SlackErrorTrackerService.name);
  private readonly metricsPerWorkspace = new Map<string, ErrorMetrics>();
  private readonly recentErrors: SlackErrorEvent[] = [];
  private readonly maxRecentErrors = 100;

  /**
   * Track a Slack API error
   */
  trackError(
    workspaceId: string,
    operation: string,
    error: unknown,
    metadata?: Record<string, unknown>,
  ): SlackErrorEvent {
    const errorCode = this.extractErrorCode(error);
    const category = this.categorizeError(errorCode);
    const retryable = this.isRetryable(category, errorCode);
    const message = this.extractMessage(error);

    const event: SlackErrorEvent = {
      timestamp: new Date(),
      workspaceId,
      operation,
      errorCode,
      category,
      message,
      retryable,
      metadata,
    };

    // Update workspace metrics
    this.updateMetrics(workspaceId, event);

    // Store in recent errors
    this.recentErrors.push(event);
    if (this.recentErrors.length > this.maxRecentErrors) {
      this.recentErrors.shift();
    }

    // Log with appropriate level
    this.logError(event);

    return event;
  }

  /**
   * Get error metrics for a workspace
   */
  getWorkspaceMetrics(workspaceId: string): ErrorMetrics | null {
    const metrics = this.metricsPerWorkspace.get(workspaceId);
    if (!metrics) return null;

    // Check if window has expired
    if (Date.now() - metrics.windowStartTime > ERROR_WINDOW_MS) {
      this.metricsPerWorkspace.delete(workspaceId);
      return null;
    }

    return { ...metrics };
  }

  /**
   * Get overall error statistics
   */
  getOverallStats(): {
    totalErrors: number;
    errorsByCategory: Record<SlackErrorCategory, number>;
    recentErrorCount: number;
    workspacesWithErrors: number;
  } {
    const now = Date.now();
    const errorsByCategory: Record<SlackErrorCategory, number> = {
      rate_limit: 0,
      auth: 0,
      permission: 0,
      not_found: 0,
      network: 0,
      internal: 0,
      unknown: 0,
    };

    let totalErrors = 0;
    let workspacesWithErrors = 0;

    for (const [, metrics] of this.metricsPerWorkspace) {
      if (now - metrics.windowStartTime <= ERROR_WINDOW_MS) {
        totalErrors += metrics.totalErrors;
        workspacesWithErrors++;
        for (const [category, count] of Object.entries(
          metrics.errorsByCategory,
        )) {
          errorsByCategory[category as SlackErrorCategory] += count;
        }
      }
    }

    return {
      totalErrors,
      errorsByCategory,
      recentErrorCount: this.recentErrors.length,
      workspacesWithErrors,
    };
  }

  /**
   * Get recent errors (for debugging/monitoring)
   */
  getRecentErrors(limit: number = 20): SlackErrorEvent[] {
    return this.recentErrors.slice(-limit);
  }

  /**
   * Check if a workspace is experiencing high error rates
   */
  isWorkspaceHealthy(workspaceId: string): {
    healthy: boolean;
    reason?: string;
  } {
    const metrics = this.getWorkspaceMetrics(workspaceId);

    if (!metrics) {
      return { healthy: true };
    }

    // Check for rate limiting
    if (metrics.errorsByCategory.rate_limit > 5) {
      return {
        healthy: false,
        reason: `High rate limit errors: ${metrics.errorsByCategory.rate_limit}`,
      };
    }

    // Check for auth issues
    if (metrics.errorsByCategory.auth > 0) {
      return {
        healthy: false,
        reason: 'Authentication errors detected - token may need refresh',
      };
    }

    // Check for overall error rate
    if (metrics.totalErrors > 20) {
      return {
        healthy: false,
        reason: `High error count: ${metrics.totalErrors} in 5 minutes`,
      };
    }

    return { healthy: true };
  }

  /**
   * Clear metrics for a workspace (e.g., on reconnect)
   */
  clearWorkspaceMetrics(workspaceId: string): void {
    this.metricsPerWorkspace.delete(workspaceId);
  }

  private extractErrorCode(error: unknown): string {
    if (error instanceof Error) {
      const slackError = error as {
        code?: string;
        data?: { error?: string };
      };
      return slackError.data?.error ?? slackError.code ?? 'unknown_error';
    }
    return 'unknown_error';
  }

  private extractMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }

  private categorizeError(errorCode: string): SlackErrorCategory {
    // Check explicit mappings
    if (ERROR_CATEGORIES[errorCode]) {
      return ERROR_CATEGORIES[errorCode];
    }

    // Check for network-like errors
    if (
      errorCode.includes('ECONNRESET') ||
      errorCode.includes('ETIMEDOUT') ||
      errorCode.includes('ENOTFOUND') ||
      errorCode.includes('socket')
    ) {
      return 'network';
    }

    return 'unknown';
  }

  private isRetryable(
    category: SlackErrorCategory,
    _errorCode?: string,
  ): boolean {
    void _errorCode; // Reserved for future retry logic
    switch (category) {
      case 'rate_limit':
      case 'network':
      case 'internal':
        return true;
      case 'auth':
      case 'permission':
      case 'not_found':
        return false;
      default:
        return false;
    }
  }

  private updateMetrics(workspaceId: string, event: SlackErrorEvent): void {
    let metrics = this.metricsPerWorkspace.get(workspaceId);
    const now = Date.now();

    if (!metrics || now - metrics.windowStartTime > ERROR_WINDOW_MS) {
      metrics = {
        totalErrors: 0,
        errorsByCategory: {
          rate_limit: 0,
          auth: 0,
          permission: 0,
          not_found: 0,
          network: 0,
          internal: 0,
          unknown: 0,
        },
        lastError: null,
        windowStartTime: now,
      };
      this.metricsPerWorkspace.set(workspaceId, metrics);
    }

    metrics.totalErrors++;
    metrics.errorsByCategory[event.category]++;
    metrics.lastError = event;
  }

  private logError(event: SlackErrorEvent): void {
    const logData = {
      workspaceId: event.workspaceId,
      operation: event.operation,
      errorCode: event.errorCode,
      category: event.category,
      retryable: event.retryable,
      ...(event.metadata && { metadata: event.metadata }),
    };

    switch (event.category) {
      case 'rate_limit':
        this.logger.warn(`Slack rate limit: ${event.message}`, logData);
        break;
      case 'auth':
        this.logger.error(`Slack auth error: ${event.message}`, logData);
        break;
      case 'permission':
        this.logger.warn(`Slack permission error: ${event.message}`, logData);
        break;
      case 'internal':
        this.logger.error(`Slack internal error: ${event.message}`, logData);
        break;
      default:
        this.logger.warn(`Slack error: ${event.message}`, logData);
    }
  }
}
