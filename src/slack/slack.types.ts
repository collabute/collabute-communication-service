import { z } from 'zod';

export const SlackOAuthCallbackSchema = z.object({
  code: z.string(),
  state: z.string().optional(),
});

export const SendMessageSchema = z.object({
  channelId: z.string(),
  text: z.string().min(1),
  blocks: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const SendDmSchema = z.object({
  slackUserId: z.string(),
  text: z.string().min(1),
  blocks: z.array(z.record(z.string(), z.unknown())).optional(),
});

export type SlackOAuthCallbackInput = z.infer<typeof SlackOAuthCallbackSchema>;
export type SendMessageInput = z.infer<typeof SendMessageSchema>;
export type SendDmInput = z.infer<typeof SendDmSchema>;

export interface SlackUser {
  id: string;
  name: string;
  realName?: string;
  email?: string;
  isBot: boolean;
  isDeleted: boolean;
  profile?: {
    email?: string;
    displayName?: string;
    realName?: string;
    image72?: string;
  };
}

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  isMember: boolean;
}

export interface SlackChannelInfo extends SlackChannel {
  topic?: string;
  purpose?: string;
  memberCount?: number;
  created?: number;
}

export interface SlackMessage {
  ts: string;
  text: string;
  userId?: string;
  userName?: string;
  channelId: string;
  channelName?: string;
  threadTs?: string;
  replyCount?: number;
  timestamp: string;
}

export interface SlackSearchResult {
  messages: SlackMessage[];
  total: number;
}

export interface SlackWorkspaceInfo {
  id: string;
  teamId: string;
  teamName: string;
  isConnected: boolean;
  botUserId?: string;
}

export interface UserMatchResult {
  slackUserId: string;
  slackUsername: string | null;
  slackEmail: string | null;
  platformUserId: string | null;
  confidence: number;
}

export interface SlackOAuthResponse {
  ok: boolean;
  access_token?: string;
  team?: {
    id: string;
    name: string;
  };
  bot_user_id?: string;
  authed_user?: {
    id: string;
  };
  error?: string;
}

// Reactions
export const AddReactionSchema = z.object({
  channel: z.string(),
  timestamp: z.string(),
  emoji: z.string(),
});

export const RemoveReactionSchema = z.object({
  channel: z.string(),
  timestamp: z.string(),
  emoji: z.string(),
});

export const GetReactionsSchema = z.object({
  channel: z.string(),
  timestamp: z.string(),
});

export type AddReactionInput = z.infer<typeof AddReactionSchema>;
export type RemoveReactionInput = z.infer<typeof RemoveReactionSchema>;
export type GetReactionsInput = z.infer<typeof GetReactionsSchema>;

export interface SlackReaction {
  name: string;
  count: number;
  users: string[];
}

export interface SlackReactionsResponse {
  channel: string;
  timestamp: string;
  reactions: SlackReaction[];
}

// Match Participants
export const MatchParticipantsSchema = z.object({
  meetingId: z.string(),
  participantEmails: z.array(z.string().email()),
});

export type MatchParticipantsInput = z.infer<typeof MatchParticipantsSchema>;

export type MatchConfidence = 'high' | 'medium' | 'low' | 'none';

export interface SlackRecipientMatch {
  participantEmail: string;
  participantName: string;
  slackUserId: string | null;
  slackUserName: string | null;
  slackAvatarUrl: string | null;
  matchConfidence: MatchConfidence;
}

export interface MatchParticipantsResponse {
  matches: SlackRecipientMatch[];
}
