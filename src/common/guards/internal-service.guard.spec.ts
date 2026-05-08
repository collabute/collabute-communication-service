import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InternalServiceGuard } from './internal-service.guard';

describe('InternalServiceGuard', () => {
  let guard: InternalServiceGuard;

  const createMockExecutionContext = (
    headers: Record<string, string | undefined>,
  ): ExecutionContext => {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers,
        }),
      }),
    } as ExecutionContext;
  };

  describe('when INTERNAL_SERVICE_KEY is configured', () => {
    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          InternalServiceGuard,
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn().mockReturnValue('test-service-key'),
            },
          },
        ],
      }).compile();

      guard = module.get<InternalServiceGuard>(InternalServiceGuard);
      void module.get(ConfigService);
    });

    it('allows request with valid service key and organization ID', () => {
      const context = createMockExecutionContext({
        'x-internal-service-key': 'test-service-key',
        'x-organization-id': 'org-123',
      });

      expect(guard.canActivate(context)).toBe(true);
    });

    it('throws UnauthorizedException when service key is missing', () => {
      const context = createMockExecutionContext({
        'x-organization-id': 'org-123',
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(() => guard.canActivate(context)).toThrow('Invalid service authentication');
    });

    it('throws UnauthorizedException when service key is invalid', () => {
      const context = createMockExecutionContext({
        'x-internal-service-key': 'wrong-key',
        'x-organization-id': 'org-123',
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(() => guard.canActivate(context)).toThrow('Invalid service authentication');
    });

    it('throws UnauthorizedException when organization ID is missing', () => {
      const context = createMockExecutionContext({
        'x-internal-service-key': 'test-service-key',
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(() => guard.canActivate(context)).toThrow('Missing organization identification');
    });

    it('throws UnauthorizedException when both headers are missing', () => {
      const context = createMockExecutionContext({});

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
    });
  });

  describe('when INTERNAL_SERVICE_KEY is not configured', () => {
    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          InternalServiceGuard,
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn().mockReturnValue(undefined),
            },
          },
        ],
      }).compile();

      guard = module.get<InternalServiceGuard>(InternalServiceGuard);
      void module.get(ConfigService);
    });

    it('throws UnauthorizedException instead of failing open', () => {
      const context = createMockExecutionContext({
        'x-organization-id': 'org-123',
      });

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      expect(() => guard.canActivate(context)).toThrow(
        'Internal service authentication is not configured',
      );
    });

    it('throws UnauthorizedException without any headers', () => {
      const context = createMockExecutionContext({});

      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
    });
  });
});
