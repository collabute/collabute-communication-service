import { Reflector } from '@nestjs/core';
import {
  Permission,
  PERMISSIONS_KEY,
} from '../common/guards/permissions.guard';
import { SlackChannelMonitorsController } from './slack-channel-monitors.controller';

describe('SlackChannelMonitorsController permissions', () => {
  const reflector = new Reflector();

  it.each([
    ['list', Permission.INTEGRATION_VIEW],
    ['create', Permission.INTEGRATION_CONFIGURE],
    ['update', Permission.INTEGRATION_CONFIGURE],
    ['remove', Permission.INTEGRATION_CONFIGURE],
  ] as const)('requires the correct permission for %s', (method, permission) => {
    expect(
      reflector.get(
        PERMISSIONS_KEY,
        SlackChannelMonitorsController.prototype[method],
      ),
    ).toEqual([permission]);
  });
});
