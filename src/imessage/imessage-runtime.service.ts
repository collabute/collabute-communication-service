import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { MeetingServiceClient, type InternalCallContext } from '../common';
import { RedisService } from '../redis';
import { ImessageConversationStateService } from './imessage-conversation-state.service';
import {
  ImessagePhotonBridge,
  type PhotonMessage,
  type PhotonSpace,
} from './imessage-photon.bridge';
import { ImessageService } from './imessage.service';
import { formatImessageText } from './imessage-text-format';
import type { ImessageAgentChannelContext } from './imessage.types';

const DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const LOCAL_DEDUPE_MAX = 1000;
const RECENT_HISTORY_MAX_MESSAGES = 12;
const RECENT_HISTORY_MAX_CONTENT_LENGTH = 1200;
const PREP_ANSWER_MAX_LENGTH = 4000;
const PREP_ANSWER_TITLE_MAX_LENGTH = 300;

type ImessageCommand = 'help' | 'start' | 'stop';
type ImessageVisibleHistoryMessage = {
  content: string;
  role: 'assistant' | 'user';
};

@Injectable()
export class ImessageRuntimeService implements OnModuleDestroy {
  private readonly logger = new Logger(ImessageRuntimeService.name);
  private readonly localDedupe = new Map<string, number>();
  private running = false;

  constructor(
    private readonly photonBridge: ImessagePhotonBridge,
    private readonly imessageService: ImessageService,
    private readonly conversationState: ImessageConversationStateService,
    private readonly meetingClient: MeetingServiceClient,
    private readonly redis: RedisService,
  ) {}

  async runWorker(): Promise<boolean> {
    if (!this.photonBridge.isConfigured()) {
      this.logger.warn('Photon credentials are missing; iMessage worker will not start');
      return false;
    }

    const app = await this.photonBridge.getApp();
    this.running = true;
    this.logger.log('iMessage Photon worker started');

    try {
      for await (const [space, message] of app.messages) {
        await this.handlePhotonMessage(space, message).catch((error: unknown) => {
          this.logger.error('Failed to process Photon iMessage message', error);
        });
      }
    } finally {
      this.running = false;
    }

    return true;
  }

