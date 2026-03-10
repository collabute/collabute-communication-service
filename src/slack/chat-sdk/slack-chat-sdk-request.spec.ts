import type { Request } from 'express';
import { getRawRequestBody, parseSlackWebhookRequest } from './slack-chat-sdk-request';

describe('slack-chat-sdk-request', () => {
  it('parses Slack event callbacks from raw JSON', () => {
    const rawBody = Buffer.from(
      JSON.stringify({
        event: { type: 'message', text: 'hello' },
        team_id: 'T123',
        type: 'event_callback',
      }),
    );
    const request = {
      body: {
        event: { type: 'message', text: 'hello' },
        team_id: 'T123',
        type: 'event_callback',
      },
      headers: { 'content-type': 'application/json' },
      rawBody,
    } as Partial<Request> as Request;

    expect(getRawRequestBody(request).toString('utf8')).toBe(rawBody.toString('utf8'));
    expect(parseSlackWebhookRequest(request)).toEqual(
      expect.objectContaining({
        eventType: 'message',
        kind: 'event_callback',
        teamId: 'T123',
      }),
    );
  });

  it('parses slash commands from form encoded requests', () => {
    const rawBody = Buffer.from(
      'command=%2Fcollabute&text=tasks&team_id=T123&channel_id=C123&user_id=U123',
    );
    const request = {
      body: {
        channel_id: 'C123',
        command: '/collabute',
        team_id: 'T123',
        text: 'tasks',
        user_id: 'U123',
      },
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      rawBody,
    } as Partial<Request> as Request;

    expect(parseSlackWebhookRequest(request)).toEqual(
      expect.objectContaining({
        kind: 'slash_command',
        teamId: 'T123',
      }),
    );
  });

  it('parses interactive payloads and extracts the team id', () => {
    const payload = {
      team: { id: 'T123', domain: 'collabute' },
      trigger_id: 'trigger-1',
      type: 'message_action',
      user: { id: 'U123', name: 'alex', team_id: 'T123', username: 'alex' },
    };
    const rawBody = Buffer.from(
      `payload=${encodeURIComponent(JSON.stringify(payload))}`,
    );
    const request = {
      body: { payload: JSON.stringify(payload) },
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      rawBody,
    } as Partial<Request> as Request;

    expect(parseSlackWebhookRequest(request)).toEqual(
      expect.objectContaining({
        kind: 'interactive',
        payload,
        teamId: 'T123',
      }),
    );
  });
});
