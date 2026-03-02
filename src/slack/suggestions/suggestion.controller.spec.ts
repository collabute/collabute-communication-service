import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SuggestionController } from './suggestion.controller';
import { SuggestionService } from './suggestion.service';
import type { SlackSuggestion, SuggestionQueryInput } from './suggestion.types';
import type { RequestUser } from '../../common';

describe('SuggestionController', () => {
  let controller: SuggestionController;
  let suggestionService: jest.Mocked<SuggestionService>;

  const mockUser: RequestUser = {
    id: 'user-123',
    organizationId: 'org-123',
    role: 'member',
    permissions: [],
  };

  const mockSuggestion: SlackSuggestion = {
    id: 'suggestion-123',
    organizationId: 'org-123',
    userId: 'user-123',
    trigger: 'meeting.ended',
    contextType: 'meeting',
    contextId: 'meeting-123',
    suggestionType: 'channel',
    recipientId: 'C123',
    recipientName: 'general',
    recipientType: 'channel',
    message: 'Test message',
    messageBlocks: null,
    status: 'pending',
    relevanceScore: 0.8,
    metadata: {},
    createdAt: new Date(),
    actedAt: null,
    expiresAt: new Date(Date.now() + 86400000),
  };

  beforeEach(async () => {
    const mockSuggestionService = {
      getSuggestions: jest.fn(),
      getSuggestionsForContext: jest.fn(),
      getSuggestion: jest.fn(),
      sendSuggestion: jest.fn(),
      skipSuggestion: jest.fn(),
      snoozeSuggestion: jest.fn(),
      editSuggestion: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SuggestionController],
      providers: [
        { provide: SuggestionService, useValue: mockSuggestionService },
      ],
    }).compile();

    controller = module.get<SuggestionController>(SuggestionController);
    suggestionService = module.get(SuggestionService);
  });

  describe('getSuggestions', () => {
    it('returns suggestions list with pagination', async () => {
      suggestionService.getSuggestions.mockResolvedValue({
        suggestions: [mockSuggestion],
        total: 1,
      });

      const query: SuggestionQueryInput = { limit: 10, offset: 0 };
      const result = await controller.getSuggestions(mockUser, query);

      expect(result).toEqual({
        suggestions: [mockSuggestion],
        total: 1,
        limit: 10,
        offset: 0,
      });
      expect(suggestionService.getSuggestions).toHaveBeenCalledWith(
        'org-123',
        'user-123',
        expect.objectContaining({ limit: 10, offset: 0 }),
      );
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.getSuggestions(userWithoutOrg, { limit: 10, offset: 0 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('filters by status when provided', async () => {
      suggestionService.getSuggestions.mockResolvedValue({
        suggestions: [mockSuggestion],
        total: 1,
      });

      const query: SuggestionQueryInput = {
        limit: 10,
        offset: 0,
        status: 'pending',
      };
      await controller.getSuggestions(mockUser, query);

      expect(suggestionService.getSuggestions).toHaveBeenCalledWith(
        'org-123',
        'user-123',
        expect.objectContaining({ status: 'pending' }),
      );
    });
  });

  describe('getSuggestionsForContext', () => {
    it('returns suggestions for specific context', async () => {
      suggestionService.getSuggestionsForContext.mockResolvedValue([
        mockSuggestion,
      ]);

      const result = await controller.getSuggestionsForContext(
        mockUser,
        'meeting',
        'meeting-123',
      );

      expect(result).toEqual([mockSuggestion]);
      expect(suggestionService.getSuggestionsForContext).toHaveBeenCalledWith(
        'org-123',
        'user-123',
        'meeting',
        'meeting-123',
      );
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.getSuggestionsForContext(
          userWithoutOrg,
          'meeting',
          'meeting-123',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getSuggestion', () => {
    it('returns single suggestion by ID', async () => {
      suggestionService.getSuggestion.mockResolvedValue(mockSuggestion);

      const result = await controller.getSuggestion(mockUser, 'suggestion-123');

      expect(result).toEqual(mockSuggestion);
      expect(suggestionService.getSuggestion).toHaveBeenCalledWith(
        'suggestion-123',
        'org-123',
      );
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.getSuggestion(userWithoutOrg, 'suggestion-123'),
      ).rejects.toThrow(BadRequestException);
    });

    it('propagates NotFoundException from service', async () => {
      suggestionService.getSuggestion.mockRejectedValue(
        new NotFoundException('Suggestion not found'),
      );

      await expect(
        controller.getSuggestion(mockUser, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('sendSuggestion', () => {
    it('sends suggestion and returns updated suggestion', async () => {
      const sentSuggestion = {
        ...mockSuggestion,
        status: 'sent' as const,
        actedAt: new Date(),
      };
      suggestionService.sendSuggestion.mockResolvedValue(sentSuggestion);

      const result = await controller.sendSuggestion(
        mockUser,
        'suggestion-123',
      );

      expect(result.status).toBe('sent');
      expect(result.actedAt).toBeDefined();
      expect(suggestionService.sendSuggestion).toHaveBeenCalledWith(
        'suggestion-123',
        'org-123',
      );
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.sendSuggestion(userWithoutOrg, 'suggestion-123'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('skipSuggestion', () => {
    it('skips suggestion and returns updated suggestion', async () => {
      const skippedSuggestion = {
        ...mockSuggestion,
        status: 'skipped' as const,
        actedAt: new Date(),
      };
      suggestionService.skipSuggestion.mockResolvedValue(skippedSuggestion);

      const result = await controller.skipSuggestion(
        mockUser,
        'suggestion-123',
      );

      expect(result.status).toBe('skipped');
      expect(suggestionService.skipSuggestion).toHaveBeenCalledWith(
        'suggestion-123',
        'org-123',
      );
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.skipSuggestion(userWithoutOrg, 'suggestion-123'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('editSuggestion', () => {
    it('edits suggestion message and returns updated suggestion', async () => {
      const editedSuggestion = {
        ...mockSuggestion,
        status: 'edited' as const,
        message: 'Updated message',
      };
      suggestionService.editSuggestion.mockResolvedValue(editedSuggestion);

      const result = await controller.editSuggestion(
        mockUser,
        'suggestion-123',
        { message: 'Updated message' },
      );

      expect(result.status).toBe('edited');
      expect(result.message).toBe('Updated message');
      expect(suggestionService.editSuggestion).toHaveBeenCalledWith(
        'suggestion-123',
        'org-123',
        { message: 'Updated message' },
      );
    });

    it('edits suggestion recipient', async () => {
      const editedSuggestion = {
        ...mockSuggestion,
        status: 'edited' as const,
        recipientId: 'C456',
        recipientName: 'engineering',
      };
      suggestionService.editSuggestion.mockResolvedValue(editedSuggestion);

      const result = await controller.editSuggestion(
        mockUser,
        'suggestion-123',
        { recipientId: 'C456', recipientName: 'engineering' },
      );

      expect(result.recipientId).toBe('C456');
      expect(result.recipientName).toBe('engineering');
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.editSuggestion(userWithoutOrg, 'suggestion-123', {
          message: 'test',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('snoozeSuggestion', () => {
    it('snoozes suggestion and returns updated suggestion', async () => {
      const snoozedSuggestion = {
        ...mockSuggestion,
        status: 'snoozed' as const,
        actedAt: new Date(Date.now() + 3600000),
      };
      suggestionService.snoozeSuggestion.mockResolvedValue(snoozedSuggestion);

      const until = new Date(Date.now() + 3600000);
      const result = await controller.snoozeSuggestion(mockUser, 'suggestion-123', {
        until,
      });

      expect(result.status).toBe('snoozed');
      expect(suggestionService.snoozeSuggestion).toHaveBeenCalledWith(
        'suggestion-123',
        'org-123',
        expect.objectContaining({
          until: expect.any(Date),
        }),
      );
    });

    it('throws BadRequestException when user has no organization', async () => {
      const userWithoutOrg = {
        ...mockUser,
        organizationId: undefined,
      } as unknown as RequestUser;

      await expect(
        controller.snoozeSuggestion(userWithoutOrg, 'suggestion-123', {
          until: new Date(Date.now() + 3600000),
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