  async handlePhotonMessage(space: PhotonSpace, message: PhotonMessage): Promise<void> {
    if (message.direction === 'outbound') {
      return;
    }

    const text = this.extractText(message.content);
    if (!text) {
      return;
    }

    if (space.type !== 'dm') {
      this.logger.warn(`Ignoring non-DM iMessage space ${space.id}`);
      return;
    }

    const senderAddress = message.sender?.address ?? message.sender?.id;
    if (!senderAddress) {
      this.logger.warn(`Ignoring iMessage without a sender identity in space ${space.id}`);
      return;
    }

    if (!(await this.markMessageSeen(space.id, message.id))) {
      return;
    }

    const principal = await this.imessageService.resolvePrincipalForSpace(space.id);
    if (
      principal &&
      !(await this.imessageService.isSenderAuthorizedForSpace(space.id, senderAddress))
    ) {
      this.logger.warn(`Ignoring iMessage sender mismatch in space ${space.id}`);
      return;
    }

    const command = this.parseCommand(text);
    if (command) {
      await this.handleCommand(command, space);
      return;
    }

    if (!principal) {
      const setupResult = await this.imessageService.consumeSetupCodeFromText(space, message, text);
      if (setupResult.kind === 'connected') {
        await this.photonBridge.sendText(
          space,
          'Collabute iMessage is connected. Send a message here anytime to ask your meeting assistant.',
        );
        return;
      }

      if (setupResult.kind === 'invalid_or_expired_code') {
        await this.photonBridge.sendText(
          space,
          'That setup code is invalid or expired. Open Collabute Settings and generate a new iMessage setup code.',
        );
        return;
      }

      await this.photonBridge.sendText(
        space,
        'This iMessage chat is not connected to Collabute yet. Open Collabute Settings, generate an iMessage setup code, then send it here.',
      );
      return;
    }

    const { previousInboundAt } = await this.imessageService.recordInbound(
      space.id,
      message.id,
      text,
    );

    const state = await this.conversationState.get(space.id);
    const visibleHistory = state?.recentMessages ?? [];

    const quickReply = this.buildLocalQuickReply(text);
    if (quickReply) {
      await this.photonBridge.sendText(space, quickReply);
      await this.conversationState.touch(space.id, {
        backendConversationId: state?.backendConversationId,
        recentMessages: this.appendVisibleHistory(visibleHistory, [
          { content: text, role: 'user' },
          { content: quickReply, role: 'assistant' },
        ]),
      });
      return;
    }

    let backendConversationId = state?.backendConversationId;
    let fullResponse = '';
    let streamError: string | null = null;
    const agentMessage = this.buildAgentMessage(text, visibleHistory);

    const callContext: InternalCallContext = {
      organizationId: principal.organizationId,
      userEmail: principal.email ?? undefined,
      userId: principal.platformUserId,
      userPermissions: principal.userPermissions,
      userRole: principal.userRole,
    };
    const prepAnswer = await this.claimPrepAnswer(
      callContext,
      text,
      message,
      previousInboundAt,
      space.id,
    );

    const channelContext: ImessageAgentChannelContext = {
      photonSpaceId: space.id,
      ...(prepAnswer ? { prepAnswer } : {}),
      provider: 'photon',
      source: 'imessage',
      tone: principal.settings.tone,
    };

    const stream = this.meetingClient.streamAgentChat(
      callContext,
      agentMessage,
      visibleHistory,
      backendConversationId,
      channelContext,
    );

    for await (const event of stream) {
      switch (event.type) {
        case 'chunk':
          if (event.content) {
            fullResponse += event.content;
          }
          break;

        case 'conversation_id':
          backendConversationId = event.conversationId ?? backendConversationId;
          break;

        case 'done':
          backendConversationId = event.content ?? backendConversationId;
          break;

        case 'error':
          streamError = event.error ?? 'Unknown error';
          break;

        case 'tool_call':
        case 'tool_result':
          break;
      }
    }

    if (fullResponse.trim()) {
      const response = fullResponse.trim();
      const deliveryText = await formatImessageText(response);
      if (!deliveryText) {
        this.logger.warn(`iMessage agent response became empty after formatting for ${space.id}`);
      } else {
        await this.photonBridge.sendText(space, deliveryText);
        await this.conversationState.touch(space.id, {
          backendConversationId,
          recentMessages: this.appendVisibleHistory(visibleHistory, [
            { content: text, role: 'user' },
            { content: response, role: 'assistant' },
          ]),
        });
        return;
      }
    }

    this.logger.warn(`Empty iMessage agent response for space ${space.id}`, {
      error: streamError,
    });
    const fallback = 'I hit an error while processing that request. Please try again.';
    await this.photonBridge.sendText(space, fallback);
    await this.conversationState.touch(space.id, {
      backendConversationId,
      recentMessages: this.appendVisibleHistory(visibleHistory, [
        { content: text, role: 'user' },
        { content: fallback, role: 'assistant' },
      ]),
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.running) {
      this.logger.log('iMessage runtime module shutting down');
    }
  }

  /**
   * Offers the reply to meeting-service as the answer to an open pre-meeting
   * question. Meeting-service only claims the first message after the question
   * went out, using `previousInboundAt`. A failed or slow claim must never cost
   * the user their reply, so errors are logged and the message continues as
   * normal chat.
   */
  private async claimPrepAnswer(
    ctx: InternalCallContext,
    text: string,
    message: PhotonMessage,
    previousInboundAt: Date | null,
    spaceId: string,
  ): Promise<{ meetingTitle: string } | null> {
    try {
      const result = await this.meetingClient.claimPrepAnswer(ctx, {
        channel: 'imessage',
        previousInboundAt: previousInboundAt ?? undefined,
        receivedAt: this.receivedAt(message),
        text: text.slice(0, PREP_ANSWER_MAX_LENGTH),
      });
      if (!result.claimed) {
        return null;
      }

      this.logger.log(`Saved iMessage reply as a pre-meeting answer for space ${spaceId}`);
      return { meetingTitle: result.meetingTitle.slice(0, PREP_ANSWER_TITLE_MAX_LENGTH) };
    } catch (error) {
      this.logger.warn(`Could not claim pre-meeting answer for space ${spaceId}`, error);
      return null;
    }
  }

  private receivedAt(message: PhotonMessage): Date {
    const timestamp = message.timestamp;
    if (timestamp instanceof Date && !Number.isNaN(timestamp.getTime())) {
      // Clamp clock skew: a reply cannot arrive after we process it.
      return timestamp.getTime() > Date.now() ? new Date() : timestamp;
    }
    return new Date();
  }

  private async handleCommand(command: ImessageCommand, space: PhotonSpace): Promise<void> {
    switch (command) {
      case 'help':
        await this.photonBridge.sendText(
          space,
          'Collabute iMessage connects this chat to your meeting assistant. Send a question to continue, STOP to disable replies, or START to re-enable them.',
        );
        return;

      case 'stop': {
        const disabled = await this.imessageService.disableBySpace(space.id);
        await this.photonBridge.sendText(
          space,
          disabled
            ? 'Collabute iMessage replies are disabled. Reply START to re-enable them.'
            : 'This chat is not connected to Collabute. Open Collabute Settings to set up iMessage.',
        );
        return;
      }

      case 'start': {
        const enabled = await this.imessageService.enableBySpace(space.id);
        await this.photonBridge.sendText(
          space,
          enabled
            ? 'Collabute iMessage replies are enabled.'
            : 'This chat is not connected to Collabute. Open Collabute Settings to generate a setup code.',
        );
        return;
      }
    }
  }

  private parseCommand(text: string): ImessageCommand | null {
    const normalized = text.trim().toUpperCase();
    if (['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(normalized)) {
      return 'stop';
    }
    if (['START', 'UNSTOP', 'RESUME'].includes(normalized)) {
      return 'start';
    }
    if (['HELP', 'INFO'].includes(normalized)) {
      return 'help';
    }
    return null;
  }

  private buildLocalQuickReply(text: string): string | null {
    const normalized = text
      .trim()
      .toLowerCase()
      .replace(/[!.?]+$/g, '')
      .replace(/\s+/g, ' ');

    if (
      [
        'hey',
        'hi',
        'hello',
        'yo',
        'sup',
        'gm',
        'good morning',
        'good evening',
        'hey bruh',
        'hey bro',
      ].includes(normalized)
    ) {
      return "Yo, I'm here. Send me a meeting question, follow-up, or task and I'll make myself useful fast.";
    }

    if (['thanks', 'thank you', 'thx'].includes(normalized)) {
      return 'Anytime. I live for clean follow-ups and suspiciously productive meetings.';
    }

    return null;
  }

  private buildAgentMessage(text: string, history: ImessageVisibleHistoryMessage[]): string {
    const explicitNameLookup = this.extractWorkspacePersonLookup(text);
    if (explicitNameLookup) {
      return this.buildPersonLookupAgentMessage(explicitNameLookup);
    }

    if (!this.isLikelyNameReply(text)) {
      return text;
    }

    const previousAssistant = [...history]
      .reverse()
      .find((message) => message.role === 'assistant');
    if (!previousAssistant) {
      return text;
    }

    const previous = previousAssistant.content.toLowerCase();
    if (
      previous.includes('send me the name') ||
      (previous.includes('check slack') &&
        previous.includes('meetings') &&
        previous.includes('tasks'))
    ) {
      return this.buildPersonLookupAgentMessage(text.trim());
    }

    return text;
  }

  private buildPersonLookupAgentMessage(name: string): string {
    return `Search Slack, meetings, and tasks for this person or name: ${name}. For Slack, call listSlackUsers first and match the member name, display name, or email; search messages only for supporting context. Identify who it likely is, cite what you checked, and say when no clear match exists.`;
  }

  private extractWorkspacePersonLookup(text: string): string | null {
    const match = text
      .trim()
      .match(
        /\bwho\s+(?:is|['’]s)\s+([A-Za-z][A-Za-z .'-]{1,60}?)(?:\s+in\s+(?:our|the)\s+workspace|[?.!]|$)/i,
      );
    const name = match?.[1]?.trim();
    return name && this.isLikelyNameReply(name) ? name : null;
  }

  private isLikelyNameReply(text: string): boolean {
    const trimmed = text.trim();
    return /^[A-Za-z][A-Za-z .'-]{1,60}$/.test(trimmed) && trimmed.split(/\s+/).length <= 4;
  }

  private appendVisibleHistory(
    history: ImessageVisibleHistoryMessage[],
    messages: ImessageVisibleHistoryMessage[],
  ): ImessageVisibleHistoryMessage[] {
    return [...history, ...messages]
      .map((message) => ({
        role: message.role,
        content:
          message.content.length > RECENT_HISTORY_MAX_CONTENT_LENGTH
            ? `${message.content.slice(0, RECENT_HISTORY_MAX_CONTENT_LENGTH)}...`
            : message.content,
      }))
      .filter((message) => message.content.trim())
      .slice(-RECENT_HISTORY_MAX_MESSAGES);
  }

  private async markMessageSeen(spaceId: string, messageId: string): Promise<boolean> {
    const key = `imessage:photon:dedupe:${spaceId}:${messageId}`;
    if (this.redis.isAvailable()) {
      try {
        return await this.redis.setIfAbsent(key, '1', DEDUPE_TTL_SECONDS);
      } catch (error) {
        this.logger.warn('Redis dedupe failed for iMessage; using local fallback', error);
      }
    }

    const now = Date.now();
    if (this.localDedupe.has(key)) {
      return false;
    }

    this.localDedupe.set(key, now);
    if (this.localDedupe.size > LOCAL_DEDUPE_MAX) {
      const oldest = this.localDedupe.keys().next().value;
      if (oldest) this.localDedupe.delete(oldest);
    }

    return true;
  }

  private extractText(content: unknown): string {
    if (!content || typeof content !== 'object') {
      return '';
    }

    const record = content as Record<string, unknown>;
    switch (record.type) {
      case 'text':
        return typeof record.text === 'string' ? record.text.trim() : '';

      case 'markdown':
        return typeof record.markdown === 'string' ? record.markdown.trim() : '';

      case 'reply':
        return this.extractText(record.content).trim();

      case 'group': {
        const items = Array.isArray(record.items) ? record.items : [];
        return items
          .map((item) => {
            if (!item || typeof item !== 'object') return '';
            return this.extractText((item as Record<string, unknown>).content);
          })
          .filter(Boolean)
          .join('\n')
          .trim();
      }

      default:
        return '';
    }
  }
}
