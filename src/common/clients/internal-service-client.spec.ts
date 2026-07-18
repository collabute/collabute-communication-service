import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { InternalServiceClient } from './internal-service-client';

describe('InternalServiceClient signed authorization context', () => {
  it('signs canonical role and permissions for downstream authorization', () => {
    const secret = 'test-internal-service-key-32-bytes';
    const config = {
      get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? secret : undefined)),
    } as unknown as ConfigService;
    const client = new InternalServiceClient(config);

    const headers = client.buildHeaders({
      organizationId: 'org_1',
      userId: 'user_1',
      userRole: 'member',
      userPermissions: ['integration:view', 'task:view'],
    });
    const [payload, signature] = headers['x-collabute-internal-context'].split('.');

    expect(signature).toBe(createHmac('sha256', secret).update(payload).digest('base64url'));
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).toMatchObject({
      organizationId: 'org_1',
      userId: 'user_1',
      userRole: 'member',
      userPermissions: 'integration:view,task:view',
    });
  });
});
