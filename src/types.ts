export type SupportedExtensionPsa = 'syncro';

export type VerifyRequestKind =
  | 'caller_verify'
  | 'bsb_verify'
  | 'action_approval'
  | 'patient_verify';
export type KycStrength = 'lite' | 'standard' | 'strong';
export type VerifyNotificationChannel = 'email_zero_link' | 'sms_code_only';

export type ChallengeFieldMode = 'optional' | 'required' | 'readonly' | 'hidden';

export type ChallengeBuiltinFieldKey =
  | 'action_summary'
  | 'strength'
  | 'caller_name'
  | 'expected_email'
  | 'expected_mobile'
  | 'external_ref'
  | 'amount_aud'
  | 'identity_match'
  | 'expiry'
  | 'advanced_options';

export type ChallengeBuiltinFieldModes = Partial<
  Record<ChallengeBuiltinFieldKey, ChallengeFieldMode>
>;

export interface VerifyRequestCustomField {
  label: string;
  value: string;
}

export type ChallengeCustomFieldVisibility = 'always' | 'psa_only' | 'autofill_only';

export interface CustomChallengeFieldDefinition {
  label: string;
  placeholder?: string | null;
  default_value?: string | null;
  required: boolean;
  lock_when_populated?: boolean;
  visibility?: ChallengeCustomFieldVisibility;
}

export interface VerifyChallengePolicy {
  block_bank_requests: boolean;
  block_strong_3fa_when_bank_blocked: boolean;
  min_strength: KycStrength | null;
  max_strength: KycStrength | null;
  allow_ad_hoc_custom_fields: boolean;
  require_template_on_psa_pod: boolean;
}

export type SurfaceChallengeOption =
  | {
      type: 'builtin';
      id: VerifyRequestKind;
      kind: VerifyRequestKind;
      label: string;
      description: string;
      default_strength: KycStrength;
      builtin_fields?: ChallengeBuiltinFieldModes;
    }
  | {
      type: 'custom';
      id: string;
      kind: VerifyRequestKind;
      label: string;
      description: string | null;
      action_summary_template: string;
      default_strength: KycStrength;
      require_hardware_key: boolean;
      allow_biometric: boolean;
      biometric_only: boolean;
      allowed_countries: string[] | null;
      require_medicare: boolean;
      allow_returning_passkey: boolean;
      min_age: number | null;
      expires_in_minutes: number | null;
      builtin_fields?: ChallengeBuiltinFieldModes;
      fields: CustomChallengeFieldDefinition[];
      allow_ad_hoc_custom_fields: boolean;
    };

export interface SurfaceChallengeCatalogDto {
  surface: 'desk' | 'psa_pod';
  policy: VerifyChallengePolicy;
  bank_disallowed: boolean;
  patient_disallowed: boolean;
  allowed_strengths: KycStrength[];
  items: SurfaceChallengeOption[];
}

export const MAX_VERIFY_CUSTOM_FIELDS = 8;
export const MAX_VERIFY_CUSTOM_FIELD_LABEL_CHARS = 48;
export const MAX_VERIFY_CUSTOM_FIELD_VALUE_CHARS = 180;

export interface PsaDetectedContext {
  provider: SupportedExtensionPsa | null;
  onPsaDomain: boolean;
  subdomain: string | null;
  ticketId: string | null;
  source: 'syncro_cloud' | 'local_sandbox' | 'none';
}

export interface ExtensionConfig {
  appOrigin: string;
  orgSlug: string;
  extensionToken: string;
  userDisplayName: string;
  userEmail: string;
  allowQuickStartTabRead: boolean;
  managedFields: {
    appOrigin: boolean;
    orgSlug: boolean;
    allowQuickStartTabRead: boolean;
  };
}

export type QuickStartPsaHintId =
  | 'syncro'
  | 'atera'
  | 'halopsa'
  | 'autotask'
  | 'connectwise'
  | 'kaseya_bms'
  | 'superops'
  | 'gorelo'
  | 'ninjaone'
  | 'zendesk'
  | 'freshservice'
  | 'jira_sm'
  | 'servicenow'
  | 'generic';

export type QuickStartConfidence = 'high' | 'medium' | 'low';

export interface QuickStartLabeledField {
  label: string;
  value: string;
}

export interface QuickStartRawPageInput {
  url: string;
  title: string;
  selectionText: string;
  mailtoLinks: string[];
  telLinks: string[];
  labeledFields: QuickStartLabeledField[];
  visibleText: string;
  inTabRedactedCount: number;
}

export interface QuickStartSnapshot {
  source: 'selection' | 'active_tab' | 'clipboard';
  host: string;
  psaId: QuickStartPsaHintId;
  psaLabel: string;
  ticketRef: string | null;
  ticketSubject: string | null;
  callerName: string | null;
  callerEmail: string | null;
  callerMobile: string | null;
  companyName: string | null;
  alternateEmails: string[];
  alternatePhones: string[];
  redactedCount: number;
  confidence: QuickStartConfidence;
  capturedAt: string;
}

export type QuickStartReadResponse =
  | { ok: true; snapshot: QuickStartSnapshot }
  | {
      ok: false;
      error: string;
      code:
        | 'policy_disabled'
        | 'no_web_tab'
        | 'restricted_url'
        | 'needs_host_permission'
        | 'capture_failed';
      origin?: string | null;
    };

export interface PodActorUser {
  id: string;
  display_name: string;
  email: string | null;
}

export interface ExtensionAuthStartResponse {
  handoff_id: string;
  poll_secret: string;
  authorize_url: string;
  expires_at: string;
}

