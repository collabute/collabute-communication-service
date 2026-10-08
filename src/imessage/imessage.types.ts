import { z } from 'zod';
import type { ImessageAgentTone } from '../database';

export const DEFAULT_IMESSAGE_SETTINGS: ImessageSettings = {
  afterMeetingAnnouncementsEnabled: true,
  followUpsEnabled: true,
  meetingPrepEnabled: true,
  quietHoursEnabled: false,
  quietHoursEnd: '08:00',
  quietHoursStart: '18:00',
  timezone: 'UTC',
  tone: 'funny',
};

export const UpdateImessageSettingsSchema = z
  .object({
    afterMeetingAnnouncementsEnabled: z.boolean().optional(),
    followUpsEnabled: z.boolean().optional(),
    meetingPrepEnabled: z.boolean().optional(),
    quietHoursEnabled: z.boolean().optional(),
    quietHoursEnd: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    quietHoursStart: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    timezone: z.string().min(1).max(128).nullable().optional(),
    tone: z.enum(['funny', 'balanced', 'concise']).optional(),
  })
  .strict();

export type UpdateImessageSettingsInput = z.infer<typeof UpdateImessageSettingsSchema>;

export interface ImessageSettings {
  afterMeetingAnnouncementsEnabled: boolean;
  followUpsEnabled: boolean;
  meetingPrepEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursEnd: string;
  quietHoursStart: string;
  timezone: string | null;
  tone: ImessageAgentTone;
}

export interface ImessageStatus {
  appleIdEmail: string | null;
  configured: boolean;
  connected: boolean;
  connectionId: string | null;
  deviceName: string | null;
  enabled: boolean;
  error: string | null;
  lastSeenAt: string | null;
  phoneNumber: string | null;
  photonSpaceId: string | null;
  setupCodeExpiresAt: string | null;
  settings: ImessageSettings;
  status: 'disabled' | 'pending_setup' | 'active' | 'error';
  verifiedAt: string | null;
}

export interface ImessageSetupCodeResult {
  code: string;
  configured: boolean;
  expiresAt: string;
  expiresInSeconds: number;
  instructions: string;
  setupPhoneNumber: string;
  setupUrl: string;
  success: boolean;
}

export type ImessageDirectMessageReason =
  | 'meeting_prep'
  | 'follow_up'
  | 'after_meeting_announcement'
  | 'manual';

export type ImessageDirectMessageResult =
  | { delivered: true; messageId?: string }
  | {
      delivered: false;
      error?: string;
      reason:
        | 'disabled'
        | 'disabled_by_settings'
        | 'integration_not_configured'
        | 'no_identity'
        | 'quiet_hours'
        | 'send_failed';
    };

export interface ImessageResolvedPrincipal {
  connectionId: string;
  email: string | null;
  isEnabled: boolean;
  organizationId: string;
  platformUserId: string;
  settings: ImessageSettings;
  userPermissions: string[];
  userRole: string;
}

export type ImessageSetupCodeConsumeResult =
  | { kind: 'not_setup_code' }
  | { kind: 'unsupported_conversation' }
  | { kind: 'invalid_or_expired_code' }
  | {
      connectionId: string;
      organizationId: string;
      platformUserId: string;
      kind: 'connected';
    };

export interface ImessageConversationState {
  backendConversationId?: string;
  createdAt: string;
  lastMessageAt?: string;
  recentMessages?: Array<{
    content: string;
    role: 'assistant' | 'user';
  }>;
}

export interface ImessageAgentChannelContext {
  [key: string]: unknown;
  photonSpaceId: string;
  /** Set when this message was saved as the answer to a pre-meeting question. */
  prepAnswer?: { meetingTitle: string };
  provider: 'photon';
  source: 'imessage';
  tone: ImessageAgentTone;
}
