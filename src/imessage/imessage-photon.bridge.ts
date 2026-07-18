import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type SpectrumModule = typeof import('spectrum-ts');

interface ImessageProviderModule {
  imessage: {
    (input: unknown): {
      space: {
        get(id: string, params?: { phone?: string }): Promise<PhotonSpace>;
      };
    };
    config(): ImessageProviderConfig;
  };
}

interface SpectrumModules {
  imessage: ImessageProviderModule;
  spectrum: SpectrumModule;
}

export interface PhotonUser {
  address?: string;
  id: string;
  name?: string;
}

export interface PhotonSpace {
  __platform?: string;
  id: string;
  phone?: string;
  responding?: <T>(fn: () => T | Promise<T>) => Promise<T>;
  send(content: string): Promise<PhotonMessage | undefined>;
  type?: string;
}

export interface PhotonMessage {
  content: unknown;
  direction?: 'inbound' | 'outbound';
  id: string;
  parentId?: string;
  partIndex?: number;
  sender?: PhotonUser;
  space?: PhotonSpace;
  timestamp?: Date;
}

export interface PhotonApp {
  messages: AsyncIterable<[PhotonSpace, PhotonMessage]>;
  stop(): Promise<void>;
}

interface ImessageProviderConfig {
  __def: ImessageProviderDefinition;
  __definition: ImessageProviderDefinition;
}

interface ImessageProviderDefinition {
  messages(ctx: { client: unknown; projectConfig?: unknown }): AsyncIterable<unknown>;
}

interface RemoteIMessageClientEntry {
  client: {
    messages: {
      subscribeEvents(): AsyncIterable<RemoteIMessageEvent> & {
        close?: () => Promise<void>;
      };
    };
  };
  phone: string;
}

interface RemoteIMessageEvent {
  chatGuid: string;
  message?: {
    chatGuids?: readonly string[];
    content?: {
      text?: string;
    };
    dateCreated?: Date;
    guid?: string;
    isFromMe?: boolean;
    sender?: {
      address?: string;
      country?: string;
      service?: string;
    };
  };
  occurredAt?: Date;
  sequence?: number;
  type: string;
}

interface ProviderTextMessage {
  content: {
    text: string;
    type: 'text';
  };
  direction: 'inbound';
  id: string;
  sender: {
    address?: string;
    country?: string;
    id: string;
    service?: string;
  };
  space: {
    id: string;
    phone: string;
    type: 'dm' | 'group';
  };
  timestamp: Date;
}

const dynamicImport = new Function('specifier', 'return import(specifier)') as <T>(
  specifier: string,
) => Promise<T>;
const SEND_RETRY_DELAYS_MS = [750, 1500, 3000];

let modulesPromise: Promise<SpectrumModules> | null = null;

export function loadSpectrumModules(): Promise<SpectrumModules> {
  modulesPromise ??= Promise.all([
    dynamicImport<SpectrumModule>('spectrum-ts'),
    dynamicImport<ImessageProviderModule>('spectrum-ts/providers/imessage'),
  ]).then(([spectrum, imessage]) => ({ imessage, spectrum }));

  return modulesPromise;
}

@Injectable()
export class ImessagePhotonBridge implements OnModuleDestroy {
  private readonly logger = new Logger(ImessagePhotonBridge.name);
  private appPromise: Promise<PhotonApp> | null = null;

  constructor(private readonly configService: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(this.projectId && this.projectSecret);
  }

  getConfigStatus(): { configured: boolean } {
    return { configured: this.isConfigured() };
  }

  async getApp(): Promise<PhotonApp> {
    if (!this.isConfigured()) {
      throw new Error('Photon iMessage integration is not configured');
    }

    this.appPromise ??= this.createApp();
    return this.appPromise;
  }

  async getSpace(spaceId: string, phone?: string | null): Promise<PhotonSpace> {
    const app = await this.getApp();
    const modules = await loadSpectrumModules();
    const imessageInstance = modules.imessage.imessage(app as never) as {
      space: {
        get(id: string, params?: { phone?: string }): Promise<PhotonSpace>;
      };
    };

    return phone
      ? imessageInstance.space.get(spaceId, { phone })
      : imessageInstance.space.get(spaceId);
  }

  async sendText(space: PhotonSpace, text: string): Promise<PhotonMessage | undefined> {
    let currentSpace = space;
    let lastError: unknown;

    for (let attempt = 0; attempt <= SEND_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        return await this.sendTextOnce(currentSpace, text);
      } catch (error) {
        lastError = error;
        const attemptNumber = attempt + 1;
        const canRetry =
          attempt < SEND_RETRY_DELAYS_MS.length && this.isTransientSendError(error);

        if (!canRetry) {
          throw error;
        }

        this.logger.warn(
          `Transient Photon iMessage send failed on attempt ${attemptNumber}; retrying`,
          {
            error: this.getErrorMessage(error),
            spaceId: currentSpace.id,
          },
        );

        await this.sleep(SEND_RETRY_DELAYS_MS[attempt]);
        currentSpace = await this.rehydrateSpace(currentSpace);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Photon iMessage send failed');
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.appPromise) return;

    try {
      const app = await this.appPromise;
      await app.stop();
    } catch (error) {
      this.logger.warn('Failed to stop Photon runtime', error);
    } finally {
      this.appPromise = null;
    }
  }

