import { createHmac } from 'node:crypto';
import { Reflector } from '@nestjs/core';
import type { AgentStreamEvent, MeetingServiceClient } from '../common';
import { Permission, PERMISSIONS_KEY } from '../common/guards/permissions.guard';
import type { RedisService } from '../redis';
import { ImessageConversationStateService } from './imessage-conversation-state.service';
import type { ImessagePhotonBridge, PhotonMessage, PhotonSpace } from './imessage-photon.bridge';
import { ImessageRuntimeService } from './imessage-runtime.service';
import { ImessageController } from './imessage.controller';
import { extractImessageSetupCode, ImessageService } from './imessage.service';
import { DEFAULT_IMESSAGE_SETTINGS } from './imessage.types';

function streamEvents(events: AgentStreamEvent[]): AsyncGenerator<AgentStreamEvent> {
  return (async function* generator() {
    for (const event of events) {
      yield event;
    }
  })();
}

function createMessage(text: string, id = 'msg_1'): PhotonMessage {
  return {
    content: { text, type: 'text' },
    direction: 'inbound',
    id,
    sender: { id: '+15551234567' },
  };
}

const MEMBER_PERMISSIONS = [
  'org:view',
  'member:view',
  'integration:view',
  'meeting:view',
  'meeting:create',
  'task:view',
  'task:create',
  'task:sync',
];

function createRuntime() {
  const bridge = {
    isConfigured: jest.fn(() => true),
    sendText: jest.fn().mockResolvedValue({ id: 'out_1' }),
  } as unknown as ImessagePhotonBridge;

  const imessageService = {
    consumeSetupCodeFromText: jest.fn().mockResolvedValue({ kind: 'not_setup_code' }),
    disableBySpace: jest.fn(),
    enableBySpace: jest.fn(),
    recordInbound: jest.fn().mockResolvedValue({ previousInboundAt: null }),
    isSenderAuthorizedForSpace: jest.fn().mockResolvedValue(true),
    resolvePrincipalForSpace: jest.fn().mockResolvedValue({
      connectionId: 'conn_1',
      email: 'user@example.com',
      isEnabled: true,
      organizationId: 'org_1',
      platformUserId: 'user_1',
      settings: DEFAULT_IMESSAGE_SETTINGS,
      userPermissions: MEMBER_PERMISSIONS,
      userRole: 'member',
    }),
  } as unknown as ImessageService;

  const conversationState = {
    get: jest.fn().mockResolvedValue(null),
    touch: jest.fn().mockResolvedValue({ backendConversationId: 'conv_1', createdAt: 'now' }),
  } as unknown as ImessageConversationStateService;

  const meetingClient = {
    claimPrepAnswer: jest.fn().mockResolvedValue({ claimed: false }),
    streamAgentChat: jest.fn(() =>
      streamEvents([
        { content: 'Hello ', type: 'chunk' },
        { content: 'there', type: 'chunk' },
        { content: 'conv_1', type: 'done' },
      ]),
    ),
  } as unknown as MeetingServiceClient;

  const redis = {
    isAvailable: jest.fn(() => true),
    setIfAbsent: jest.fn().mockResolvedValue(true),
  } as unknown as RedisService;

  const runtime = new ImessageRuntimeService(
    bridge,
    imessageService,
    conversationState,
    meetingClient,
    redis,
  );

  return {
    bridge,
    conversationState,
    imessageService,
    meetingClient,
    redis,
    runtime,
    space: { id: 'space_1', phone: 'shared', send: jest.fn(), type: 'dm' } as PhotonSpace,
  };
}

describe('extractImessageSetupCode', () => {
  it('extracts formatted setup codes', () => {
    expect(extractImessageSetupCode('IMSG-ABC-234')).toBe('ABC234');
  });

  it('extracts formatted setup codes without requiring digits', () => {
    expect(extractImessageSetupCode('IMSG-ABC-DEF')).toBe('ABCDEF');
  });

  it('extracts standalone setup codes', () => {
    expect(extractImessageSetupCode('ABC234')).toBe('ABC234');
  });

  it('ignores non-code text', () => {
    expect(extractImessageSetupCode('help me with my meetings')).toBeNull();
  });

  it('does not treat normal six-letter replies as setup codes', () => {
    expect(extractImessageSetupCode('Please')).toBeNull();
  });
});

