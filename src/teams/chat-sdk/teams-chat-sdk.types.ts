export interface TeamsTenantRef {
  organizationId: string;
  tenantId: string;
  tenantName: string | null;
  tenantRecordId: string;
}

export interface ResolvedTeamsPrincipal extends TeamsTenantRef {
  aadUserId: string;
  email: string | null;
  platformUserId: string;
  teamsDisplayName: string | null;
}

export type TeamsPrincipalResolution =
  | {
      message: string;
      ok: false;
      reason: 'tenant_not_connected' | 'user_not_linked';
      tenant?: TeamsTenantRef;
    }
  | {
      ok: true;
      principal: ResolvedTeamsPrincipal;
    };

export interface TeamsConversationState {
  backendConversationId?: string;
  createdAt: string;
  lastMessageAt?: string;
  title?: string;
}
