import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface InternalCallContext {
  userId: string;
  organizationId: string;
  userEmail?: string;
}

export interface InternalCallOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | undefined>;
}

/**
 * Base HTTP client for service-to-service communication.
 * Automatically propagates user context via headers.
 */
@Injectable()
export class InternalServiceClient {
  private readonly logger = new Logger(InternalServiceClient.name);
  private readonly serviceKey: string;
  private readonly timeout = 30000;

  constructor(private readonly configService: ConfigService) {
    this.serviceKey =
      this.configService.get<string>('INTERNAL_SERVICE_KEY') ?? '';
  }

  async call<T>(
    baseUrl: string,
    path: string,
    context: InternalCallContext,
    options?: InternalCallOptions,
  ): Promise<T> {
    const url = new URL(path, baseUrl);

    if (options?.query) {
      Object.entries(options.query).forEach(([key, value]) => {
        if (value !== undefined) {
          url.searchParams.set(key, value);
        }
      });
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-user-id': context.userId,
      'x-organization-id': context.organizationId,
    };

    if (context.userEmail) {
      headers['x-user-email'] = context.userEmail;
    }

    if (this.serviceKey) {
      headers['x-internal-service-key'] = this.serviceKey;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      this.logger.debug(
        `Internal call: ${options?.method ?? 'GET'} ${url.pathname}`,
      );

      const response = await fetch(url.toString(), {
        method: options?.method ?? 'GET',
        headers,
        body: options?.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorBody = await response.text().catch(() => 'Unknown error');
        this.logger.error(
          `Internal call failed: ${response.status} ${errorBody}`,
        );
        throw new Error(
          `Service call failed: ${response.status} - ${errorBody}`,
        );
      }

      return response.json() as Promise<T>;
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof Error && error.name === 'AbortError') {
        this.logger.error(`Internal call timeout: ${path}`);
        throw new Error(`Service call timeout: ${path}`);
      }

      this.logger.error(`Internal call error: ${path}`, error);
      throw error;
    }
  }
}
