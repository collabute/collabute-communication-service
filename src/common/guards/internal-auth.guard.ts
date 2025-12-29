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

    if (!userId) {
      throw new UnauthorizedException('Missing user identification');
    }

    // Attach user to request for @CurrentUser() decorator
    const user: RequestUser = {
      id: userId,
      organizationId: organizationId ?? '',
    };

    (request as Request & { user: RequestUser }).user = user;

    return true;
  }
}
