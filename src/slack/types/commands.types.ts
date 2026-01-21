import { z } from 'zod';

// Slack slash command payload
export const SlackCommandPayloadSchema = z.object({
  token: z.string(),
  team_id: z.string(),
  team_domain: z.string(),
  enterprise_id: z.string().optional(),
  enterprise_name: z.string().optional(),
  channel_id: z.string(),
  channel_name: z.string(),
  user_id: z.string(),
  user_name: z.string(),
  command: z.string(),
  text: z.string(),
  api_app_id: z.string(),
  is_enterprise_install: z.string().optional(),
  response_url: z.string(),
  trigger_id: z.string(),
});

export type SlackCommandPayload = z.infer<typeof SlackCommandPayloadSchema>;

// Parsed command structure
export interface ParsedCommand {
  action: string;
  args: string[];
  raw: string;
}

// Command response types
export interface SlackCommandResponse {
  response_type?: 'in_channel' | 'ephemeral';
  text?: string;
  blocks?: SlackBlock[];
  replace_original?: boolean;
  delete_original?: boolean;
}

// Block Kit types (simplified)
export type SlackBlock =
  | SlackSectionBlock
  | SlackDividerBlock
  | SlackActionsBlock
  | SlackContextBlock
  | SlackHeaderBlock;

export interface SlackSectionBlock {
  type: 'section';
  text?: SlackTextObject;
  block_id?: string;
  fields?: SlackTextObject[];
  accessory?: SlackElement;
}

export interface SlackDividerBlock {
  type: 'divider';
  block_id?: string;
}

export interface SlackActionsBlock {
  type: 'actions';
  block_id?: string;
  elements: SlackElement[];
}

export interface SlackContextBlock {
  type: 'context';
  block_id?: string;
  elements: (SlackTextObject | SlackImageElement)[];
}

export interface SlackHeaderBlock {
  type: 'header';
  block_id?: string;
  text: SlackTextObject;
}

export interface SlackTextObject {
  type: 'plain_text' | 'mrkdwn';
  text: string;
  emoji?: boolean;
  verbatim?: boolean;
}

export type SlackElement =
  | SlackButtonElement
  | SlackImageElement
  | SlackOverflowElement;

export interface SlackButtonElement {
  type: 'button';
  text: SlackTextObject;
  action_id: string;
  url?: string;
  value?: string;
  style?: 'primary' | 'danger';
  confirm?: SlackConfirmObject;
}

export interface SlackImageElement {
  type: 'image';
  image_url: string;
  alt_text: string;
}

export interface SlackOverflowElement {
  type: 'overflow';
  action_id: string;
  options: SlackOptionObject[];
  confirm?: SlackConfirmObject;
}

export interface SlackOptionObject {
  text: SlackTextObject;
  value: string;
  description?: SlackTextObject;
  url?: string;
}

export interface SlackConfirmObject {
  title: SlackTextObject;
  text: SlackTextObject;
  confirm: SlackTextObject;
  deny: SlackTextObject;
  style?: 'primary' | 'danger';
}

// Command handlers
export type CommandHandler = (
  payload: SlackCommandPayload,
  args: string[],
) => Promise<SlackCommandResponse>;

export const COLLABUTE_COMMANDS = {
  TASKS: 'tasks',
  TASK: 'task',
  STANDUP: 'standup',
  HELP: 'help',
} as const;

export type CollabuteCommand =
  (typeof COLLABUTE_COMMANDS)[keyof typeof COLLABUTE_COMMANDS];
