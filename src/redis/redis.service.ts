import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null;

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get<string>('REDIS_URL');

    if (!redisUrl) {
      this.logger.warn('REDIS_URL not configured - Redis features disabled');
      this.client = null;
      return;
    }

    this.client = new Redis(redisUrl, {
      lazyConnect: false,
      maxRetriesPerRequest: 3,
    });

    this.client.on('connect', () => {
      this.logger.log('Redis connected');
    });

    this.client.on('error', (error) => {
      this.logger.error('Redis connection error', error);
    });
  }

  isAvailable(): boolean {
    return this.client !== null;
  }

  private ensureClient(): Redis {
    if (!this.client) {
      throw new Error('Redis is not configured');
    }
    return this.client;
  }

  onModuleDestroy(): void {
    if (this.client) {
      void this.client.quit();
    }
  }

  async set(key: string, value: string, ttl?: number): Promise<void> {
    const client = this.ensureClient();
    if (ttl) {
      await client.setex(key, ttl, value);
    } else {
      await client.set(key, value);
    }
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.ensureClient().set(key, value, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async get(key: string): Promise<string | null> {
    return this.ensureClient().get(key);
  }

  async del(key: string): Promise<void> {
    await this.ensureClient().del(key);
  }

  async incr(key: string): Promise<number> {
    return this.ensureClient().incr(key);
  }

  async expire(key: string, seconds: number): Promise<void> {
    await this.ensureClient().expire(key, seconds);
  }

  async setJSON(key: string, value: unknown, ttl?: number): Promise<void> {
    const json = JSON.stringify(value);
    await this.set(key, json, ttl);
  }

  async getJSON<T>(key: string): Promise<T | null> {
    const json = await this.get(key);
    if (!json) {
      return null;
    }
    try {
      return JSON.parse(json) as T;
    } catch {
      return null;
    }
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.ensureClient().publish(channel, message);
  }
}
