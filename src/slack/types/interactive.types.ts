import { z } from 'zod';
import type { SlackBlock, SlackTextObject } from './commands.types';

// Base interactive payload structure
const SlackInteractiveBaseSchema = z.object({
  type: z.string(),
  token: z.string(),
  action_ts: z.string(),
  team: z.object({
    id: z.string(),
    domain: z.string(),
  }),
  user: z.object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    team_id: z.string(),
  }),
  api_app_id: z.string(),
  is_enterprise_install: z.boolean().optional(),
});

// Message shortcut payload
export const SlackMessageShortcutSchema = SlackInteractiveBaseSchema.extend({
  type: z.literal('message_action'),
  callback_id: z.string(),
  trigger_id: z.string(),
  response_url: z.string(),
  channel: z.object({
    id: z.string(),
    name: z.string(),
  }),
  message: z.object({
    type: z.string(),
    user: z.string().optional(),
    ts: z.string(),
    text: z.string().optional(),
    thread_ts: z.string().optional(),
  }),
});

// Global shortcut payload
export const SlackGlobalShortcutSchema = SlackInteractiveBaseSchema.extend({
  type: z.literal('shortcut'),
  callback_id: z.string(),
  trigger_id: z.string(),
});

// Block action payload
export const SlackBlockActionSchema = SlackInteractiveBaseSchema.extend({
  type: z.literal('block_actions'),
  trigger_id: z.string(),
  response_url: z.string().optional(),
  container: z.object({
    type: z.string(),
    message_ts: z.string().optional(),
    channel_id: z.string().optional(),
    view_id: z.string().optional(),
  }),
  actions: z.array(
    z.object({
      type: z.string(),
      action_id: z.string(),
      block_id: z.string().optional(),
      value: z.string().optional(),
      selected_option: z
        .object({
          value: z.string(),
        })
        .optional(),
      selected_date: z.string().optional(),
      selected_user: z.string().optional(),
    }),
  ),
  view: z
    .object({
      id: z.string(),
      type: z.string(),
      private_metadata: z.string().optional(),
    })
    .optional(),
});

// View submission payload
export const SlackViewSubmissionSchema = SlackInteractiveBaseSchema.extend({
  type: z.literal('view_submission'),
  trigger_id: z.string(),
  view: z.object({
    id: z.string(),
    type: z.string(),
    callback_id: z.string(),
    private_metadata: z.string().optional(),
    state: z.object({
      values: z.record(z.string(), z.record(z.string(), z.unknown())),
    }),
    hash: z.string(),
  }),
  response_urls: z
    .array(
      z.object({
        block_id: z.string(),
        action_id: z.string(),
        channel_id: z.string(),
        response_url: z.string(),
      }),
    )
    .optional(),
});

// View closed payload
export const SlackViewClosedSchema = SlackInteractiveBaseSchema.extend({
  type: z.literal('view_closed'),
  view: z.object({
    id: z.string(),
    type: z.string(),
    callback_id: z.string(),
    private_metadata: z.string().optional(),
  }),
  is_cleared: z.boolean(),
});

// Combined interactive payload schema
export const SlackInteractivePayloadSchema = z.discriminatedUnion('type', [
  SlackMessageShortcutSchema,
  SlackGlobalShortcutSchema,
  SlackBlockActionSchema,
  SlackViewSubmissionSchema,
  SlackViewClosedSchema,
]);

export type SlackMessageShortcut = z.infer<typeof SlackMessageShortcutSchema>;
export type SlackGlobalShortcut = z.infer<typeof SlackGlobalShortcutSchema>;
export type SlackBlockAction = z.infer<typeof SlackBlockActionSchema>;
export type SlackViewSubmission = z.infer<typeof SlackViewSubmissionSchema>;
export type SlackViewClosed = z.infer<typeof SlackViewClosedSchema>;
export type SlackInteractivePayload = z.infer<
  typeof SlackInteractivePayloadSchema
>;

// Callback IDs for shortcuts and modals
export const SLACK_CALLBACK_IDS = {
  // Shortcuts
  CREATE_TASK_SHORTCUT: 'create_task_shortcut',
  ADD_TO_MEETING_SHORTCUT: 'add_to_meeting_shortcut',
  // Modals
  CREATE_TASK_MODAL: 'create_task_modal',
  TASK_CREATED_SUCCESS: 'task_created_success',
} as const;

// Block IDs for form inputs
export const SLACK_BLOCK_IDS = {
  TASK_TITLE: 'task_title_block',
  TASK_DESCRIPTION: 'task_description_block',
  TASK_ASSIGNEE: 'task_assignee_block',
  TASK_DUE_DATE: 'task_due_date_block',
  TASK_PRIORITY: 'task_priority_block',
} as const;

// Action IDs for form inputs
export const SLACK_ACTION_IDS = {
  TASK_TITLE_INPUT: 'task_title_input',
  TASK_DESCRIPTION_INPUT: 'task_description_input',
  TASK_ASSIGNEE_SELECT: 'task_assignee_select',
  TASK_DUE_DATE_PICKER: 'task_due_date_picker',
  TASK_PRIORITY_SELECT: 'task_priority_select',
} as const;

// Modal view structure
export interface SlackModalView {
  type: 'modal';
  callback_id: string;
  private_metadata?: string;
  title: SlackTextObject;
  submit?: SlackTextObject;
  close?: SlackTextObject;
  blocks: SlackBlock[];
  clear_on_close?: boolean;
  notify_on_close?: boolean;
}

// Modal metadata for passing context
export interface CreateTaskModalMetadata {
  channelId: string;
  messageTs: string;
  threadTs?: string;
  originalText?: string;
  teamId: string;
}

// View submission response
export interface ViewSubmissionResponse {
  response_action?: 'clear' | 'errors' | 'update' | 'push';
  errors?: Record<string, string>;
  view?: SlackModalView;
}
