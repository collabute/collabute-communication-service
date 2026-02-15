import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import type { RequestUser } from '../decorators/current-user.decorator';

/**
 * Guard for internal service-to-service authentication.
 * Expects API Gateway to pass user context in headers:
 * - x-user-id: User ID (required)
 * - x-organization-id: Organization ID (optional)
 * - x-user-role: User role in organization (optional, defaults to 'member')
 * - x-user-permissions: Comma-separated list of permissions (optional)
 */
@Injectable()
export class InternalAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();

    // Get user info from headers (set by API Gateway)
    const userId = request.headers['x-user-id'] as string | undefined;
    const organizationId = request.headers['x-organization-id'] as
      | string
      | undefined;
    const userRole =
      (request.headers['x-user-role'] as string | undefined) ?? 'member';
    const permissionsHeader = request.headers['x-user-permissions'] as
      | string
      | undefined;
    const permissions = permissionsHeader ? permissionsHeader.split(',') : [];

    if (!userId) {
      throw new UnauthorizedException('Missing user identification');
    }

    // Attach user to request for @CurrentUser() decorator
    const user: RequestUser = {
      id: userId,
      organizationId: organizationId ?? '',
      role: userRole,
      permissions,
    };

    (request as Request & { user: RequestUser }).user = user;

    return true;
  }
}
