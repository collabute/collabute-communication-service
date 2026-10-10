import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { SuggestionAIService } from './suggestion-ai.service';
import { AiService, PosthogAnalyticsService } from '../../ai';
import { GatewayMemoryClient } from '../../common';
import { SUGGESTION_RULES } from './suggestion-rules';
import type { TriggerContext, Recipient, AIRefinementInput } from './suggestion.types';

jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: {
    object: jest.fn(({ schema }: { schema: unknown }) => ({ type: 'object', schema })),
  },
}));

const mockedGenerateText = jest.mocked(generateText);

describe('SuggestionAIService', () => {
  let service: SuggestionAIService;
  let mockAiService: jest.Mocked<AiService>;

  const createMockConfigService = (config: Record<string, string | undefined>) => ({
    get: jest.fn((key: string, defaultValue?: string) => config[key] ?? defaultValue),
  });

  const createMockAiService = (available: boolean) => ({
    isAvailable: jest.fn().mockReturnValue(available),
    getGateway: jest.fn().mockReturnValue(available ? {} : null),
    generateText: jest.fn(),
    getLanguageModel: jest.fn(),
  });

  const createMockAnalytics = () => ({
    capture: jest.fn(),
  });

  const createMockGatewayMemory = () => ({
    getMemory: jest.fn().mockResolvedValue({ systemPromptAddendum: '' }),
  });

  beforeEach(async () => {
    const mockConfig = createMockConfigService({});
    mockAiService = createMockAiService(false) as unknown as jest.Mocked<AiService>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SuggestionAIService,
        { provide: ConfigService, useValue: mockConfig },
        { provide: AiService, useValue: mockAiService },
        { provide: PosthogAnalyticsService, useValue: createMockAnalytics() },
        { provide: GatewayMemoryClient, useValue: createMockGatewayMemory() },
      ],
    }).compile();

    service = module.get<SuggestionAIService>(SuggestionAIService);
  });

  describe('isAIEnabled', () => {
    it('returns false when AI service not available', () => {
      expect(service.isAIEnabled()).toBe(false);
    });

    it('returns true when AI service is available', async () => {
      const mockConfig = createMockConfigService({});
      const aiServiceAvailable = createMockAiService(true);

      const module = await Test.createTestingModule({
        providers: [
          SuggestionAIService,
          { provide: ConfigService, useValue: mockConfig },
          { provide: AiService, useValue: aiServiceAvailable },
          { provide: PosthogAnalyticsService, useValue: createMockAnalytics() },
          { provide: GatewayMemoryClient, useValue: createMockGatewayMemory() },
        ],
      }).compile();

      const suggestionAi = module.get<SuggestionAIService>(SuggestionAIService);
      expect(suggestionAi.isAIEnabled()).toBe(true);
    });
  });

  describe('refineSuggestion (template fallback)', () => {
    const meetingRule = SUGGESTION_RULES.find((r) => r.id === 'meeting-share-summary')!;
    const taskRule = SUGGESTION_RULES.find((r) => r.id === 'task-notify-assignee')!;

    const mockRecipients: Recipient[] = [
      { type: 'channel', id: 'channel-1', name: 'general', slackId: 'C123' },
    ];

    it('generates meeting summary message', async () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Sprint Planning',
          summary: 'We discussed the Q1 roadmap and assigned initial tasks.',
          participants: [
            { userId: 'u1', name: 'Alice', wasPresent: true },
            { userId: 'u2', name: 'Bob', wasPresent: true },
          ],
        },
      };

      const input: AIRefinementInput = {
        rule: meetingRule,
        context,
        recipients: mockRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.shouldSuggest).toBe(true);
      expect(result.message).toContain('Sprint Planning');
      expect(result.message).toContain('2 participants');
      expect(result.message).toContain('Q1 roadmap');
      expect(result.relevanceScore).toBeGreaterThan(0.3);
    });

    it('generates task assignment message with priority', async () => {
      const context: TriggerContext = {
        trigger: 'task.assigned',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'task',
        contextId: 'task-123',
        metadata: {
          taskId: 'task-123',
          taskTitle: 'Fix critical login bug',
          priority: 'URGENT',
          dueDate: '2024-01-15',
          assigneeId: 'user-456',
          assigneeName: 'Bob',
        },
      };
      const userRecipients: Recipient[] = [
        { type: 'user', id: 'user-456', name: 'Bob', slackId: 'U456' },
      ];

      const input: AIRefinementInput = {
        rule: taskRule,
        context,
        recipients: userRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.message).toContain('Fix critical login bug');
      expect(result.message).toContain('URGENT priority');
      expect(result.message).toContain('Due: 2024-01-15');
      // URGENT priority should boost score
      expect(result.relevanceScore).toBeGreaterThan(0.6);
    });

    it('generates action items message', async () => {
      const actionRule = SUGGESTION_RULES.find((r) => r.id === 'action-items-channel')!;
      const context: TriggerContext = {
        trigger: 'action_items.extracted',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Weekly Standup',
          actionItems: [
            { id: 'ai-1', title: 'Review PR #456', assigneeName: 'Alice' },
            { id: 'ai-2', title: 'Update docs', assigneeName: 'Bob' },
            { id: 'ai-3', title: 'Deploy to staging' },
          ],
        },
      };

      const input: AIRefinementInput = {
        rule: actionRule,
        context,
        recipients: mockRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.message).toContain('3 action items');
      expect(result.message).toContain('Weekly Standup');
      expect(result.message).toContain('Review PR #456');
      expect(result.message).toContain('Alice');
    });

    it('generates blocker alert message', async () => {
      const blockerRule = SUGGESTION_RULES.find((r) => r.id === 'blocker-alert-manager')!;
      const context: TriggerContext = {
        trigger: 'blocker.identified',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'task',
        contextId: 'task-123',
        metadata: {
          taskId: 'task-123',
          taskTitle: 'Deploy to production',
          blockerDescription: 'CI pipeline is failing due to flaky tests',
          blockedTaskId: 'task-123',
        },
      };
      const managerRecipients: Recipient[] = [
        { type: 'user', id: 'manager-1', name: 'Manager', slackId: 'U001' },
      ];

      const input: AIRefinementInput = {
        rule: blockerRule,
        context,
        recipients: managerRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.message).toContain('Blocker Alert');
      expect(result.message).toContain('CI pipeline is failing');
      expect(result.message).toContain('Deploy to production');
    });

    it('generates decisions announcement message', async () => {
      const decisionRule = SUGGESTION_RULES.find((r) => r.id === 'meeting-announce-decisions')!;
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Architecture Review',
          decisions: [
            'Migrate to microservices',
            'Use Kubernetes for orchestration',
            'Adopt GraphQL for new APIs',
            'Implement CI/CD pipeline',
          ],
        },
      };

      const input: AIRefinementInput = {
        rule: decisionRule,
        context,
        recipients: mockRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.message).toContain('Architecture Review');
      expect(result.message).toContain('Migrate to microservices');
      expect(result.message).toContain('...and 1 more');
    });

    it('includes message blocks with section', async () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Test Meeting',
          summary: 'Summary',
          participants: [],
        },
      };

      const input: AIRefinementInput = {
        rule: meetingRule,
        context,
        recipients: mockRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.messageBlocks).toBeDefined();
      expect(result.messageBlocks?.length).toBeGreaterThan(0);
      expect(result.messageBlocks?.[0]).toMatchObject({
        type: 'section',
        text: { type: 'mrkdwn' },
      });
    });

    it('passes through recipients unchanged', async () => {
      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          summary: 'Test',
          participants: [],
        },
      };

      const input: AIRefinementInput = {
        rule: meetingRule,
        context,
        recipients: mockRecipients,
      };
      const result = await service.refineSuggestion(input);

      expect(result.refinedRecipients).toEqual(mockRecipients);
    });

    it('calculates higher relevance for rich content', async () => {
      const richContext: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Important Meeting',
          summary: 'A'.repeat(150), // Long summary
          participants: [],
          decisions: ['Decision 1', 'Decision 2'],
          actionItems: [{ id: 'ai-rich-1', title: 'Item 1' }],
        },
      };

      const minimalContext: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          summary: 'Short',
          participants: [],
        },
      };

      const richInput: AIRefinementInput = {
        rule: meetingRule,
        context: richContext,
        recipients: mockRecipients,
      };
      const minimalInput: AIRefinementInput = {
        rule: meetingRule,
        context: minimalContext,
        recipients: mockRecipients,
      };

      const richResult = await service.refineSuggestion(richInput);
      const minimalResult = await service.refineSuggestion(minimalInput);

      expect(richResult.relevanceScore).toBeGreaterThan(minimalResult.relevanceScore);
    });
  });

  describe('refineSuggestion (with AI)', () => {
    const meetingRule = SUGGESTION_RULES.find((r) => r.id === 'meeting-share-summary')!;
    const mockRecipients: Recipient[] = [
      { type: 'channel', id: 'channel-1', name: 'general', slackId: 'C123' },
    ];

    it('uses AI when available and parses response', async () => {
      const mockConfig = createMockConfigService({});
      const aiServiceAvailable = createMockAiService(true) as unknown as jest.Mocked<AiService>;
      aiServiceAvailable.getLanguageModel.mockReturnValue({ modelId: 'anthropic/claude-haiku-5.5' } as never);
      mockedGenerateText.mockResolvedValue({
        output: {
          shouldSuggest: true,
          relevanceScore: 0.9,
          message: 'AI generated message for the meeting',
          reasoning: 'Meeting had important decisions',
        },
      } as never);

      const module = await Test.createTestingModule({
        providers: [
          SuggestionAIService,
          { provide: ConfigService, useValue: mockConfig },
          { provide: AiService, useValue: aiServiceAvailable },
          { provide: PosthogAnalyticsService, useValue: createMockAnalytics() },
          { provide: GatewayMemoryClient, useValue: createMockGatewayMemory() },
        ],
      }).compile();

      const aiEnabledService = module.get<SuggestionAIService>(SuggestionAIService);

      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Sprint Planning',
          summary: 'We discussed the roadmap',
          participants: [],
        },
      };

      const input: AIRefinementInput = {
        rule: meetingRule,
        context,
        recipients: mockRecipients,
      };
      const result = await aiEnabledService.refineSuggestion(input);

      expect(mockedGenerateText).toHaveBeenCalled();
      expect(result.message).toBe('AI generated message for the meeting');
      expect(result.relevanceScore).toBe(0.9);
      expect(result.reasoning).toContain('AI:');
    });

    it('falls back to template when AI response parsing fails', async () => {
      const mockConfig = createMockConfigService({});
      const aiServiceAvailable = createMockAiService(true) as unknown as jest.Mocked<AiService>;
      aiServiceAvailable.getLanguageModel.mockReturnValue({ modelId: 'anthropic/claude-haiku-5.5' } as never);
      mockedGenerateText.mockRejectedValue(new Error('Invalid JSON response'));

      const module = await Test.createTestingModule({
        providers: [
          SuggestionAIService,
          { provide: ConfigService, useValue: mockConfig },
          { provide: AiService, useValue: aiServiceAvailable },
          { provide: PosthogAnalyticsService, useValue: createMockAnalytics() },
          { provide: GatewayMemoryClient, useValue: createMockGatewayMemory() },
        ],
      }).compile();

      const aiEnabledService = module.get<SuggestionAIService>(SuggestionAIService);

      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Sprint Planning',
          summary: 'We discussed the roadmap',
          participants: [],
        },
      };

      const input: AIRefinementInput = {
        rule: meetingRule,
        context,
        recipients: mockRecipients,
      };
      const result = await aiEnabledService.refineSuggestion(input);

      // Should fall back to template
      expect(result.reasoning).toContain('Template-based');
      expect(result.message).toContain('Sprint Planning');
    });

    it('falls back to template when AI throws error', async () => {
      const mockConfig = createMockConfigService({});
      const aiServiceAvailable = createMockAiService(true) as unknown as jest.Mocked<AiService>;
      aiServiceAvailable.getLanguageModel.mockReturnValue({ modelId: 'anthropic/claude-haiku-5.5' } as never);
      mockedGenerateText.mockRejectedValue(new Error('AI service error'));

      const module = await Test.createTestingModule({
        providers: [
          SuggestionAIService,
          { provide: ConfigService, useValue: mockConfig },
          { provide: AiService, useValue: aiServiceAvailable },
          { provide: PosthogAnalyticsService, useValue: createMockAnalytics() },
          { provide: GatewayMemoryClient, useValue: createMockGatewayMemory() },
        ],
      }).compile();

      const aiEnabledService = module.get<SuggestionAIService>(SuggestionAIService);

      const context: TriggerContext = {
        trigger: 'meeting.ended',
        organizationId: 'org-123',
        userId: 'user-123',
        contextType: 'meeting',
        contextId: 'meeting-123',
        metadata: {
          meetingId: 'meeting-123',
          meetingTitle: 'Sprint Planning',
          summary: 'We discussed the roadmap',
          participants: [],
        },
      };

      const input: AIRefinementInput = {
        rule: meetingRule,
        context,
        recipients: mockRecipients,
      };
      const result = await aiEnabledService.refineSuggestion(input);

      // Should fall back to template
      expect(result.reasoning).toContain('Template-based');
      expect(result.message).toContain('Sprint Planning');
    });
  });
});
