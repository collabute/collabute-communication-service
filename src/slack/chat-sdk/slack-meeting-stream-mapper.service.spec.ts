import { SlackMeetingStreamMapperService } from './slack-meeting-stream-mapper.service';

describe('SlackMeetingStreamMapperService', () => {
  let service: SlackMeetingStreamMapperService;

  beforeEach(() => {
    service = new SlackMeetingStreamMapperService();
  });

  it('maps text chunks from meeting-service streams', () => {
    expect(service.mapEvent({ content: 'Hello', type: 'chunk' })).toEqual({
      text: 'Hello',
      type: 'text',
    });
  });

  it('maps tool calls and tool results into normalized backend events', () => {
    expect(
      service.mapEvent({
        toolCall: {
          arguments: { query: 'weekly sync' },
          id: 'tool-1',
          name: 'getRecentMeetings',
        },
        type: 'tool_call',
      }),
    ).toEqual({
      arguments: { query: 'weekly sync' },
      id: 'tool-1',
      name: 'getRecentMeetings',
      type: 'tool_call',
    });

    expect(
      service.mapEvent({
        toolResult: {
          id: 'tool-1',
          result: { meetings: [{ id: 'm1' }] },
        },
        type: 'tool_result',
      }),
    ).toEqual({
      id: 'tool-1',
      ok: true,
      output: JSON.stringify({ meetings: [{ id: 'm1' }] }),
      result: { meetings: [{ id: 'm1' }] },
      type: 'tool_result',
    });
  });

  it('treats tool results with an error key as failures', () => {
    expect(
      service.mapEvent({
        toolResult: {
          id: 'tool-2',
          result: { error: 'forbidden' },
        },
        type: 'tool_result',
      }),
    ).toEqual({
      id: 'tool-2',
      ok: false,
      output: JSON.stringify({ error: 'forbidden' }),
      result: { error: 'forbidden' },
      type: 'tool_result',
    });
  });

  it('builds deterministic assistant titles from user prompts', () => {
    expect(
      service.buildTitleFromMessage(
        '@collabute summarize the customer calls from this week please',
      ),
    ).toBe('summarize the customer calls from this week please');
  });
});