  private async createApp(): Promise<PhotonApp> {
    const projectId = this.projectId;
    const projectSecret = this.projectSecret;
    if (!projectId || !projectSecret) {
      throw new Error('Photon iMessage integration is not configured');
    }

    const modules = await loadSpectrumModules();

    const provider = this.createDirectMessageProvider(modules.imessage.imessage.config());

    const app = await modules.spectrum.Spectrum({
      projectId,
      projectSecret,
      providers: [provider as never],
      options: {
        logLevel: process.env.NODE_ENV === 'production' ? 'info' : 'warn',
      },
      telemetry: false,
    });

    this.logger.log('Photon iMessage runtime initialized');
    return app as unknown as PhotonApp;
  }

  private async sendTextOnce(
    space: PhotonSpace,
    text: string,
  ): Promise<PhotonMessage | undefined> {
    if (typeof space.responding === 'function') {
      return space.responding(() => space.send(text));
    }

    return space.send(text);
  }

  private async rehydrateSpace(space: PhotonSpace): Promise<PhotonSpace> {
    try {
      return await this.getSpace(space.id, space.phone ?? null);
    } catch (error) {
      this.logger.warn('Failed to refresh Photon iMessage space before retry', {
        error: this.getErrorMessage(error),
        spaceId: space.id,
      });
      return space;
    }
  }

  private isTransientSendError(error: unknown): boolean {
    const message = this.getErrorMessage(error).toLowerCase();
    return (
      message.includes('econnreset') ||
      message.includes('unavailable') ||
      message.includes('upstream') ||
      message.includes('temporarily') ||
      message.includes('timeout') ||
      message.includes('deadline') ||
      message.includes('grpc') ||
      this.getGrpcCode(error) === 14
    );
  }

  private getGrpcCode(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') {
      return undefined;
    }

    const record = error as Record<string, unknown>;
    if (typeof record.grpcCode === 'number') {
      return record.grpcCode;
    }

    const cause = record.cause;
    if (cause && typeof cause === 'object') {
      const causeRecord = cause as Record<string, unknown>;
      return typeof causeRecord.grpcCode === 'number' ? causeRecord.grpcCode : undefined;
    }

    return undefined;
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    return typeof error === 'string' ? error : 'Unknown error';
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private createDirectMessageProvider(provider: ImessageProviderConfig): ImessageProviderConfig {
    const baseDefinition = provider.__definition;
    const patchedDefinition: ImessageProviderDefinition = {
      ...baseDefinition,
      messages: (ctx) => {
        if (!this.isRemoteIMessageClient(ctx.client)) {
          return baseDefinition.messages(ctx);
        }

        return this.directMessageStream(ctx.client);
      },
    };

    provider.__definition = patchedDefinition;
    provider.__def = patchedDefinition;

    return provider;
  }

  private isRemoteIMessageClient(client: unknown): client is RemoteIMessageClientEntry[] {
    return (
      Array.isArray(client) &&
      client.every(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          typeof (entry as { phone?: unknown }).phone === 'string' &&
          typeof (entry as { client?: { messages?: { subscribeEvents?: unknown } } }).client
            ?.messages?.subscribeEvents === 'function',
      )
    );
  }

  private async *directMessageStream(
    clients: RemoteIMessageClientEntry[],
  ): AsyncIterable<ProviderTextMessage> {
    if (clients.length !== 1) {
      this.logger.warn(
        `Photon iMessage runtime is using message-only streaming for ${clients.length} clients; only the first client will be consumed`,
      );
    }

    const entry = clients[0];
    if (!entry) return;

    const stream = entry.client.messages.subscribeEvents();

    try {
      for await (const event of stream) {
        const message = this.toInboundTextMessage(event, entry.phone);
        if (message) yield message;
      }
    } finally {
      await stream.close?.();
    }
  }

  private toInboundTextMessage(
    event: RemoteIMessageEvent,
    phone: string,
  ): ProviderTextMessage | undefined {
    if (event.type !== 'message.received') return undefined;

    const eventMessage = event.message;
    if (!eventMessage || eventMessage.isFromMe) return undefined;

    const text = eventMessage.content?.text?.trim();
    if (!text) return undefined;

    const chatGuid = event.chatGuid || eventMessage.chatGuids?.[0];
    if (!chatGuid) return undefined;

    return {
      content: {
        text,
        type: 'text',
      },
      direction: 'inbound',
      id: eventMessage.guid ?? `imessage:${event.sequence ?? Date.now()}`,
      sender: {
        ...(eventMessage.sender?.address ? { address: eventMessage.sender.address } : {}),
        id: eventMessage.sender?.address ?? '',
        ...(eventMessage.sender?.country ? { country: eventMessage.sender.country } : {}),
        ...(eventMessage.sender?.service ? { service: eventMessage.sender.service } : {}),
      },
      space: {
        id: chatGuid,
        phone,
        type: chatGuid.includes(';+;') ? 'group' : 'dm',
      },
      timestamp: event.occurredAt ?? eventMessage.dateCreated ?? new Date(),
    };
  }

  private get projectId(): string | undefined {
    return (
      this.configService.get<string>('PHOTON_PROJECT_ID') ??
      this.configService.get<string>('SPECTRUM_PROJECT_ID') ??
      this.configService.get<string>('PROJECT_ID')
    );
  }

  private get projectSecret(): string | undefined {
    return (
      this.configService.get<string>('PHOTON_PROJECT_SECRET') ??
      this.configService.get<string>('SPECTRUM_PROJECT_SECRET') ??
      this.configService.get<string>('PROJECT_SECRET')
    );
  }
}
