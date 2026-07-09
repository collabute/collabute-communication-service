import { formatImessageText } from './imessage-text-format';

describe('formatImessageText', () => {
  it('converts agent Markdown into readable iMessage plain text', async () => {
    await expect(
      formatImessageText(
        'I checked:\n\n- **Slack:** returned **invalid_auth**.\n- **Meetings:** no clear match.\n\n**Best read:** no match.',
      ),
    ).resolves.toBe(
      'I checked:\n\n- Slack: returned invalid_auth.\n- Meetings: no clear match.\n\nBest read: no match.',
    );
  });

  it('preserves link destinations while removing Markdown syntax', async () => {
    await expect(
      formatImessageText('Open [the meeting](https://collabute.com/meetings/123).'),
    ).resolves.toBe('Open the meeting: https://collabute.com/meetings/123.');
  });

  it('keeps automatic email and phone links readable', async () => {
    await expect(
      formatImessageText('Email sadi@collabute.com or call +1-415-555-0100.'),
    ).resolves.toBe('Email sadi@collabute.com or call +1-415-555-0100.');
  });

  it('removes headings, blockquotes, and code fences', async () => {
    await expect(
      formatImessageText('## Result\n> `Sadi`\n```text\nNo exact match\n```'),
    ).resolves.toBe('Result\n\nSadi\n\nNo exact match');
  });
});