describe('ImessageRuntimeService', () => {
  it('streams a verified inbound message to meeting-service and replies', async () => {
    const { bridge, conversationState, meetingClient, runtime, space } = createRuntime();

    await runtime.handlePhotonMessage(space, createMessage('What did I miss?'));

    expect(meetingClient.streamAgentChat).toHaveBeenCalledWith(
      {
        organizationId: 'org_1',
        userEmail: 'user@example.com',
        userId: 'user_1',
        userPermissions: MEMBER_PERMISSIONS,
        userRole: 'member',
      },
      'What did I miss?',
      [],
      undefined,
      {
        photonSpaceId: 'space_1',
        provider: 'photon',
        source: 'imessage',
        tone: 'funny',
      },
    );
    expect(conversationState.touch).toHaveBeenCalledWith('space_1', {
      backendConversationId: 'conv_1',
      recentMessages: [
        { content: 'What did I miss?', role: 'user' },
        { content: 'Hello there', role: 'assistant' },
      ],
    });
    expect(bridge.sendText).toHaveBeenCalledWith(space, 'Hello there');
  });

  it('sends iMessage-safe plain text while retaining canonical agent history', async () => {
    const { bridge, conversationState, meetingClient, runtime, space } = createRuntime();
    (meetingClient.streamAgentChat as jest.Mock).mockReturnValue(
      streamEvents([
        { content: '**Best read:**\n\n- [Open meeting](https://collabute.com/m/1)', type: 'chunk' },
        { content: 'conv_1', type: 'done' },
      ]),
    );

    await runtime.handlePhotonMessage(space, createMessage('Who is Sadi?'));

    expect(bridge.sendText).toHaveBeenCalledWith(
      space,
      'Best read:\n\n- Open meeting: https://collabute.com/m/1',
    );
    expect(conversationState.touch).toHaveBeenCalledWith('space_1', {
      backendConversationId: 'conv_1',
      recentMessages: [
        { content: 'Who is Sadi?', role: 'user' },
        {
          content: '**Best read:**\n\n- [Open meeting](https://collabute.com/m/1)',
          role: 'assistant',
        },
      ],
    });
  });

  it('dedupes repeated Photon messages', async () => {
    const { bridge, meetingClient, redis, runtime, space } = createRuntime();
    (redis.setIfAbsent as jest.Mock).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await runtime.handlePhotonMessage(space, createMessage('status', 'msg_dupe'));
    await runtime.handlePhotonMessage(space, createMessage('status', 'msg_dupe'));

    expect(meetingClient.streamAgentChat).toHaveBeenCalledTimes(1);
    expect(bridge.sendText).toHaveBeenCalledTimes(1);
  });

  it('ignores group-chat messages before resolving or consuming an identity', async () => {
    const { bridge, imessageService, meetingClient, runtime, space } = createRuntime();
    space.type = 'group';

    await runtime.handlePhotonMessage(space, createMessage('IMSG-ABC-123'));

    expect(imessageService.resolvePrincipalForSpace).not.toHaveBeenCalled();
    expect(imessageService.consumeSetupCodeFromText).not.toHaveBeenCalled();
    expect(meetingClient.streamAgentChat).not.toHaveBeenCalled();
    expect(bridge.sendText).not.toHaveBeenCalled();
  });

  it('ignores a connected-space message when its sender identity does not match', async () => {
    const { bridge, imessageService, meetingClient, runtime, space } = createRuntime();
    (imessageService.isSenderAuthorizedForSpace as jest.Mock).mockResolvedValue(false);

    await runtime.handlePhotonMessage(space, createMessage('show my meetings'));

    expect(meetingClient.streamAgentChat).not.toHaveBeenCalled();
    expect(bridge.sendText).not.toHaveBeenCalled();
  });

  it('handles simple greetings locally without waking the full meeting agent', async () => {
    const { bridge, conversationState, meetingClient, runtime, space } = createRuntime();

    await runtime.handlePhotonMessage(space, createMessage('Hey bruh'));

    expect(meetingClient.streamAgentChat).not.toHaveBeenCalled();
    expect(meetingClient.claimPrepAnswer).not.toHaveBeenCalled();
    expect(bridge.sendText).toHaveBeenCalledWith(
      space,
      "Yo, I'm here. Send me a meeting question, follow-up, or task and I'll make myself useful fast.",
    );
    expect(conversationState.touch).toHaveBeenCalledWith('space_1', {
      backendConversationId: undefined,
      recentMessages: [
        { content: 'Hey bruh', role: 'user' },
        {
          content:
            "Yo, I'm here. Send me a meeting question, follow-up, or task and I'll make myself useful fast.",
          role: 'assistant',
        },
      ],
    });
  });

  it('does not consume setup codes for an already connected iMessage space', async () => {
    const { imessageService, meetingClient, runtime, space } = createRuntime();

    await runtime.handlePhotonMessage(space, createMessage('Please'));

    expect(imessageService.consumeSetupCodeFromText).not.toHaveBeenCalled();
    expect(meetingClient.streamAgentChat).toHaveBeenCalledWith(
      {
        organizationId: 'org_1',
        userEmail: 'user@example.com',
        userId: 'user_1',
        userPermissions: MEMBER_PERMISSIONS,
        userRole: 'member',
      },
      'Please',
      [],
      undefined,
      {
        photonSpaceId: 'space_1',
        provider: 'photon',
        source: 'imessage',
        tone: 'funny',
      },
    );
  });

  it('passes recent iMessage history and expands short name replies after asking for a name', async () => {
    const { conversationState, meetingClient, runtime, space } = createRuntime();
    (conversationState.get as jest.Mock).mockResolvedValue({
      backendConversationId: 'conv_1',
      createdAt: 'now',
      recentMessages: [
        {
          content: "Sure - send me the name, and I'll check Slack, meetings, and tasks.",
          role: 'assistant',
        },
      ],
    });

    await runtime.handlePhotonMessage(space, createMessage('Sadi'));

    expect(meetingClient.streamAgentChat).toHaveBeenCalledWith(
      {
        organizationId: 'org_1',
        userEmail: 'user@example.com',
        userId: 'user_1',
        userPermissions: MEMBER_PERMISSIONS,
        userRole: 'member',
      },
      'Search Slack, meetings, and tasks for this person or name: Sadi. For Slack, call listSlackUsers first and match the member name, display name, or email; search messages only for supporting context. Identify who it likely is, cite what you checked, and say when no clear match exists.',
      [
        {
          content: "Sure - send me the name, and I'll check Slack, meetings, and tasks.",
          role: 'assistant',
        },
      ],
      'conv_1',
      {
        photonSpaceId: 'space_1',
        provider: 'photon',
        source: 'imessage',
        tone: 'funny',
      },
    );
    expect(conversationState.touch).toHaveBeenCalledWith('space_1', {
      backendConversationId: 'conv_1',
      recentMessages: [
        {
          content: "Sure - send me the name, and I'll check Slack, meetings, and tasks.",
          role: 'assistant',
        },
        { content: 'Sadi', role: 'user' },
        { content: 'Hello there', role: 'assistant' },
      ],
    });
  });

  it('expands explicit workspace person lookups for the agent', async () => {
    const { meetingClient, runtime, space } = createRuntime();

    await runtime.handlePhotonMessage(
      space,
      createMessage('Just wanted to know who is Sadi in our workspace'),
    );

    expect(meetingClient.streamAgentChat).toHaveBeenCalledWith(
      expect.any(Object),
      'Search Slack, meetings, and tasks for this person or name: Sadi. For Slack, call listSlackUsers first and match the member name, display name, or email; search messages only for supporting context. Identify who it likely is, cite what you checked, and say when no clear match exists.',
      [],
      undefined,
      expect.objectContaining({
        source: 'imessage',
      }),
    );
  });

  it('saves a reply as the pre-meeting answer and tells the agent which meeting it was for', async () => {
    const { bridge, meetingClient, runtime, space } = createRuntime();
    (meetingClient.claimPrepAnswer as jest.Mock).mockResolvedValue({
      claimed: true,
      meetingTitle: 'Q4 roadmap review',
    });
    const receivedAt = new Date(Date.now() - 1_000);

    await runtime.handlePhotonMessage(space, {
      ...createMessage('Ship the billing migration first'),
      timestamp: receivedAt,
    });

    expect(meetingClient.claimPrepAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org_1', userId: 'user_1' }),
      {
        channel: 'imessage',
        previousInboundAt: undefined,
        receivedAt,
        text: 'Ship the billing migration first',
      },
    );
    expect(meetingClient.streamAgentChat).toHaveBeenCalledWith(
      expect.anything(),
      'Ship the billing migration first',
      [],
      undefined,
      {
        photonSpaceId: 'space_1',
        prepAnswer: { meetingTitle: 'Q4 roadmap review' },
        provider: 'photon',
        source: 'imessage',
        tone: 'funny',
      },
    );
    expect(bridge.sendText).toHaveBeenCalledWith(space, 'Hello there');
  });

  it('tells meeting-service when the previous message arrived', async () => {
    const { imessageService, meetingClient, runtime, space } = createRuntime();
    const previousInboundAt = new Date(Date.now() - 5 * 60 * 1000);
    (imessageService.recordInbound as jest.Mock).mockResolvedValue({ previousInboundAt });

    await runtime.handlePhotonMessage(space, createMessage('remind me to email Sam'));

    expect(meetingClient.claimPrepAnswer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ previousInboundAt }),
    );
  });

  it('never stamps a pre-meeting answer with a future timestamp', async () => {
    const { meetingClient, runtime, space } = createRuntime();
    const before = Date.now();

    await runtime.handlePhotonMessage(space, {
      ...createMessage('Ship it'),
      timestamp: new Date(before + 60 * 60 * 1000),
    });

    const [, input] = (meetingClient.claimPrepAnswer as jest.Mock).mock.calls[0] as [
      unknown,
      { receivedAt: Date },
    ];
    expect(input.receivedAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(input.receivedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('still replies normally when claiming a pre-meeting answer fails', async () => {
    const { bridge, meetingClient, runtime, space } = createRuntime();
    (meetingClient.claimPrepAnswer as jest.Mock).mockRejectedValue(
      new Error('Service call timeout: /internal/prep-reports/claim-answer'),
    );

    await runtime.handlePhotonMessage(space, createMessage('What did I miss?'));

    expect(meetingClient.streamAgentChat).toHaveBeenCalledWith(
      expect.anything(),
      'What did I miss?',
      [],
      undefined,
      expect.not.objectContaining({ prepAnswer: expect.anything() }),
    );
    expect(bridge.sendText).toHaveBeenCalledWith(space, 'Hello there');
  });

  it('does not offer commands as pre-meeting answers', async () => {
    const { imessageService, meetingClient, runtime, space } = createRuntime();
    (imessageService.disableBySpace as jest.Mock).mockResolvedValue(true);

    await runtime.handlePhotonMessage(space, createMessage('STOP'));

    expect(meetingClient.claimPrepAnswer).not.toHaveBeenCalled();
  });

  it('handles STOP without calling meeting-service', async () => {
    const { bridge, imessageService, meetingClient, runtime, space } = createRuntime();
    (imessageService.disableBySpace as jest.Mock).mockResolvedValue(true);

    await runtime.handlePhotonMessage(space, createMessage('STOP'));

    expect(imessageService.disableBySpace).toHaveBeenCalledWith('space_1');
    expect(meetingClient.streamAgentChat).not.toHaveBeenCalled();
    expect(bridge.sendText).toHaveBeenCalledWith(
      space,
      'Collabute iMessage replies are disabled. Reply START to re-enable them.',
    );
  });

  it('acknowledges a consumed setup code without calling meeting-service', async () => {
    const { bridge, imessageService, meetingClient, runtime, space } = createRuntime();
    // Setup codes are only consumed for spaces that are not yet connected.
    (imessageService.resolvePrincipalForSpace as jest.Mock).mockResolvedValue(null);
    (imessageService.consumeSetupCodeFromText as jest.Mock).mockResolvedValue({
      connectionId: 'conn_1',
      kind: 'connected',
      organizationId: 'org_1',
      platformUserId: 'user_1',
    });

    await runtime.handlePhotonMessage(space, createMessage('IMSG-ABC-234'));

    expect(meetingClient.streamAgentChat).not.toHaveBeenCalled();
    expect(bridge.sendText).toHaveBeenCalledWith(
      space,
      'Collabute iMessage is connected. Send a message here anytime to ask your meeting assistant.',
    );
  });
});

describe('ImessageService security and relinking', () => {
  const secret = 'test-internal-service-key-32-bytes';
  const configService = {
    get: jest.fn((key: string) => {
      if (key === 'INTERNAL_SERVICE_KEY') return secret;
      if (key === 'PHOTON_IMESSAGE_PHONE_NUMBER') return '+14155550100';
      return undefined;
    }),
  };

  it('rejects setup codes sent from a group conversation before querying the database', async () => {
    const drizzle = { db: { select: jest.fn() } };
    const service = new ImessageService(
      drizzle as never,
      configService as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    await expect(
      service.consumeSetupCodeFromText(
        { id: 'group_1', send: jest.fn(), type: 'group' },
        createMessage('IMSG-ABC-234'),
        'IMSG-ABC-234',
      ),
    ).resolves.toEqual({ kind: 'unsupported_conversation' });
    expect(drizzle.db.select).not.toHaveBeenCalled();
  });

  it('matches a connected space only to its persisted sender hash', async () => {
    const phoneNumberHash = createHmac('sha256', secret).update('+15551234567').digest('hex');
    const limit = jest.fn().mockResolvedValue([{ phoneNumberHash }]);
    const drizzle = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit })) })),
        })),
      },
    };
    const service = new ImessageService(drizzle as never, configService as never, {} as never);

    await expect(service.isSenderAuthorizedForSpace('space_1', '+1 (555) 123-4567')).resolves.toBe(
      true,
    );
    await expect(service.isSenderAuthorizedForSpace('space_1', '+1 555 999 0000')).resolves.toBe(
      false,
    );
  });

  it('resets disabled bindings to pending without replacing an active binding', async () => {
    const settingsOnConflict = jest.fn().mockResolvedValue(undefined);
    const connectionOnConflict = jest.fn().mockResolvedValue(undefined);
    const insert = jest
      .fn()
      .mockReturnValueOnce({
        values: jest.fn(() => ({ onConflictDoNothing: settingsOnConflict })),
      })
      .mockReturnValueOnce({
        values: jest.fn(() => ({ onConflictDoUpdate: connectionOnConflict })),
      });
    const service = new ImessageService(
      { db: { insert } } as never,
      configService as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    await service.createSetupCode({
      id: 'user_1',
      organizationId: 'org_1',
      permissions: [Permission.INTEGRATION_CONNECT],
      role: 'admin',
    });

    expect(connectionOnConflict).toHaveBeenCalledWith({
      target: expect.any(Array),
      set: {
        status: expect.anything(),
        verificationCodeHash: expect.any(String),
        verificationExpiresAt: expect.any(Date),
      },
    });
  });
});

describe('ImessageController permissions', () => {
  const reflector = new Reflector();

  // iMessage is a personal per-user feature: every route only touches the
  // requesting user's own connection, so none may demand the org-admin
  // integration permissions (connect/configure/disconnect).
  it.each([
    ['getStatus', Permission.INTEGRATION_VIEW],
    ['createSetupCode', Permission.INTEGRATION_VIEW],
    ['updateSettings', Permission.INTEGRATION_VIEW],
    ['disable', Permission.INTEGRATION_VIEW],
  ] as const)('requires the correct permission for %s', (method, permission) => {
    expect(reflector.get(PERMISSIONS_KEY, ImessageController.prototype[method])).toEqual([
      permission,
    ]);
  });
});