export type ExtensionAuthPollResponse =
  | { status: 'pending' }
  | {
      status: 'approved';
      extension_token: string;
      org: { id: string; name: string; slug: string; plan_tier?: string };
      user: PodActorUser;
    };

export interface PodOrgInfo {
  id: string;
  name: string;
  slug: string;
  plan_tier: string;
  verification_tier: string;
  brand_logo_url: string | null;
}

export interface PodLifecycleSummary {
  pending_enabled: boolean;
  pending_status: string | null;
  pending_fields_count: number;
  verified_enabled: boolean;
  verified_status: string | null;
  verified_fields_count: number;
  failed_enabled: boolean;
  failed_status: string | null;
  expired_enabled: boolean;
  expired_status: string | null;
}

export interface PodCapabilities {
  can_blind_crm_match: boolean;
  allow_strong?: boolean;
  can_send_email: boolean;
  can_send_sms: boolean;
  dispatch_block_reason?: string | null;
  native_psa_connected: boolean;
  auto_post_notes: boolean;
  lifecycle_summary?: PodLifecycleSummary;
}

export interface PodBsbScreenResponse {
  bsb: string;
  classification: 'apra_adi' | 'blocked_non_adi' | 'unknown';
  allowed: boolean;
  institution?: string | null;
  warning?: string | null;
}

export interface PsaPodTicketContextDto {
  psa_provider: string | null;
  ticket_id: string | null;
  ticket_number: string | null;
  unsaved_ticket: boolean;
  lookup_source: 'query' | 'psa_api' | 'mixed' | 'none';
  lookup_warning: string | null;
  caller_name: string | null;
  caller_email: string | null;
  caller_mobile: string | null;
  company_name: string | null;
  ticket_summary: string | null;
  tech_name: string | null;
  ticket_status?: string | null;
  ticket_type?: string | null;
  ticket_priority?: string | null;
  asset_name?: string | null;
  asset_serial?: string | null;
  site_name?: string | null;
  psa_fields?: Record<string, string>;
}

export interface PsaPodContextResponse {
  org: PodOrgInfo;
  user?: PodActorUser | null;
  capabilities: PodCapabilities;
  challenges?: SurfaceChallengeCatalogDto;
  code_origin: string;
  ticket_context: PsaPodTicketContextDto;
  ticket_requests?: VerifyRequestPublicDto[];
  active_requests?: VerifyRequestPublicDto[];
}

export interface VerifyRequestPublicDto {
  id: string;
  short_code: string;
  kind: string;
  challenge_template_id?: string | null;
  challenge_template_name?: string | null;
  status: 'pending' | 'verified' | 'failed' | 'expired' | 'cancelled';
  action_summary: string;
  recipient_label?: string | null;
  external_ref: string | null;
  confirm_url: string;
  required_strength: KycStrength;
  verified_strength?: KycStrength | null;
  receipt_hash?: string | null;
  require_medicare?: boolean;
  expected_medicare_masked?: string | null;
  expected_bsb_formatted?: string | null;
  expected_bank_institution?: string | null;
  expected_account_name?: string | null;
  amount_aud?: number | null;
  custom_fields?: VerifyRequestCustomField[] | null;
  expires_at: string;
  created_at?: string;
  updated_at?: string;
  verified_at?: string | null;
  created_by_user_id?: string | null;
  created_by_name?: string | null;
  created_by_email?: string | null;
  psa_provider?: string | null;
  psa_ticket_id?: string | null;
  psa_note_posted_at?: string | null;
  psa_note_last_error?: string | null;
}

export interface PodPaginationMeta {
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
  has_next: boolean;
  has_prev: boolean;
}

export interface PodRequestListSummary {
  total: number;
  pending: number;
  verified: number;
  bsb_verified: number;
  expired: number;
  cancelled: number;
  failed: number;
}

export interface PodHistoryRetentionMeta {
  retention_days: number;
  locked_records_count: number;
  next_plan_tier: string | null;
}

export interface ListPodRequestsResponse {
  requests: VerifyRequestPublicDto[];
  pagination: PodPaginationMeta;
  summary: PodRequestListSummary;
  retention: PodHistoryRetentionMeta;
}

export type ExtensionPanelTab = 'ticket' | 'history';

export interface ExtensionPersistedSessionState {
  orgKey: string;
  activeTab: ExtensionPanelTab;
  lastViewedRequestId: string | null;
  lastViewedTicketId: string | null;
  selectedByTicket: Record<string, string>;
  manualTicketId: string | null;
  blurbMode: 'zero_link' | 'standard';
  updatedAt: number;
}

export interface CreatePodRequestResponse {
  request: VerifyRequestPublicDto;
  copy_blurb_standard: string;
  copy_blurb_zero_link: string;
}

export interface PollPodRequestResponse {
  request: VerifyRequestPublicDto;
  psa_internal_note: string;
}

export interface NotifyPodRequestResponse {
  channel: VerifyNotificationChannel;
  recipient_masked: string;
  dispatched_at?: string;
}

export interface PostPodNoteResponse {
  posted: boolean;
  provider?: string;
  psa_internal_note?: string;
  error?: string;
}

export interface CancelPodRequestResponse {
  cancelled: boolean;
  request: VerifyRequestPublicDto;
}

export type ExtensionMessage =
  | { type: 'v23:get_active_ticket' }
  | { type: 'v23:active_ticket_changed'; context: PsaDetectedContext }
  | { type: 'v23:read_active_tab_quick_start' }
  | { type: 'v23:get_pending_quick_start' }
  | { type: 'v23:quick_start_captured'; snapshot: QuickStartSnapshot };
