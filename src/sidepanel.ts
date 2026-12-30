import {
  ExtensionApiError,
  createPodApiClient,
  pollExtensionAuth,
  startExtensionAuth,
} from './api-client.js';
import { buildCopyBlurb, formatSpokenCodePhonetic } from './blurb.js';
import {
  buildFallbackExtensionCatalog,
  getChallengeOptionKey,
  getExtensionAllowedStrengths,
  renderExtensionActionSummary,
  renderExtensionFieldValue,
  resolveExtensionBuiltinFieldMode,
  resolveSelectedExtensionChallenge,
} from './challenges.js';
import {
  VERIFY23_CORRELATION_HEADER,
  formatExtensionBugReportBundle,
  getExtensionVersion,
  getLastServerRequestId,
  getOrCreateExtensionCorrelationId,
  hydrateExtensionCorrelationId,
  subscribeExtensionCorrelationId,
  subscribeLastServerRequestId,
} from './correlation.js';
import {
  formatAustralianMedicareInput,
  maskAustralianMedicareNumber,
  normalizeAustralianMedicareNumber,
} from './medicare.js';
import { detectPsaContextFromUrl, isSameDetectedContext } from './psa-url-detector.js';
import { parseQuickStartFromClipboardText } from './quick-start-extractor.js';
import {
  COMPOSE_SELECTION_SENTINEL,
  buildOrgSessionKey,
  createDefaultSessionState,
  formatRelativeTime,
  getOtherPendingRequests,
  getVerifyKindLabel,
  getVerifyStatusLabel,
  isEffectivelyPending,
  mergeRequestIntoList,
  recordTicketSelection,
  resolveInitialRequestForTicket,
  upsertActivePendingList,
} from './session-state.js';
import {
  DEFAULT_VERIFY_ORIGIN,
  clearLocalExtensionSession,
  ensureOriginHostPermission,
  hasConfiguredAuth,
  loadExtensionConfig,
  loadExtensionSessionState,
  normalizeVerifyAppOrigin,
  requestQuickStartHostPermission,
  saveExtensionSessionState,
  saveLocalExtensionConfig,
} from './storage.js';
import {
  MAX_VERIFY_CUSTOM_FIELDS,
  MAX_VERIFY_CUSTOM_FIELD_LABEL_CHARS,
  MAX_VERIFY_CUSTOM_FIELD_VALUE_CHARS,
  type ExtensionConfig,
  type ExtensionMessage,
  type ExtensionPanelTab,
  type ExtensionPersistedSessionState,
  type KycStrength,
  type PodActorUser,
  type PodBsbScreenResponse,
  type PodCapabilities,
  type PodHistoryRetentionMeta,
  type PodOrgInfo,
  type PodPaginationMeta,
  type PodRequestListSummary,
  type PsaDetectedContext,
  type PsaPodTicketContextDto,
  type QuickStartReadResponse,
  type QuickStartSnapshot,
  type SurfaceChallengeCatalogDto,
  type SurfaceChallengeOption,
  type VerifyRequestCustomField,
  type VerifyRequestKind,
  type VerifyRequestPublicDto,
} from './types.js';

interface CustomFieldDraft {
  id: string;
  label: string;
  value: string;
  placeholder?: string | null;
  required?: boolean;
  lockedLabel?: boolean;
  lockedValue?: boolean;
  sourceBadge?: string | null;
  autofillValue?: string | null;
}

const HIGH_RISK_CUSTOM_FIELD_PRESETS: readonly { label: string; placeholder: string }[] = [
  { label: 'Matter / Property', placeholder: '42 Cremorne Rd — Settlement #4418' },
  { label: 'Payee / Counterparty', placeholder: 'Acme Holdings Pty Ltd' },
  { label: 'Target System / Role', placeholder: 'M365 Global Admin · Prod Tenant' },
  { label: 'Effective Date', placeholder: '2026-07-01' },
  { label: 'Approver Role', placeholder: 'Managing Partner / Director' },
];

const BANK_LABEL_HINT_RE = /\b(bsb|bank|iban|account\s*(no|num|number))\b/i;

let customFieldSeq = 0;
function createCustomFieldDraft(
  label = '',
  value = '',
  opts?: {
    placeholder?: string | null;
    required?: boolean;
    lockedLabel?: boolean;
    lockedValue?: boolean;
    sourceBadge?: string | null;
    autofillValue?: string | null;
  },
): CustomFieldDraft {
  customFieldSeq += 1;
  return {
    id: `cf_${customFieldSeq}`,
    label,
    value,
    placeholder: opts?.placeholder ?? null,
    required: Boolean(opts?.required),
    lockedLabel: Boolean(opts?.lockedLabel),
    lockedValue: Boolean(opts?.lockedValue),
    sourceBadge: opts?.sourceBadge ?? null,
    autofillValue: opts?.autofillValue ?? null,
  };
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

const el = {
  cidWrap: byId<HTMLDivElement>('cid-wrap'),
  btnCidTrigger: byId<HTMLButtonElement>('btn-cid-trigger'),
  headerPsaPill: byId<HTMLSpanElement>('header-psa-pill'),
  cidTriggerVer: byId<HTMLSpanElement>('cid-trigger-ver'),
  cidTriggerCode: byId<HTMLSpanElement>('cid-trigger-code'),
  cidPopover: byId<HTMLDivElement>('cid-popover'),
  cidPopVer: byId<HTMLSpanElement>('cid-pop-ver'),
  btnCidClose: byId<HTMLButtonElement>('btn-cid-close'),
  cidPopValue: byId<HTMLDivElement>('cid-pop-value'),
  btnCidCopyId: byId<HTMLButtonElement>('btn-cid-copy-id'),
  cidMetaHost: byId<HTMLElement>('cid-meta-host'),
  cidMetaRoute: byId<HTMLElement>('cid-meta-route'),
  cidMetaHeader: byId<HTMLElement>('cid-meta-header'),
  cidMetaReqRow: byId<HTMLDivElement>('cid-meta-req-row'),
  cidMetaReqId: byId<HTMLElement>('cid-meta-req-id'),
  btnCidCopyBundle: byId<HTMLButtonElement>('btn-cid-copy-bundle'),
  btnRefresh: byId<HTMLButtonElement>('btn-refresh'),
  btnSettings: byId<HTMLButtonElement>('btn-settings'),
  bannerError: byId<HTMLDivElement>('banner-error'),
  bannerNotice: byId<HTMLDivElement>('banner-notice'),
  bannerTicketSwitch: byId<HTMLDivElement>('banner-ticket-switch'),
  ticketSwitchText: byId<HTMLSpanElement>('ticket-switch-text'),
  btnSwitchTicket: byId<HTMLButtonElement>('btn-switch-ticket'),

  viewSettings: byId<HTMLElement>('view-settings'),
  managedPolicyBanner: byId<HTMLDivElement>('managed-policy-banner'),
  signedInAccountBox: byId<HTMLDivElement>('signed-in-account-box'),
  accountUserName: byId<HTMLDivElement>('account-user-name'),
  accountUserMeta: byId<HTMLDivElement>('account-user-meta'),
  btnSwitchWorkspace: byId<HTMLButtonElement>('btn-switch-workspace'),
  btnSignOut: byId<HTMLButtonElement>('btn-sign-out'),
  signinPrimaryBox: byId<HTMLDivElement>('signin-primary-box'),
  btnSignInVerify: byId<HTMLButtonElement>('btn-sign-in-verify'),
  signinPendingBox: byId<HTMLDivElement>('signin-pending-box'),
  btnReopenSignin: byId<HTMLButtonElement>('btn-reopen-signin'),
  btnCancelSignin: byId<HTMLButtonElement>('btn-cancel-signin'),
  formSettings: byId<HTMLFormElement>('form-settings'),
  inputOrgSlug: byId<HTMLInputElement>('input-org-slug'),
  inputAppOrigin: byId<HTMLInputElement>('input-app-origin'),
  btnSaveSettings: byId<HTMLButtonElement>('btn-save-settings'),
  btnCancelSettings: byId<HTMLButtonElement>('btn-cancel-settings'),
  btnOpenPsaConsole: byId<HTMLButtonElement>('btn-open-psa-console'),

  viewMain: byId<HTMLElement>('view-main'),
  tabTicket: byId<HTMLButtonElement>('tab-ticket'),
  tabTicketBadge: byId<HTMLSpanElement>('tab-ticket-badge'),
  tabHistory: byId<HTMLButtonElement>('tab-history'),
  tabHistoryPendingBadge: byId<HTMLSpanElement>('tab-history-pending-badge'),
  bannerOtherPending: byId<HTMLElement>('banner-other-pending'),
  otherPendingTitle: byId<HTMLSpanElement>('other-pending-title'),
  btnViewAllActive: byId<HTMLButtonElement>('btn-view-all-active'),
  otherPendingList: byId<HTMLDivElement>('other-pending-list'),
  panelTicket: byId<HTMLDivElement>('panel-ticket'),

  orgRibbon: byId<HTMLDivElement>('org-ribbon'),
  orgLogoImg: byId<HTMLImageElement>('org-logo-img'),
  orgMonogram: byId<HTMLSpanElement>('org-monogram'),
  orgNameText: byId<HTMLDivElement>('org-name-text'),
  orgPlanText: byId<HTMLDivElement>('org-plan-text'),
  orgKybBadge: byId<HTMLSpanElement>('org-kyb-badge'),

  callerAvatar: byId<HTMLSpanElement>('caller-avatar'),
  ticketBadge: byId<HTMLDivElement>('ticket-badge'),
  ticketCompany: byId<HTMLDivElement>('ticket-company'),
  btnToggleManualTicket: byId<HTMLButtonElement>('btn-toggle-manual-ticket'),
  formManualTicket: byId<HTMLFormElement>('form-manual-ticket'),
  inputManualTicketId: byId<HTMLInputElement>('input-manual-ticket-id'),
  lifecycleStrip: byId<HTMLDivElement>('lifecycle-strip'),
  ticketWarning: byId<HTMLDivElement>('ticket-warning'),

  qsBar: byId<HTMLDivElement>('qs-bar'),
  qsHintText: byId<HTMLSpanElement>('qs-hint-text'),
  btnQsReadTab: byId<HTMLButtonElement>('btn-qs-read-tab'),
  btnQsSmartPaste: byId<HTMLButtonElement>('btn-qs-smart-paste'),
  qsPolicyDisabled: byId<HTMLDivElement>('qs-policy-disabled'),
  qsPermissionBox: byId<HTMLDivElement>('qs-permission-box'),
  qsPermissionText: byId<HTMLDivElement>('qs-permission-text'),
  btnQsGrantOrigin: byId<HTMLButtonElement>('btn-qs-grant-origin'),
  btnQsDismissPerm: byId<HTMLButtonElement>('btn-qs-dismiss-perm'),
  qsPasteDrawer: byId<HTMLDivElement>('qs-paste-drawer'),
  inputQsPaste: byId<HTMLTextAreaElement>('input-qs-paste'),
  btnQsApplyPaste: byId<HTMLButtonElement>('btn-qs-apply-paste'),
  btnQsCancelPaste: byId<HTMLButtonElement>('btn-qs-cancel-paste'),
  qsPrefillBanner: byId<HTMLDivElement>('qs-prefill-banner'),
  qsPrefillSummary: byId<HTMLSpanElement>('qs-prefill-summary'),
  btnQsClear: byId<HTMLButtonElement>('btn-qs-clear'),
  qsRedactionPill: byId<HTMLDivElement>('qs-redaction-pill'),
  qsAltChips: byId<HTMLDivElement>('qs-alt-chips'),

  cardTicketChecks: byId<HTMLElement>('card-ticket-checks'),
  ticketChecksHeading: byId<HTMLSpanElement>('ticket-checks-heading'),
  ticketChecksSummary: byId<HTMLSpanElement>('ticket-checks-summary'),
  btnTicketNewVerify: byId<HTMLButtonElement>('btn-ticket-new-verify'),
  ticketChecksList: byId<HTMLDivElement>('ticket-checks-list'),

  cardLoading: byId<HTMLElement>('card-loading'),
  cardComposer: byId<HTMLElement>('card-composer'),
  challengeTabs: byId<HTMLDivElement>('challenge-tabs'),
  challengePolicyBanner: byId<HTMLDivElement>('challenge-policy-banner'),
  challengeEmptyBanner: byId<HTMLDivElement>('challenge-empty-banner'),
  formCompose: byId<HTMLFormElement>('form-compose'),
  fieldActionSummary: byId<HTMLLabelElement>('field-action-summary'),
  labelActionSummary: byId<HTMLSpanElement>('label-action-summary'),
  inputActionSummary: byId<HTMLInputElement>('input-action-summary'),
  fieldExternalRef: byId<HTMLLabelElement>('field-external-ref'),
  inputExternalRef: byId<HTMLInputElement>('input-external-ref'),
  fieldCallerName: byId<HTMLLabelElement>('field-caller-name'),
  labelCallerName: byId<HTMLSpanElement>('label-caller-name'),
  inputCallerName: byId<HTMLInputElement>('input-caller-name'),
  rowContactFields: byId<HTMLDivElement>('row-contact-fields'),
  fieldCallerEmail: byId<HTMLLabelElement>('field-caller-email'),
  labelCallerEmail: byId<HTMLSpanElement>('label-caller-email'),
  inputCallerEmail: byId<HTMLInputElement>('input-caller-email'),
  fieldCallerMobile: byId<HTMLLabelElement>('field-caller-mobile'),
  labelCallerMobile: byId<HTMLSpanElement>('label-caller-mobile'),
  inputCallerMobile: byId<HTMLInputElement>('input-caller-mobile'),

  bsbFields: byId<HTMLDivElement>('bsb-fields'),
  inputBsb: byId<HTMLInputElement>('input-bsb'),
  bsbScreenResult: byId<HTMLDivElement>('bsb-screen-result'),
  inputAccountNumber: byId<HTMLInputElement>('input-account-number'),
  inputAccountName: byId<HTMLInputElement>('input-account-name'),
  fieldBsbAmount: byId<HTMLLabelElement>('field-bsb-amount'),
  labelBsbAmount: byId<HTMLSpanElement>('label-bsb-amount'),
  inputBsbAmount: byId<HTMLInputElement>('input-bsb-amount'),
  inputLockBank: byId<HTMLInputElement>('input-lock-bank'),
  labelLockBankNote: byId<HTMLSpanElement>('label-lock-bank-note'),
  bsbLockHint: byId<HTMLDivElement>('bsb-lock-hint'),

  actionFields: byId<HTMLDivElement>('action-fields'),
  fieldActionAmount: byId<HTMLLabelElement>('field-action-amount'),
  labelActionAmount: byId<HTMLSpanElement>('label-action-amount'),
  inputActionAmount: byId<HTMLInputElement>('input-action-amount'),
  customFieldsSection: byId<HTMLDivElement>('custom-fields-section'),
  customFieldsCount: byId<HTMLSpanElement>('custom-fields-count'),
  btnAddCustomField: byId<HTMLButtonElement>('btn-add-custom-field'),
  customFieldPresets: byId<HTMLDivElement>('custom-field-presets'),
  customFieldsList: byId<HTMLDivElement>('custom-fields-list'),
  customFieldsBankWarn: byId<HTMLDivElement>('custom-fields-bank-warn'),
  btnSwitchToBsb: byId<HTMLButtonElement>('btn-switch-to-bsb'),

  patientFields: byId<HTMLDivElement>('patient-fields'),
  badgeMedicareTier: byId<HTMLSpanElement>('badge-medicare-tier'),
  inputMedicareNumber: byId<HTMLInputElement>('input-medicare-number'),
  inputMedicareIrn: byId<HTMLInputElement>('input-medicare-irn'),
  medicareCheckBanner: byId<HTMLDivElement>('medicare-check-banner'),
  labelPatientBirth: byId<HTMLSpanElement>('label-patient-birth'),
  badgeBirthTier: byId<HTMLSpanElement>('badge-birth-tier'),
  inputPatientBirth: byId<HTMLInputElement>('input-patient-birth'),
  patientUpgradeHint: byId<HTMLDivElement>('patient-upgrade-hint'),

  fieldStrength: byId<HTMLLabelElement>('field-strength'),
  selectStrength: byId<HTMLSelectElement>('select-strength'),
  optStrengthLite: byId<HTMLOptionElement>('opt-strength-lite'),
  optStrengthStandard: byId<HTMLOptionElement>('opt-strength-standard'),
  optStrengthStrong: byId<HTMLOptionElement>('opt-strength-strong'),
  btnGenerateCode: byId<HTMLButtonElement>('btn-generate-code'),
  btnGenerateLabel: byId<HTMLSpanElement>('btn-generate-label'),
  composerFootnote: byId<HTMLDivElement>('composer-footnote'),

  cardActive: byId<HTMLElement>('card-active'),
  activeOriginBar: byId<HTMLDivElement>('active-origin-bar'),
  btnActiveBack: byId<HTMLButtonElement>('btn-active-back'),
  activeOriginTicket: byId<HTMLSpanElement>('active-origin-ticket'),
  activeStatusPill: byId<HTMLSpanElement>('active-status-pill'),
  btnCancelCheck: byId<HTMLButtonElement>('btn-cancel-check'),
  btnNewCheck: byId<HTMLButtonElement>('btn-new-check'),
  activeMetaBlock: byId<HTMLDivElement>('active-meta-block'),
  activeSummaryText: byId<HTMLDivElement>('active-summary-text'),
  activeMetaLine: byId<HTMLDivElement>('active-meta-line'),
  activeCodeBox: byId<HTMLDivElement>('active-code-box'),
  codeDomainHint: byId<HTMLDivElement>('code-domain-hint'),
  activeShortCode: byId<HTMLDivElement>('active-short-code'),
  activePhonetic: byId<HTMLDivElement>('active-phonetic'),
  activeCodeActions: byId<HTMLDivElement>('active-code-actions'),
  activeBlurbToggle: byId<HTMLDivElement>('active-blurb-toggle'),
  callScriptBox: byId<HTMLDivElement>('call-script-box'),
  callScriptText: byId<HTMLSpanElement>('call-script-text'),
  activeDetailsStrip: byId<HTMLDivElement>('active-details-strip'),
  btnCopyCode: byId<HTMLButtonElement>('btn-copy-code'),
  btnCopyBlurb: byId<HTMLButtonElement>('btn-copy-blurb'),
  btnModeZeroLink: byId<HTMLButtonElement>('btn-mode-zerolink'),
  btnModeStandard: byId<HTMLButtonElement>('btn-mode-standard'),

  boxVerified: byId<HTMLDivElement>('box-verified'),
  verifiedHeading: byId<HTMLDivElement>('verified-heading'),
  verifiedHash: byId<HTMLDivElement>('verified-hash'),
  verifiedNoteStatus: byId<HTMLDivElement>('verified-note-status'),
  btnCopyReceipt: byId<HTMLButtonElement>('btn-copy-receipt'),
  btnPostNote: byId<HTMLButtonElement>('btn-post-note'),
  btnOpenHistoryWeb: byId<HTMLButtonElement>('btn-open-history-web'),
  boxFailed: byId<HTMLDivElement>('box-failed'),
  boxTerminalInactive: byId<HTMLDivElement>('box-terminal-inactive'),
  terminalInactiveText: byId<HTMLDivElement>('terminal-inactive-text'),
  btnRerunVerify: byId<HTMLButtonElement>('btn-rerun-verify'),

  boxDispatch: byId<HTMLDivElement>('box-dispatch'),
  btnToggleEmail: byId<HTMLButtonElement>('btn-toggle-email'),
  btnToggleSms: byId<HTMLButtonElement>('btn-toggle-sms'),
  dispatchBlockReason: byId<HTMLDivElement>('dispatch-block-reason'),
  formDispatchEmail: byId<HTMLFormElement>('form-dispatch-email'),
  inputDispatchEmail: byId<HTMLInputElement>('input-dispatch-email'),
  btnSendEmail: byId<HTMLButtonElement>('btn-send-email'),
  formDispatchSms: byId<HTMLFormElement>('form-dispatch-sms'),
  inputDispatchSms: byId<HTMLInputElement>('input-dispatch-sms'),
  btnSendSms: byId<HTMLButtonElement>('btn-send-sms'),

  panelHistory: byId<HTMLElement>('panel-history'),
  historySubtitle: byId<HTMLDivElement>('history-subtitle'),
  inputHistorySearch: byId<HTMLInputElement>('input-history-search'),
  historyFilters: byId<HTMLDivElement>('history-filters'),
  btnHistoryFilterTicket: byId<HTMLButtonElement>('btn-history-filter-ticket'),
  historyLoading: byId<HTMLDivElement>('history-loading'),
  historyEmpty: byId<HTMLDivElement>('history-empty'),
  historyList: byId<HTMLDivElement>('history-list'),
  historyFooter: byId<HTMLDivElement>('history-footer'),
  historyCountLabel: byId<HTMLSpanElement>('history-count-label'),
  btnHistoryLoadMore: byId<HTMLButtonElement>('btn-history-load-more'),
  historyRetentionNote: byId<HTMLDivElement>('history-retention-note'),

  footerOrgBadge: byId<HTMLSpanElement>('footer-org-badge'),
};

const presetButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('.v23x-chip-btn[data-preset-label]'),
);
const historyFilterButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-history-filter]'),
);

type HistoryFilterMode = 'all' | 'pending' | 'verified' | 'ticket';

interface SidePanelState {
  config: ExtensionConfig;
  settingsOpen: boolean;
  activeTab: ExtensionPanelTab;
  session: ExtensionPersistedSessionState;
  signInPending: {
    appOrigin: string;
    handoffId: string;
    pollSecret: string;
    authorizeUrl: string;
  } | null;
  detectedContext: PsaDetectedContext;
  pendingDetectedContext: PsaDetectedContext | null;
  manualTicketId: string | null;
  loading: boolean;
  org: PodOrgInfo | null;
  actorUser: PodActorUser | null;
  caps: PodCapabilities | null;
  challenges: SurfaceChallengeCatalogDto | null;
  selectedOptionKey: string | null;
  codeOrigin: string;
  ticketCtx: PsaPodTicketContextDto | null;
  ticketRequests: VerifyRequestPublicDto[];
  activePendingRequests: VerifyRequestPublicDto[];
  psaPopulated: {
    caller_name: boolean;
    expected_email: boolean;
    expected_mobile: boolean;
  };
  selectedKind: VerifyRequestKind;
  bsbScreen: PodBsbScreenResponse | null;
  customFields: CustomFieldDraft[];
  activeRequest: VerifyRequestPublicDto | null;
  activeReturnTarget: 'none' | 'history' | 'ticket';
  psaInternalNote: string;
  blurbMode: 'zero_link' | 'standard';
  dispatchMode: 'none' | 'email' | 'sms';
  historyFilter: HistoryFilterMode;
  historySearch: string;
  historyLoading: boolean;
  historyItems: VerifyRequestPublicDto[];
  historyPagination: PodPaginationMeta | null;
  historySummary: PodRequestListSummary | null;
  historyRetention: PodHistoryRetentionMeta | null;
  historyPage: number;
  historyLoadedOnce: boolean;
  quickStartSnapshot: QuickStartSnapshot | null;
  quickStartPasteOpen: boolean;
  quickStartPendingOrigin: string | null;
  quickStartPermissionMsg: string | null;
}

const state: SidePanelState = {
  config: {
    appOrigin: DEFAULT_VERIFY_ORIGIN,
    orgSlug: '',
    extensionToken: '',
    userDisplayName: '',
    userEmail: '',
    allowQuickStartTabRead: true,
    managedFields: { appOrigin: false, orgSlug: false, allowQuickStartTabRead: false },
  },
  settingsOpen: false,
  activeTab: 'ticket',
  session: createDefaultSessionState(''),
  signInPending: null,
  detectedContext: detectPsaContextFromUrl(null),
  pendingDetectedContext: null,
  manualTicketId: null,
  loading: false,
  org: null,
  actorUser: null,
  caps: null,
  challenges: null,
  selectedOptionKey: 'builtin:caller_verify',
  codeOrigin: 'https://23verify.com.au',
  ticketCtx: null,
  ticketRequests: [],
  activePendingRequests: [],
  psaPopulated: {
    caller_name: false,
    expected_email: false,
    expected_mobile: false,
  },
  selectedKind: 'caller_verify',
  bsbScreen: null,
  customFields: [],
  activeRequest: null,
  activeReturnTarget: 'none',
  psaInternalNote: '',
  blurbMode: 'zero_link',
  dispatchMode: 'none',
  historyFilter: 'all',
  historySearch: '',
  historyLoading: false,
  historyItems: [],
  historyPagination: null,
  historySummary: null,
  historyRetention: null,
  historyPage: 1,
  historyLoadedOnce: false,
  quickStartSnapshot: null,
  quickStartPasteOpen: false,
  quickStartPendingOrigin: null,
  quickStartPermissionMsg: null,
};

let pollTimer: number | null = null;
let pollInFlight = false;
let signInPollTimer: number | null = null;
let noticeTimer: number | null = null;
let bsbScreenTimer: number | null = null;
let historySearchTimer: number | null = null;
let cidCopyTimer: number | null = null;
let cidPopoverOpen = false;
let cidCopiedTarget: 'id' | 'bundle' | null = null;
let contextLoadSeq = 0;
let historyLoadSeq = 0;

function getTraceHost(): string {
  try {
    return new URL(state.config.appOrigin || DEFAULT_VERIFY_ORIGIN).host;
  } catch {
    return 'www.23verify.com.au';
  }
}

function getTraceRoute(): string {
  const hasAuth = hasConfiguredAuth(state.config);
  if (state.settingsOpen || !hasAuth) return '/sidepanel/settings';
  if (state.activeTab === 'history') return '/sidepanel/history';
  return state.activeRequest ? '/sidepanel/ticket/active' : '/sidepanel/ticket';
}

function renderCorrelationTrace(): void {
  const ver = getExtensionVersion();
  const cid = getOrCreateExtensionCorrelationId();
  const reqId = getLastServerRequestId();
  const host = getTraceHost();
  const route = getTraceRoute();

  el.cidTriggerVer.textContent = ver;
  el.cidTriggerCode.textContent = cid;
  el.btnCidTrigger.dataset.correlationId = cid;
  el.btnCidTrigger.title = `Bug tracking correlation ID (${ver} / ${cid}) — click to inspect or copy`;
  el.btnCidTrigger.setAttribute('aria-label', `Correlation ID ${ver} / ${cid}, inspect or copy`);
  el.btnCidTrigger.setAttribute('aria-expanded', cidPopoverOpen ? 'true' : 'false');
  el.btnCidTrigger.classList.toggle('is-open', cidPopoverOpen);
  el.cidPopover.classList.toggle('is-hidden', !cidPopoverOpen);

  el.cidPopVer.textContent = ver;
  el.cidPopValue.textContent = cid;
  el.cidMetaHost.textContent = host;
  el.cidMetaHost.title = host;
  el.cidMetaRoute.textContent = route;
  el.cidMetaRoute.title = route;
  el.cidMetaHeader.textContent = VERIFY23_CORRELATION_HEADER;

  if (reqId) {
    el.cidMetaReqRow.classList.remove('is-hidden');
    el.cidMetaReqId.textContent = reqId;
    el.cidMetaReqId.title = reqId;
  } else {
    el.cidMetaReqRow.classList.add('is-hidden');
    el.cidMetaReqId.textContent = '';
  }

  el.btnCidCopyId.classList.toggle('is-copied', cidCopiedTarget === 'id');
  el.btnCidCopyId.textContent = cidCopiedTarget === 'id' ? '✓ Copied' : 'Copy ID';
  el.btnCidCopyBundle.classList.toggle('is-copied', cidCopiedTarget === 'bundle');
  el.btnCidCopyBundle.textContent =
    cidCopiedTarget === 'bundle' ? '✓ Bug Bundle Copied' : 'Copy Bug Bundle';
}

function setCidPopoverOpen(next: boolean): void {
  cidPopoverOpen = next;
  renderCorrelationTrace();
}

function copyCidWithFeedback(kind: 'id' | 'bundle', text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
  cidCopiedTarget = kind;
  renderCorrelationTrace();
  if (cidCopyTimer !== null) {
    window.clearTimeout(cidCopyTimer);
  }
  cidCopyTimer = window.setTimeout(() => {
    cidCopiedTarget = null;
    cidCopyTimer = null;
    renderCorrelationTrace();
  }, 1800);
}

function computeInitials(name: string | null | undefined, fallback: string): string {
  const parts = (name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

function isKybVerifiedOrg(): boolean {
  const tier = state.org?.verification_tier;
  return tier === 'kyb_verified' || tier === 'regulated_enterprise';
}

function isRegulatedOrg(): boolean {
  return state.org?.verification_tier === 'regulated_enterprise';
}

function canUseStrongStrength(): boolean {
  if (typeof state.caps?.allow_strong === 'boolean') return state.caps.allow_strong;
  const plan = state.org?.plan_tier;
  return plan === 'business' || plan === 'agency' || plan === 'enterprise';
}

function setError(message: string | null): void {
  if (!message) {
    el.bannerError.classList.add('is-hidden');
    el.bannerError.textContent = '';
    return;
  }
  el.bannerError.textContent = message;
  el.bannerError.classList.remove('is-hidden');
}

function setNotice(message: string | null, autoHideMs = 4000): void {
  if (noticeTimer !== null) {
    window.clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  if (!message) {
    el.bannerNotice.classList.add('is-hidden');
    el.bannerNotice.textContent = '';
    return;
  }
  el.bannerNotice.textContent = message;
  el.bannerNotice.classList.remove('is-hidden');
  if (autoHideMs > 0) {
    noticeTimer = window.setTimeout(() => {
      el.bannerNotice.classList.add('is-hidden');
      el.bannerNotice.textContent = '';
    }, autoHideMs);
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function stopSignInPolling(): void {
  if (signInPollTimer !== null) {
    window.clearInterval(signInPollTimer);
    signInPollTimer = null;
  }
}

function getEffectiveTicketId(): string | null {
  return state.manualTicketId || state.detectedContext.ticketId || null;
}

function getClient() {
  return createPodApiClient({
    appOrigin: state.config.appOrigin,
    extensionToken: state.config.extensionToken,
    orgSlug: state.config.orgSlug || undefined,
  });
}

function populateSettingsForm(): void {
  const { config } = state;
  el.inputOrgSlug.value = config.orgSlug;
  el.inputOrgSlug.disabled = config.managedFields.orgSlug;
  el.inputAppOrigin.value = config.appOrigin;
  el.inputAppOrigin.disabled = config.managedFields.appOrigin;

  const anyManaged = config.managedFields.appOrigin || config.managedFields.orgSlug;
  el.managedPolicyBanner.classList.toggle('is-hidden', !anyManaged);

  const isSignedInAsTech = Boolean(config.extensionToken);
  const isWaitingSignIn = Boolean(state.signInPending);

  el.signedInAccountBox.classList.toggle('is-hidden', !isSignedInAsTech || isWaitingSignIn);
  if (isSignedInAsTech) {
    el.accountUserName.textContent =
      state.actorUser?.display_name || config.userDisplayName || '23Verify Operator';
    const emailPart = state.actorUser?.email || config.userEmail;
    const orgPart = state.org?.name || config.orgSlug;
    el.accountUserMeta.textContent = [emailPart, orgPart].filter(Boolean).join(' · ');
  }

  el.signinPrimaryBox.classList.toggle('is-hidden', isSignedInAsTech || isWaitingSignIn);
  el.signinPendingBox.classList.toggle('is-hidden', !isWaitingSignIn);
  el.btnCancelSettings.classList.toggle('is-hidden', !hasConfiguredAuth(config));
}

function renderBsbScreen(): void {
  const res = state.bsbScreen;
  if (!res || state.selectedKind !== 'bsb_verify') {
    el.bsbScreenResult.classList.add('is-hidden');
    el.bsbScreenResult.textContent = '';
    return;
  }
  if (res.classification === 'apra_adi') {
    el.bsbScreenResult.className = 'v23x-bsb-pill is-adi';
    el.bsbScreenResult.textContent = `✓ APRA ADI Verified: ${res.institution || res.bsb}`;
  } else if (res.classification === 'blocked_non_adi') {
    el.bsbScreenResult.className = 'v23x-bsb-pill is-blocked';
    el.bsbScreenResult.textContent = `⚠ Non-ADI Wallet Warning: ${res.warning || res.institution || res.bsb}`;
  } else {
    el.bsbScreenResult.className = 'v23x-bsb-pill is-unknown';
    el.bsbScreenResult.textContent = `Unrecognised BSB (${res.bsb}) — verify carefully before paying.`;
  }
}

function renderBsbLockControl(): void {
  const isKyb = isKybVerifiedOrg();
  const hasBsbAndAccount = Boolean(el.inputBsb.value.trim() && el.inputAccountNumber.value.trim());
  const canLock = isKyb && hasBsbAndAccount;
  el.inputLockBank.disabled = !canLock;
  if (!canLock) el.inputLockBank.checked = false;

  if (!isKyb) {
    el.labelLockBankNote.textContent = ' — Requires KYB Verified org';
  } else if (!hasBsbAndAccount) {
    el.labelLockBankNote.textContent = ' — Enter BSB & account number';
  } else {
    el.labelLockBankNote.textContent = '';
  }

  el.bsbLockHint.textContent = el.inputLockBank.checked
    ? 'Personal payee mode: 23Pass™ verifies the recipient’s own APRA retail bank account matches this BSB & account number (payroll / sole trader / personal refund).'
    : 'Supplier/business default: screens BSB & seals bank details into the SHA-256 receipt without requiring the caller’s personal bank to match.';
}

function renderMedicareValidation(): void {
  const raw = el.inputMedicareNumber.value.trim();
  const canBlind = Boolean(state.caps?.can_blind_crm_match);
  el.inputMedicareIrn.disabled = !canBlind || !raw;
  if (!raw || state.selectedKind !== 'patient_verify') {
    el.medicareCheckBanner.classList.add('is-hidden');
    el.medicareCheckBanner.textContent = '';
    return;
  }
  const res = normalizeAustralianMedicareNumber(raw);
  if (res.ok) {
    const irn = el.inputMedicareIrn.value.trim() || null;
    const masked = maskAustralianMedicareNumber(res.digits10, irn);
    el.medicareCheckBanner.className = 'v23x-bsb-pill is-adi';
    el.medicareCheckBanner.textContent = `✓ Services Australia Mod-10 Valid (${masked} · Issue #${res.issueNumber}) — sealed AES-256-GCM, APP 9 safe.`;
  } else {
    el.medicareCheckBanner.className = 'v23x-bsb-pill is-blocked';
    el.medicareCheckBanner.textContent = `⚠ ${res.reason}`;
  }
}

function renderPatientFields(): void {
  const canBlind = Boolean(state.caps?.can_blind_crm_match);
  const regulated = isRegulatedOrg();

  el.inputMedicareNumber.disabled = !canBlind;
  el.inputPatientBirth.disabled = !canBlind;
  el.badgeMedicareTier.classList.toggle('is-hidden', canBlind);
  el.badgeBirthTier.classList.toggle('is-hidden', canBlind);
  el.patientUpgradeHint.classList.toggle('is-hidden', canBlind);

  el.labelPatientBirth.textContent = regulated
    ? 'Exact DOB (YYYY-MM-DD, Regulated)'
    : 'Patient Birth Month (YYYY-MM)';
  el.inputPatientBirth.placeholder = regulated ? '1988-05-14' : '1988-05';
  renderMedicareValidation();
}

function getEffectiveCatalog(): SurfaceChallengeCatalogDto {
  return state.challenges ?? buildFallbackExtensionCatalog(state.caps);
}

function getSelectedOption(): SurfaceChallengeOption | null {
  return resolveSelectedExtensionChallenge(getEffectiveCatalog(), state.selectedOptionKey);
}

function isAdHocCustomFieldsAllowed(): boolean {
  const catalog = getEffectiveCatalog();
  const activeOpt = getSelectedOption();
  if (activeOpt?.type === 'custom') {
    return activeOpt.allow_ad_hoc_custom_fields;
  }
  return catalog.policy.allow_ad_hoc_custom_fields;
}

function updateCustomFieldsMeta(): void {
  const catalog = getEffectiveCatalog();
  const adHocAllowed = isAdHocCustomFieldsAllowed();
  const filled = state.customFields.filter(
    (f) => f.label.trim().length > 0 && f.value.trim().length > 0,
  ).length;
  el.customFieldsCount.textContent = `CUSTOM FIELDS (${state.customFields.length}/${MAX_VERIFY_CUSTOM_FIELDS}${filled > 0 ? ` · ${filled} filled` : ''})`;
  el.btnAddCustomField.classList.toggle('is-hidden', !adHocAllowed);
  el.btnAddCustomField.disabled = !adHocAllowed || state.customFields.length >= MAX_VERIFY_CUSTOM_FIELDS;
  el.customFieldPresets.classList.toggle('is-hidden', !adHocAllowed);

  const canFillEmpty = state.customFields.some((f) => !f.label.trim() && !f.value.trim());
  for (const chip of presetButtons) {
    const presetLabel = chip.dataset.presetLabel ?? '';
    const alreadyAdded = state.customFields.some(
      (f) => f.label.trim().toLowerCase() === presetLabel.toLowerCase(),
    );
    const atCap = state.customFields.length >= MAX_VERIFY_CUSTOM_FIELDS && !canFillEmpty;
    chip.classList.toggle('is-selected', alreadyAdded);
    chip.disabled = !adHocAllowed || alreadyAdded || atCap;
    chip.textContent = `${alreadyAdded ? '✓' : '+'} ${presetLabel}`;
  }

  const hasBankHint = state.customFields.some((f) => BANK_LABEL_HINT_RE.test(f.label));
  el.customFieldsBankWarn.classList.toggle('is-hidden', !hasBankHint);
  el.btnSwitchToBsb.classList.toggle('is-hidden', catalog.bank_disallowed);
}

function renderCustomFieldsList(): void {
  el.customFieldsList.replaceChildren();
  const adHocAllowed = isAdHocCustomFieldsAllowed();

  for (const field of state.customFields) {
    const item = document.createElement('div');
    item.className = 'v23x-custom-item';

    const row = document.createElement('div');
    row.className = 'v23x-custom-row';
    row.dataset.fieldId = field.id;

    const presetMatch = HIGH_RISK_CUSTOM_FIELD_PRESETS.find(
      (p) => p.label.toLowerCase() === field.label.trim().toLowerCase(),
    );

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'v23x-input';
    labelInput.maxLength = MAX_VERIFY_CUSTOM_FIELD_LABEL_CHARS;
    labelInput.placeholder = 'Label (e.g. Target UPN)';
    labelInput.setAttribute('aria-label', 'Custom field label');
    labelInput.value = field.label;
    labelInput.readOnly = Boolean(field.lockedLabel && !adHocAllowed);

    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'v23x-input';
    valueInput.maxLength = MAX_VERIFY_CUSTOM_FIELD_VALUE_CHARS;
    valueInput.placeholder =
      field.placeholder ?? presetMatch?.placeholder ?? (field.required ? 'Required value' : 'Value shown to caller');
    valueInput.setAttribute('aria-label', 'Custom field value');
    valueInput.required = Boolean(field.required);
    valueInput.readOnly = Boolean(field.lockedValue);
    valueInput.value = field.value;

    let sourceTextEl: HTMLSpanElement | null = null;
    let resetBtnEl: HTMLButtonElement | null = null;

    const syncAutofillTag = (): void => {
      if (!field.sourceBadge || !sourceTextEl) return;
      const edited =
        field.autofillValue !== null &&
        field.autofillValue !== undefined &&
        field.value !== field.autofillValue;
      sourceTextEl.textContent = edited
        ? `Edited (from ${field.sourceBadge})`
        : `Auto-filled · ${field.sourceBadge}${field.lockedValue ? ' (locked)' : ''}`;
      if (resetBtnEl) {
        resetBtnEl.classList.toggle('is-hidden', !edited || Boolean(field.lockedValue));
      }
    };

    labelInput.addEventListener('input', () => {
      field.label = labelInput.value;
      const nextPreset = HIGH_RISK_CUSTOM_FIELD_PRESETS.find(
        (p) => p.label.toLowerCase() === field.label.trim().toLowerCase(),
      );
      valueInput.placeholder = field.placeholder ?? nextPreset?.placeholder ?? 'Value shown to caller';
      updateCustomFieldsMeta();
    });

    valueInput.addEventListener('input', () => {
      field.value = valueInput.value;
      updateCustomFieldsMeta();
      syncAutofillTag();
    });

    row.append(labelInput, valueInput);
    if ((!field.required && !field.lockedLabel) || adHocAllowed) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'v23x-custom-remove';
      removeBtn.setAttribute('aria-label', 'Remove custom field');
      removeBtn.title = 'Remove custom field';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        state.customFields = state.customFields.filter((it) => it.id !== field.id);
        renderCustomFieldsList();
      });
      row.append(removeBtn);
    }
    item.appendChild(row);

    if (field.sourceBadge) {
      const tag = document.createElement('div');
      tag.className = 'v23x-autofill-tag';
      sourceTextEl = document.createElement('span');
      tag.appendChild(sourceTextEl);

      if (!field.lockedValue && field.autofillValue) {
        resetBtnEl = document.createElement('button');
        resetBtnEl.type = 'button';
        resetBtnEl.className = 'v23x-autofill-reset is-hidden';
        resetBtnEl.textContent = 'Reset';
        resetBtnEl.addEventListener('click', () => {
          field.value = field.autofillValue ?? '';
          valueInput.value = field.value;
          updateCustomFieldsMeta();
          syncAutofillTag();
        });
        tag.appendChild(resetBtnEl);
      }
      syncAutofillTag();
      item.appendChild(tag);
    }

    el.customFieldsList.appendChild(item);
  }

  updateCustomFieldsMeta();
}

function addPresetCustomField(label: string): void {
  if (!isAdHocCustomFieldsAllowed()) return;
  const normalized = label.trim().toLowerCase();
  if (state.customFields.some((f) => f.label.trim().toLowerCase() === normalized)) {
    return;
  }
  const emptyRow = state.customFields.find((f) => !f.label.trim() && !f.value.trim());
  if (emptyRow) {
    emptyRow.label = label;
  } else if (state.customFields.length < MAX_VERIFY_CUSTOM_FIELDS) {
    state.customFields.push(createCustomFieldDraft(label, ''));
  }
  renderCustomFieldsList();
}

function renderStrengthOptions(): void {
  const catalog = getEffectiveCatalog();
  const activeOpt = getSelectedOption();
  const isPatient = state.selectedKind === 'patient_verify';
  const allowedByPolicy = getExtensionAllowedStrengths(catalog, state.selectedKind);
  const allowLite = !isPatient && allowedByPolicy.includes('lite');
  const allowStandard = allowedByPolicy.includes('standard');
  const allowStrong = canUseStrongStrength() && allowedByPolicy.includes('strong');

  el.optStrengthLite.disabled = !allowLite;
  el.optStrengthLite.textContent = isPatient
    ? 'Lite (AU SMS / Passkey) — Not valid for Medicare (RACGP CG2)'
    : !allowedByPolicy.includes('lite')
      ? 'Lite (AU SMS / Passkey) — Blocked by org policy'
      : 'Lite (AU SMS / Passkey)';

  el.optStrengthStandard.disabled = !allowStandard;
  el.optStrengthStandard.textContent = allowStandard
    ? 'Standard (Photo ID + 3D Selfie)'
    : 'Standard (Photo ID + 3D Selfie) — Blocked by org policy';

  el.optStrengthStrong.disabled = !allowStrong;
  el.optStrengthStrong.textContent = !canUseStrongStrength()
    ? 'Strong 3FA (ID + SMS + APRA Bank) — Business+'
    : !allowedByPolicy.includes('strong')
      ? 'Strong 3FA (ID + SMS + APRA Bank) — Blocked by org policy'
      : 'Strong 3FA (ID + SMS + APRA Bank)';

  const strengthMode = resolveExtensionBuiltinFieldMode(activeOpt, 'strength');
  el.fieldStrength.classList.toggle('is-hidden', strengthMode === 'hidden');
  el.selectStrength.disabled = strengthMode === 'readonly' || strengthMode === 'hidden';

  const cur = el.selectStrength.value as KycStrength;
  const curValid =
    (cur === 'lite' && allowLite) ||
    (cur === 'standard' && allowStandard) ||
    (cur === 'strong' && allowStrong);
  if (!curValid) {
    el.selectStrength.value = allowStandard ? 'standard' : allowLite ? 'lite' : 'strong';
  }
}

function selectChallengeOption(option: SurfaceChallengeOption): void {
  state.selectedOptionKey = getChallengeOptionKey(option);
  state.selectedKind = option.kind;

  if (option.type === 'custom') {
    const fallbackTicket = getEffectiveTicketId();
    el.inputActionSummary.value = renderExtensionActionSummary(
      option.action_summary_template,
      state.ticketCtx,
      fallbackTicket,
    );
    el.selectStrength.value = option.default_strength;
    if (resolveExtensionBuiltinFieldMode(option, 'amount_aud') === 'hidden') {
      el.inputActionAmount.value = '';
      el.inputBsbAmount.value = '';
    }
    state.customFields = option.fields.flatMap((f) => {
      const rendered = renderExtensionFieldValue(f.default_value, state.ticketCtx, fallbackTicket);
      const vis = f.visibility ?? 'always';
      if (vis === 'autofill_only' && (!rendered.matchedSource || !rendered.value)) {
        return [];
      }
      const lockedValue = Boolean(f.lock_when_populated && rendered.matchedSource && rendered.value);
      return [
        createCustomFieldDraft(f.label, rendered.value, {
          placeholder: f.placeholder ?? null,
          required: vis === 'autofill_only' ? false : f.required,
          lockedLabel: !option.allow_ad_hoc_custom_fields,
          lockedValue,
          sourceBadge: rendered.matchedSource,
          autofillValue: rendered.matchedSource ? rendered.value : null,
        }),
      ];
    });
    if (state.customFields.length === 0 && option.allow_ad_hoc_custom_fields && option.kind === 'action_approval') {
      state.customFields = [createCustomFieldDraft()];
    }
    renderKindTabs();
    return;
  }

  state.customFields = [];
  selectKind(option.kind, option.default_strength);
}

function renderKindTabs(): void {
  const catalog = getEffectiveCatalog();
  const activeOpt = getSelectedOption();
  if (activeOpt) {
    state.selectedKind = activeOpt.kind;
  }

  el.challengeTabs.replaceChildren();
  const hasItems = catalog.items.length > 0;
  el.challengeEmptyBanner.classList.toggle('is-hidden', hasItems);
  el.formCompose.classList.toggle('is-hidden', !hasItems);
  el.challengeTabs.classList.toggle('is-hidden', catalog.items.length <= 1);

  for (const item of catalog.items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const key = getChallengeOptionKey(item);
    const isActive = activeOpt ? getChallengeOptionKey(activeOpt) === key : false;
    btn.className = `v23x-kind-btn${item.kind === 'patient_verify' ? ' v23x-kind-btn-patient' : ''}${isActive ? ' is-active' : ''}`;
    btn.dataset.optionKey = key;
    btn.dataset.kind = item.kind;
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      selectChallengeOption(item);
    });
    el.challengeTabs.appendChild(btn);
  }

  if (!activeOpt) {
    el.challengePolicyBanner.classList.add('is-hidden');
    return;
  }

  const isCustom = activeOpt.type === 'custom';
  if (isCustom && activeOpt.description) {
    el.challengePolicyBanner.textContent = `${activeOpt.label}: ${activeOpt.description}`;
    el.challengePolicyBanner.classList.remove('is-hidden');
  } else if (catalog.policy.block_bank_requests) {
    el.challengePolicyBanner.textContent =
      'Org policy active: Bank & BSB details are blocked for this workspace.';
    el.challengePolicyBanner.classList.remove('is-hidden');
  } else {
    el.challengePolicyBanner.classList.add('is-hidden');
  }

  const summaryMode = resolveExtensionBuiltinFieldMode(activeOpt, 'action_summary');
  const callerNameMode = resolveExtensionBuiltinFieldMode(activeOpt, 'caller_name');
  const emailMode = resolveExtensionBuiltinFieldMode(activeOpt, 'expected_email');
  const mobileMode = resolveExtensionBuiltinFieldMode(activeOpt, 'expected_mobile');
  const amountMode = resolveExtensionBuiltinFieldMode(activeOpt, 'amount_aud');

  el.fieldActionSummary.classList.toggle('is-hidden', summaryMode === 'hidden');
  el.inputActionSummary.required = summaryMode !== 'hidden';
  el.inputActionSummary.readOnly = summaryMode === 'readonly' || summaryMode === 'hidden';

  el.fieldCallerName.classList.toggle('is-hidden', callerNameMode === 'hidden');
  el.inputCallerName.required = callerNameMode === 'required';
  el.inputCallerName.readOnly = callerNameMode === 'readonly' && state.psaPopulated.caller_name;

  const showEmail = emailMode !== 'hidden';
  const showMobile = mobileMode !== 'hidden';
  el.rowContactFields.classList.toggle('is-hidden', !showEmail && !showMobile);
  el.rowContactFields.classList.toggle('v23x-grid-1', showEmail !== showMobile);

  el.fieldCallerEmail.classList.toggle('is-hidden', !showEmail);
  el.labelCallerEmail.textContent =
    emailMode === 'required' ? 'Expected Email *' : 'Expected Email';
  el.inputCallerEmail.required = emailMode === 'required';
  el.inputCallerEmail.readOnly = emailMode === 'readonly' && state.psaPopulated.expected_email;

  el.fieldCallerMobile.classList.toggle('is-hidden', !showMobile);
  el.labelCallerMobile.textContent =
    mobileMode === 'required' ? 'AU Mobile *' : 'AU Mobile';
  el.inputCallerMobile.required = mobileMode === 'required';
  el.inputCallerMobile.readOnly = mobileMode === 'readonly' && state.psaPopulated.expected_mobile;

  const isBsb = state.selectedKind === 'bsb_verify';
  const isAction = state.selectedKind === 'action_approval';
  const isPatient = state.selectedKind === 'patient_verify';

  const showAmountOnAction = isAction && amountMode !== 'hidden';
  const showCustomFieldsSection = isCustom
    ? state.customFields.length > 0 || activeOpt.allow_ad_hoc_custom_fields
    : isAction;
  const showActionContainer = showAmountOnAction || showCustomFieldsSection;

  el.bsbFields.classList.toggle('is-hidden', !isBsb);
  el.fieldBsbAmount.classList.toggle('is-hidden', amountMode === 'hidden');
  el.labelBsbAmount.textContent = amountMode === 'required' ? 'Amount (AUD) *' : 'Amount (AUD)';
  el.inputBsbAmount.required = isBsb && amountMode === 'required';

  el.actionFields.classList.toggle('is-hidden', !showActionContainer);
  el.fieldActionAmount.classList.toggle('is-hidden', !showAmountOnAction);
  el.labelActionAmount.textContent =
    amountMode === 'required' ? 'Amount (AUD) *' : 'Amount (AUD) — optional';
  el.inputActionAmount.required = showAmountOnAction && amountMode === 'required';
  el.customFieldsSection.classList.toggle('is-hidden', !showCustomFieldsSection);

  el.patientFields.classList.toggle('is-hidden', !isPatient);
  el.inputBsb.required = isBsb;

  el.labelActionSummary.textContent = isPatient
    ? 'Consult / clinical action shown to patient *'
    : 'Action Summary (Shown to Caller) *';
  el.inputActionSummary.placeholder = isPatient
    ? 'Verify patient identity & Medicare card for telehealth consult / eScript'
    : isBsb
      ? 'Confirm supplier bank account change for Invoice #INV-4092'
      : isAction
        ? 'Authorise A$48,500 wire transfer to Acme Holdings'
        : 'Verify caller before resetting Microsoft 365 MFA';

  const callerSuffix = callerNameMode === 'required' ? ' *' : '';
  el.labelCallerName.textContent = `${
    isPatient
      ? state.caps?.can_blind_crm_match
        ? 'Patient Legal Name (Blind Match)'
        : 'Patient Label'
      : state.caps?.can_blind_crm_match
        ? 'Caller / Supplier Name (Blind CRM Match)'
        : 'Caller / Supplier Label'
  }${callerSuffix}`;
  el.inputCallerName.placeholder = isPatient ? 'Jane Elizabeth Citizen' : 'Jane Citizen';

  el.btnGenerateLabel.textContent = isPatient
    ? 'Generate Patient / Medicare Code'
    : '1-Click Generate Spoken Code';

  renderStrengthOptions();
  if (isBsb) {
    renderBsbScreen();
    renderBsbLockControl();
  }
  if (showCustomFieldsSection) {
    renderCustomFieldsList();
  }
  if (isPatient) {
    renderPatientFields();
  }
}

function selectKind(nextKind: VerifyRequestKind, preferredStrength?: KycStrength): void {
  state.selectedKind = nextKind;
  const ticketRef = state.ticketCtx?.ticket_number || getEffectiveTicketId();
  const currentSummary = el.inputActionSummary.value.trim();
  const looksAutoFilled =
    !currentSummary ||
    currentSummary.startsWith('Verify caller') ||
    currentSummary.startsWith('Confirm supplier bank') ||
    currentSummary.startsWith('Verify patient identity') ||
    currentSummary.startsWith('Authorise high-risk');

  if (looksAutoFilled) {
    if (nextKind === 'bsb_verify') {
      el.inputActionSummary.value = ticketRef
        ? `Confirm supplier bank account change — Ticket #${ticketRef}`
        : 'Confirm supplier bank account change';
    } else if (nextKind === 'patient_verify') {
      el.inputActionSummary.value = ticketRef
        ? `Verify patient identity & Medicare card — Ref #${ticketRef}`
        : 'Verify patient identity & Medicare card for telehealth consult / eScript';
    } else if (nextKind === 'action_approval') {
      el.inputActionSummary.value = ticketRef
        ? `Authorise high-risk action — Ticket #${ticketRef}`
        : 'Authorise high-risk instruction with custom approval details';
    } else if (state.ticketCtx) {
      el.inputActionSummary.value = state.ticketCtx.ticket_summary
        ? `Verify caller for Ticket #${ticketRef ?? ''}: ${state.ticketCtx.ticket_summary.slice(0, 120)}`
        : ticketRef
          ? `Verify caller identity for Ticket #${ticketRef}`
          : 'Verify caller identity for Helpdesk Call';
    }
  }

  if (preferredStrength) {
    el.selectStrength.value = preferredStrength;
  } else if (nextKind === 'patient_verify') {
    el.selectStrength.value =
      el.selectStrength.value === 'strong' && canUseStrongStrength() ? 'strong' : 'standard';
  } else if (nextKind === 'bsb_verify' || nextKind === 'action_approval') {
    el.selectStrength.value = canUseStrongStrength() ? 'strong' : 'standard';
  } else {
    el.selectStrength.value = 'standard';
  }

  if (nextKind === 'action_approval' && state.customFields.length === 0 && isAdHocCustomFieldsAllowed()) {
    state.customFields = [createCustomFieldDraft()];
  }

  renderKindTabs();
}

function buildLifecycleStripText(): string | null {
  const summary = state.caps?.lifecycle_summary;
  if (!summary || !state.caps?.native_psa_connected) return null;
  const parts: string[] = [];
  if (summary.pending_enabled && (summary.pending_status || summary.pending_fields_count > 0)) {
    const label = summary.pending_status
      ? `Pending → ${summary.pending_status}`
      : `Pending → ${summary.pending_fields_count} field${summary.pending_fields_count === 1 ? '' : 's'}`;
    parts.push(label);
  }
  if (summary.verified_enabled && (summary.verified_status || summary.verified_fields_count > 0)) {
    const label = summary.verified_status
      ? `Verified → ${summary.verified_status}`
      : `Verified → ${summary.verified_fields_count} field${summary.verified_fields_count === 1 ? '' : 's'}`;
    parts.push(label);
  }
  if (summary.failed_enabled && summary.failed_status) {
    parts.push(`Mismatch → ${summary.failed_status}`);
  }
  return parts.length > 0 ? `Auto-Orchestration: ${parts.join(' · ')}` : null;
}

function renderActiveDetails(req: VerifyRequestPublicDto): void {
  const rows: Array<{ label: string; value: string; mono?: boolean }> = [];
  if (req.kind === 'patient_verify' || req.require_medicare) {
    rows.push({
      label: 'Medicare Check',
      value: req.expected_medicare_masked
        ? `Blind Match (${req.expected_medicare_masked})`
        : 'Required (RACGP CG2)',
      mono: Boolean(req.expected_medicare_masked),
    });
  }
  if (typeof req.amount_aud === 'number' && Number.isFinite(req.amount_aud)) {
    rows.push({
      label: 'Amount (AUD)',
      value: `A$${req.amount_aud.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      mono: true,
    });
  }
  if (Array.isArray(req.custom_fields)) {
    for (const f of req.custom_fields) {
      if (f.label && f.value) {
        rows.push({ label: f.label, value: f.value });
      }
    }
  }

  if (rows.length === 0) {
    el.activeDetailsStrip.classList.add('is-hidden');
    el.activeDetailsStrip.replaceChildren();
    return;
  }

  el.activeDetailsStrip.replaceChildren();
  for (const item of rows) {
    const rowEl = document.createElement('div');
    rowEl.className = 'v23x-active-detail-row';

    const lbl = document.createElement('span');
    lbl.className = 'v23x-active-detail-label';
    lbl.textContent = item.label;

    const val = document.createElement('span');
    val.className = item.mono ? 'v23x-active-detail-value v23x-mono' : 'v23x-active-detail-value';
    val.textContent = item.value;

    rowEl.append(lbl, val);
    el.activeDetailsStrip.appendChild(rowEl);
  }
  el.activeDetailsStrip.classList.remove('is-hidden');
}

function getCurrentOrgSessionKey(): string {
  return buildOrgSessionKey(state.config.appOrigin, state.org?.slug || state.config.orgSlug);
}

function persistCurrentSession(): void {
  const orgKey = getCurrentOrgSessionKey();
  if (!orgKey) return;
  state.session = {
    ...state.session,
    orgKey,
    activeTab: state.activeTab,
    manualTicketId: state.manualTicketId,
    blurbMode: state.blurbMode,
    updatedAt: Date.now(),
  };
  void saveExtensionSessionState(state.session);
}

function syncRequestAcrossCaches(req: VerifyRequestPublicDto): void {
  state.activePendingRequests = upsertActivePendingList(state.activePendingRequests, req);
  const currentTicket = getEffectiveTicketId();
  if (currentTicket && req.psa_ticket_id === currentTicket) {
    state.ticketRequests = mergeRequestIntoList(state.ticketRequests, req, 25);
  }
  const existsInHistory = state.historyItems.some((item) => item.id === req.id);
  if (existsInHistory) {
    state.historyItems = state.historyItems.map((item) => (item.id === req.id ? req : item));
  }
}

function formatTicketRefBadge(req: VerifyRequestPublicDto): string {
  if (req.psa_ticket_id) return `#${req.psa_ticket_id}`;
  if (req.external_ref) return req.external_ref;
  return 'Standalone';
}

function renderNavAndOtherPending(): void {
  const effectiveTicket = getEffectiveTicketId();
  const ticketDisplay = state.ticketCtx?.ticket_number || effectiveTicket;

  el.tabTicket.classList.toggle('is-active', state.activeTab === 'ticket');
  el.tabTicket.setAttribute('aria-selected', state.activeTab === 'ticket' ? 'true' : 'false');
  el.tabHistory.classList.toggle('is-active', state.activeTab === 'history');
  el.tabHistory.setAttribute('aria-selected', state.activeTab === 'history' ? 'true' : 'false');

  if (ticketDisplay) {
    el.tabTicketBadge.textContent = `#${ticketDisplay}`;
    el.tabTicketBadge.classList.remove('is-hidden');
  } else {
    el.tabTicketBadge.classList.add('is-hidden');
  }

  const pendingCount = state.activePendingRequests.filter((r) => isEffectivelyPending(r)).length;
  if (pendingCount > 0) {
    el.tabHistoryPendingBadge.textContent = String(pendingCount);
    el.tabHistoryPendingBadge.classList.remove('is-hidden');
  } else {
    el.tabHistoryPendingBadge.classList.add('is-hidden');
  }

  el.panelTicket.classList.toggle('is-hidden', state.activeTab !== 'ticket');
  el.panelHistory.classList.toggle('is-hidden', state.activeTab !== 'history');

  // Show active pending checks on OTHER tickets (or standalone checks not currently open)
  const otherPending =
    state.activeTab === 'ticket'
      ? getOtherPendingRequests(
          state.activePendingRequests,
          effectiveTicket,
          state.activeRequest?.id ?? null,
        )
      : [];

  if (otherPending.length === 0) {
    el.bannerOtherPending.classList.add('is-hidden');
    el.otherPendingList.replaceChildren();
    return;
  }

  el.otherPendingTitle.textContent =
    otherPending.length === 1
      ? '⏳ 1 active verify on another ticket'
      : `⏳ ${otherPending.length} active verifies on other tickets`;
  el.otherPendingList.replaceChildren();

  for (const item of otherPending.slice(0, 3)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'v23x-other-pending-row';

    const meta = document.createElement('span');
    meta.className = 'v23x-other-pending-meta';

    const dot = document.createElement('span');
    dot.className = 'v23x-status-dot is-pending';

    const code = document.createElement('strong');
    code.className = 'v23x-mono';
    code.textContent = item.short_code;

    const ticketTag = document.createElement('span');
    ticketTag.className = item.psa_ticket_id
      ? 'v23x-history-ticket-tag v23x-mono'
      : 'v23x-history-ticket-tag is-standalone';
    ticketTag.textContent = formatTicketRefBadge(item);

    const summary = document.createElement('span');
    summary.className = 'v23x-other-pending-summary';
    summary.textContent = item.recipient_label || item.action_summary;

    meta.append(dot, code, ticketTag, summary);

    const cta = document.createElement('span');
    cta.className = 'v23x-resume-cta';
    cta.textContent = 'Resume →';

    btn.append(meta, cta);
    btn.addEventListener('click', () => {
      openRequestDetail(item, { returnTarget: 'ticket', persist: true, fetchDetails: true });
    });
    el.otherPendingList.appendChild(btn);
  }
  el.bannerOtherPending.classList.remove('is-hidden');
}

function renderTicketChecksStrip(): void {
  const effectiveTicket = getEffectiveTicketId();
  if (!effectiveTicket || state.ticketRequests.length === 0 || state.loading) {
    el.cardTicketChecks.classList.add('is-hidden');
    el.ticketChecksList.replaceChildren();
    return;
  }

  const ticketDisplay = state.ticketCtx?.ticket_number || effectiveTicket;
  const pendingCount = state.ticketRequests.filter((r) => isEffectivelyPending(r)).length;
  const verifiedCount = state.ticketRequests.filter((r) => r.status === 'verified').length;

  el.ticketChecksHeading.textContent = `CHECKS ON TICKET #${ticketDisplay}`;
  const summaryParts = [
    `${state.ticketRequests.length} ${state.ticketRequests.length === 1 ? 'check' : 'checks'}`,
  ];
  if (pendingCount > 0) summaryParts.push(`${pendingCount} pending`);
  if (verifiedCount > 0) summaryParts.push(`${verifiedCount} verified`);
  el.ticketChecksSummary.textContent = `· ${summaryParts.join(' · ')}`;

  el.ticketChecksList.replaceChildren();
  for (const item of state.ticketRequests) {
    const isSelected = state.activeRequest?.id === item.id;
    const rowBtn = document.createElement('button');
    rowBtn.type = 'button';
    rowBtn.className = `v23x-ticket-check-row${isSelected ? ' is-selected' : ''}`;

    const left = document.createElement('span');
    left.className = 'v23x-ticket-check-left';

    const dot = document.createElement('span');
    dot.className = `v23x-status-dot is-${item.status}`;

    const textWrap = document.createElement('span');
    textWrap.className = 'v23x-ticket-check-text';

    const top = document.createElement('div');
    top.className = 'v23x-ticket-check-top';

    const code = document.createElement('span');
    code.className = 'v23x-ticket-check-code v23x-mono';
    code.textContent = item.short_code;

    const kind = document.createElement('span');
    kind.className = 'v23x-ticket-check-kind';
    const labelPieces = [getVerifyKindLabel(item.kind, item.challenge_template_name)];
    if (item.recipient_label) labelPieces.push(item.recipient_label);
    kind.textContent = labelPieces.join(' · ');

    top.append(code, kind);
    textWrap.appendChild(top);
    left.append(dot, textWrap);

    const right = document.createElement('span');
    right.className = 'v23x-ticket-check-right';

    const statusEl = document.createElement('span');
    statusEl.className = `v23x-mini-status is-${item.status}`;
    statusEl.textContent = getVerifyStatusLabel(item.status, item.kind);

    const timeEl = document.createElement('span');
    timeEl.className = 'v23x-mini-time';
    timeEl.textContent = formatRelativeTime(item.verified_at || item.created_at);

    right.append(statusEl, timeEl);
    rowBtn.append(left, right);

    rowBtn.addEventListener('click', () => {
      openRequestDetail(item, { returnTarget: 'none', persist: true, fetchDetails: true });
    });
    el.ticketChecksList.appendChild(rowBtn);
  }

  el.cardTicketChecks.classList.remove('is-hidden');
}

function renderActiveRequest(): void {
  const req = state.activeRequest;
  if (!req) return;

  const isPatient = req.kind === 'patient_verify';
  const subjectLabel = isPatient ? 'patient' : 'caller';
  const effectiveTicket = getEffectiveTicketId();
  const isDifferentTicket = Boolean(
    req.psa_ticket_id && effectiveTicket && req.psa_ticket_id !== effectiveTicket,
  );
  const showOriginBar =
    state.activeReturnTarget !== 'none' || isDifferentTicket || Boolean(req.psa_ticket_id && !effectiveTicket);

  el.activeOriginBar.classList.toggle('is-hidden', !showOriginBar);
  if (showOriginBar) {
    if (state.activeReturnTarget === 'history') {
      el.btnActiveBack.textContent = '← Back to History';
    } else if (effectiveTicket) {
      el.btnActiveBack.textContent = `← Back to Ticket #${state.ticketCtx?.ticket_number || effectiveTicket}`;
    } else {
      el.btnActiveBack.textContent = '← New Standalone Check';
    }
    el.activeOriginTicket.textContent = req.psa_ticket_id
      ? `Syncro #${req.psa_ticket_id}`
      : req.external_ref || 'Standalone Check';
  }

  el.activeStatusPill.className = `v23x-status-pill is-${req.status}`;
  if (req.status === 'pending') el.activeStatusPill.textContent = `Waiting for ${subjectLabel}…`;
  else if (req.status === 'verified') el.activeStatusPill.textContent = 'Verified';
  else if (req.status === 'failed') el.activeStatusPill.textContent = 'Mismatch / Rejected';
  else if (req.status === 'expired') el.activeStatusPill.textContent = 'Expired';
  else el.activeStatusPill.textContent = 'Cancelled';

  const isPending = req.status === 'pending';
  el.btnCancelCheck.classList.toggle('is-hidden', !isPending);

  // Meta summary block so multi-verify & history checks are immediately identifiable
  el.activeSummaryText.textContent = req.action_summary;
  const metaParts: string[] = [getVerifyKindLabel(req.kind, req.challenge_template_name)];
  if (req.recipient_label) metaParts.push(req.recipient_label);
  if (req.created_by_name) metaParts.push(`by ${req.created_by_name}`);
  const relTime = formatRelativeTime(req.verified_at || req.created_at);
  if (relTime) metaParts.push(relTime);
  el.activeMetaLine.textContent = metaParts.join(' · ');

  const cleanDomain = state.codeOrigin.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  el.activeCodeBox.classList.toggle('is-compact', !isPending);
  el.codeDomainHint.classList.toggle('is-hidden', !isPending);
  el.codeDomainHint.textContent = `Read to ${subjectLabel} → ${cleanDomain}`;
  el.activeShortCode.textContent = req.short_code;
  el.activePhonetic.classList.toggle('is-hidden', !isPending);
  el.activePhonetic.textContent = formatSpokenCodePhonetic(req.short_code);
  el.btnCopyBlurb.classList.toggle('is-hidden', !isPending);
  el.activeBlurbToggle.classList.toggle('is-hidden', !isPending);
  el.activeCodeActions.style.marginTop = isPending ? '8px' : '0';

  el.callScriptBox.classList.toggle('is-hidden', !isPending);
  if (isPending) {
    el.callScriptText.textContent = ` “Please open ${cleanDomain} in your browser and enter ${req.short_code}.”`;
  }

  renderActiveDetails(req);

  el.btnCopyBlurb.textContent =
    state.blurbMode === 'zero_link' ? 'Copy No-Link Blurb' : 'Copy Standard Blurb';
  el.btnModeZeroLink.classList.toggle('is-active', state.blurbMode === 'zero_link');
  el.btnModeStandard.classList.toggle('is-active', state.blurbMode === 'standard');

  // Verified state
  const isVerified = req.status === 'verified';
  el.boxVerified.classList.toggle('is-hidden', !isVerified);
  if (isVerified) {
    const strengthLabel = (req.verified_strength || req.required_strength).toUpperCase();
    el.verifiedHeading.textContent = isPatient
      ? `✓ Patient & Medicare Confirmed (${strengthLabel})`
      : `✓ Identity Confirmed (${strengthLabel})`;
    el.verifiedHash.textContent = req.receipt_hash ? `SHA-256: ${req.receipt_hash}` : '';
    const verifiedStatusRule = state.caps?.lifecycle_summary?.verified_status;
    if (req.psa_note_posted_at) {
      el.verifiedNoteStatus.textContent = verifiedStatusRule
        ? `🔒 Private note posted & Syncro status → "${verifiedStatusRule}".`
        : '🔒 Private internal note auto-posted to Syncro MSP.';
      el.verifiedNoteStatus.classList.remove('is-hidden');
    } else if (req.psa_note_last_error) {
      el.verifiedNoteStatus.textContent = `Syncro sync warning: ${req.psa_note_last_error}`;
      el.verifiedNoteStatus.classList.remove('is-hidden');
    } else {
      el.verifiedNoteStatus.classList.add('is-hidden');
    }
    const canPostManually = Boolean(state.caps?.native_psa_connected && req.psa_ticket_id);
    el.btnPostNote.classList.toggle('is-hidden', !canPostManually);
  }

  // Failed state
  el.boxFailed.classList.toggle('is-hidden', req.status !== 'failed');

  // Expired / Cancelled state
  const isExpiredOrCancelled = req.status === 'expired' || req.status === 'cancelled';
  el.boxTerminalInactive.classList.toggle('is-hidden', !isExpiredOrCancelled);
  if (isExpiredOrCancelled) {
    el.terminalInactiveText.textContent =
      req.status === 'expired'
        ? 'This spoken code expired before the caller completed verification. You can start a fresh verification on this ticket.'
        : 'This verification was cancelled before completion.';
  }

  // Dispatch drawer while pending
  el.boxDispatch.classList.toggle('is-hidden', !isPending);
  if (isPending) {
    const canEmail = Boolean(state.caps?.can_send_email);
    const canSms = Boolean(state.caps?.can_send_sms);
    el.btnToggleEmail.disabled = !canEmail;
    el.btnToggleSms.disabled = !canSms;
    el.btnToggleEmail.classList.toggle('v23x-btn-orange', state.dispatchMode === 'email');
    el.btnToggleSms.classList.toggle('v23x-btn-orange', state.dispatchMode === 'sms');
    el.formDispatchEmail.classList.toggle('is-hidden', state.dispatchMode !== 'email');
    el.formDispatchSms.classList.toggle('is-hidden', state.dispatchMode !== 'sms');

    if (!canEmail && state.caps?.dispatch_block_reason) {
      el.dispatchBlockReason.textContent = state.caps.dispatch_block_reason;
      el.dispatchBlockReason.classList.remove('is-hidden');
    } else {
      el.dispatchBlockReason.classList.add('is-hidden');
    }
  }
}

function renderHistoryPanel(): void {
  const effectiveTicket = getEffectiveTicketId();
  const ticketDisplay = state.ticketCtx?.ticket_number || effectiveTicket;

  el.btnHistoryFilterTicket.classList.toggle('is-hidden', !effectiveTicket);
  if (effectiveTicket) {
    el.btnHistoryFilterTicket.textContent = `Ticket #${ticketDisplay}`;
  } else if (state.historyFilter === 'ticket') {
    state.historyFilter = 'all';
  }

  const pendingCount =
    state.historySummary?.pending ??
    state.activePendingRequests.filter((r) => isEffectivelyPending(r)).length;

  for (const btn of historyFilterButtons) {
    const f = btn.dataset.historyFilter as HistoryFilterMode | undefined;
    btn.classList.toggle('is-selected', f === state.historyFilter);
    if (f === 'pending') {
      btn.textContent = pendingCount > 0 ? `Pending (${pendingCount})` : 'Pending';
    }
  }

  el.historyLoading.classList.toggle('is-hidden', !state.historyLoading || state.historyItems.length > 0);
  const isEmpty = !state.historyLoading && state.historyItems.length === 0;
  el.historyEmpty.classList.toggle('is-hidden', !isEmpty);
  el.historyList.classList.toggle('is-hidden', state.historyItems.length === 0);

  el.historyList.replaceChildren();
  for (const item of state.historyItems) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'v23x-history-item';

    const top = document.createElement('div');
    top.className = 'v23x-history-item-top';

    const topLeft = document.createElement('div');
    topLeft.className = 'v23x-history-item-top-left';

    const statusPill = document.createElement('span');
    statusPill.className = `v23x-status-pill is-${item.status}`;
    statusPill.style.fontSize = '10px';
    statusPill.style.padding = '1px 7px';
    statusPill.textContent = getVerifyStatusLabel(item.status, item.kind);

    const code = document.createElement('span');
    code.className = 'v23x-history-code v23x-mono';
    code.textContent = item.short_code;

    const ticketTag = document.createElement('span');
    ticketTag.className = item.psa_ticket_id
      ? 'v23x-history-ticket-tag v23x-mono'
      : 'v23x-history-ticket-tag is-standalone';
    ticketTag.textContent = formatTicketRefBadge(item);

    topLeft.append(statusPill, code, ticketTag);

    const time = document.createElement('span');
    time.className = 'v23x-mini-time';
    time.textContent = formatRelativeTime(item.verified_at || item.created_at);

    top.append(topLeft, time);

    const summary = document.createElement('div');
    summary.className = 'v23x-history-summary';
    summary.textContent = item.action_summary;

    const meta = document.createElement('div');
    meta.className = 'v23x-history-meta';

    const kindSpan = document.createElement('span');
    kindSpan.textContent = getVerifyKindLabel(item.kind, item.challenge_template_name);
    meta.appendChild(kindSpan);

    if (item.recipient_label) {
      const callerSpan = document.createElement('span');
      callerSpan.textContent = `· ${item.recipient_label}`;
      meta.appendChild(callerSpan);
    }

    if (item.created_by_name) {
      const techSpan = document.createElement('span');
      techSpan.textContent = `· ${item.created_by_name}`;
      meta.appendChild(techSpan);
    }

    if (item.psa_note_posted_at) {
      const noteSpan = document.createElement('span');
      noteSpan.className = 'v23x-history-note-pill';
      noteSpan.textContent = '🔒 Syncro note';
      meta.appendChild(noteSpan);
    }

    card.append(top, summary, meta);
    card.addEventListener('click', () => {
      openRequestDetail(item, { returnTarget: 'history', persist: true, fetchDetails: true });
    });
    el.historyList.appendChild(card);
  }

  const pag = state.historyPagination;
  if (pag && state.historyItems.length > 0) {
    el.historyFooter.classList.remove('is-hidden');
    el.historyCountLabel.textContent = `Showing ${state.historyItems.length} of ${pag.total}`;
    el.btnHistoryLoadMore.classList.toggle('is-hidden', !pag.has_next);
    el.btnHistoryLoadMore.disabled = state.historyLoading;
    el.btnHistoryLoadMore.textContent = state.historyLoading ? 'Loading…' : 'Load More';
  } else {
    el.historyFooter.classList.add('is-hidden');
  }

  if (state.historyRetention && state.historyRetention.locked_records_count > 0) {
    el.historyRetentionNote.textContent = `${state.historyRetention.locked_records_count} older check(s) outside your plan’s ${state.historyRetention.retention_days}-day retention window.`;
    el.historyRetentionNote.classList.remove('is-hidden');
  } else {
    el.historyRetentionNote.classList.add('is-hidden');
  }
}

/**
 * Updates live badges, cross-ticket pending strip, ticket checks switcher,
 * active check card, and history list WITHOUT touching composer inputs
 * (so background polling never steals focus while the operator is typing).
 */
function renderLiveSections(): void {
  const hasAuth = hasConfiguredAuth(state.config);
  if (state.settingsOpen || !hasAuth) return;
  renderNavAndOtherPending();
  renderTicketChecksStrip();
  if (state.activeTab === 'ticket' && !state.loading && state.activeRequest) {
    renderActiveRequest();
  }
  if (state.activeTab === 'history') {
    renderHistoryPanel();
  }
}

function renderOrgRibbon(): void {
  if (!state.org) {
    el.orgRibbon.classList.add('is-hidden');
    return;
  }
  el.orgRibbon.classList.remove('is-hidden');
  el.orgNameText.textContent = state.org.name;
  const planLabel = `${state.org.plan_tier.charAt(0).toUpperCase()}${state.org.plan_tier.slice(1)} Plan`;
  const signedInName = state.actorUser?.display_name || state.config.userDisplayName;
  el.orgPlanText.textContent = signedInName
    ? `${planLabel} · ${signedInName}`
    : `${planLabel} · ${state.org.slug}`;

  const logoUrl = state.org.brand_logo_url?.trim();
  if (logoUrl && /^https:\/\//i.test(logoUrl)) {
    el.orgLogoImg.src = logoUrl;
    el.orgLogoImg.alt = `${state.org.name} logo`;
    el.orgLogoImg.classList.remove('is-hidden');
    el.orgMonogram.classList.add('is-hidden');
  } else {
    el.orgLogoImg.classList.add('is-hidden');
    el.orgMonogram.textContent = computeInitials(state.org.name, '23');
    el.orgMonogram.classList.remove('is-hidden');
  }

  const tier = state.org.verification_tier;
  if (tier === 'regulated_enterprise') {
    el.orgKybBadge.textContent = 'Regulated KYB';
    el.orgKybBadge.classList.remove('is-hidden');
  } else if (tier === 'kyb_verified') {
    el.orgKybBadge.textContent = 'KYB Verified';
    el.orgKybBadge.classList.remove('is-hidden');
  } else {
    el.orgKybBadge.classList.add('is-hidden');
  }
}

function render(): void {
  const hasAuth = hasConfiguredAuth(state.config);
  const showSettings = state.settingsOpen || !hasAuth;

  el.viewSettings.classList.toggle('is-hidden', !showSettings);
  el.viewMain.classList.toggle('is-hidden', showSettings);

  if (showSettings) {
    populateSettingsForm();
  }

  // Header & Footer metadata
  renderCorrelationTrace();
  const effectiveTicket = getEffectiveTicketId();
  const ticketDisplay =
    state.ticketCtx?.ticket_number || (effectiveTicket ? `${effectiveTicket}` : null);
  el.footerOrgBadge.textContent = state.org?.slug || state.config.orgSlug || '';

  // Ticket Switch prompt when an active check is open and user browsed to another ticket
  if (state.pendingDetectedContext?.ticketId && state.activeRequest) {
    el.ticketSwitchText.textContent = `Active tab is now Syncro #${state.pendingDetectedContext.ticketId}.`;
    el.bannerTicketSwitch.classList.remove('is-hidden');
  } else {
    el.bannerTicketSwitch.classList.add('is-hidden');
  }

  if (showSettings) return;

  renderNavAndOtherPending();
  renderOrgRibbon();

  // Syncro Ticket Strip
  if (effectiveTicket) {
    const sourceTag = state.manualTicketId
      ? 'Manual lookup'
      : state.detectedContext.subdomain
        ? `${state.detectedContext.subdomain}.syncromsp.com`
        : 'Syncro MSP';
    el.callerAvatar.textContent = computeInitials(state.ticketCtx?.caller_name, 'SY');
    el.ticketBadge.textContent = `Syncro Ticket #${ticketDisplay ?? effectiveTicket}`;
    el.ticketCompany.textContent = state.ticketCtx?.company_name
      ? `${state.ticketCtx.company_name} · ${sourceTag}`
      : sourceTag;
  } else if (state.detectedContext.onPsaDomain) {
    el.callerAvatar.textContent = 'SY';
    el.ticketBadge.textContent = `Connected to ${state.detectedContext.subdomain}.syncromsp.com`;
    el.ticketCompany.textContent = 'Open a Syncro ticket to auto-fill, or click Lookup ID.';
  } else if (state.quickStartSnapshot) {
    const snap = state.quickStartSnapshot;
    const refPart = snap.ticketRef ? ` (${snap.ticketRef})` : '';
    const sourceLabel =
      snap.source === 'clipboard' ? 'Smart Paste' : snap.host || snap.psaLabel;
    el.callerAvatar.textContent = computeInitials(snap.callerName || snap.psaLabel, 'QS');
    el.ticketBadge.textContent = `Quick Start · ${snap.psaLabel}${refPart}`;
    el.ticketCompany.textContent = snap.companyName
      ? `${snap.companyName} · ${sourceLabel}`
      : sourceLabel;
  } else {
    el.callerAvatar.textContent = '23';
    el.ticketBadge.textContent = 'No Syncro ticket detected in active tab';
    el.ticketCompany.textContent = 'Use Quick Start below for any PSA / CRM, or Lookup ID for Syncro.';
  }

  el.headerPsaPill.textContent = effectiveTicket
    ? 'Syncro'
    : state.quickStartSnapshot
      ? state.quickStartSnapshot.psaLabel
      : 'Syncro · Quick Start';

  renderQuickStartBar();

  const lifecycleText = effectiveTicket ? buildLifecycleStripText() : null;
  if (lifecycleText) {
    el.lifecycleStrip.textContent = lifecycleText;
    el.lifecycleStrip.classList.remove('is-hidden');
  } else {
    el.lifecycleStrip.classList.add('is-hidden');
  }

  if (state.ticketCtx?.lookup_warning) {
    el.ticketWarning.textContent = state.ticketCtx.lookup_warning;
    el.ticketWarning.classList.remove('is-hidden');
  } else {
    el.ticketWarning.classList.add('is-hidden');
  }

  renderTicketChecksStrip();

  // Card states
  el.cardLoading.classList.toggle('is-hidden', !state.loading);
  el.cardComposer.classList.toggle('is-hidden', state.loading || Boolean(state.activeRequest));
  el.cardActive.classList.toggle('is-hidden', state.loading || !state.activeRequest);

  if (!state.loading && !state.activeRequest && state.activeTab === 'ticket') {
    renderKindTabs();
    el.composerFootnote.textContent =
      effectiveTicket && state.caps?.native_psa_connected
        ? `Zero raw PII stored · Syncro private note auto-post: ${state.caps.auto_post_notes ? 'ON' : 'Manual'}`
        : 'Zero raw PII stored · 1-click Copy Receipt Note ready on completion';
  }

  if (!state.loading && state.activeRequest) {
    renderActiveRequest();
  }

  if (state.activeTab === 'history') {
    renderHistoryPanel();
  }
}

function hydrateComposerFromTicketContext(tc: PsaPodTicketContextDto): void {
  state.psaPopulated = {
    caller_name: Boolean(tc.caller_name?.trim()),
    expected_email: Boolean(tc.caller_email?.trim()),
    expected_mobile: Boolean(tc.caller_mobile?.trim()),
  };
  el.inputCallerName.value = tc.caller_name ?? '';
  el.inputCallerEmail.value = tc.caller_email ?? '';
  el.inputCallerMobile.value = tc.caller_mobile ?? '';
  el.inputDispatchEmail.value = tc.caller_email ?? '';
  el.inputDispatchSms.value = tc.caller_mobile ?? '';
  el.inputBsb.value = '';
  el.inputAccountNumber.value = '';
  el.inputAccountName.value = '';
  el.inputBsbAmount.value = '';
  el.inputActionAmount.value = '';
  el.inputMedicareNumber.value = '';
  el.inputMedicareIrn.value = '';
  el.inputPatientBirth.value = '';
  state.bsbScreen = null;

  const activeOpt = getSelectedOption();
  if (activeOpt) {
    selectChallengeOption(activeOpt);
  }
}

function openRequestDetail(
  req: VerifyRequestPublicDto,
  opts?: {
    returnTarget?: 'none' | 'history' | 'ticket';
    persist?: boolean;
    fetchDetails?: boolean;
  },
): void {
  state.activeRequest = req;
  state.psaInternalNote = '';
  state.dispatchMode = 'none';
  state.activeTab = 'ticket';
  state.activeReturnTarget = opts?.returnTarget ?? 'none';
  syncRequestAcrossCaches(req);

  const currentTicketForDispatch = getEffectiveTicketId();
  const isCrossTicketView = Boolean(
    req.psa_ticket_id && currentTicketForDispatch && req.psa_ticket_id !== currentTicketForDispatch,
  );
  if (isCrossTicketView) {
    el.inputDispatchEmail.value = '';
    el.inputDispatchSms.value = '';
  } else if (state.ticketCtx) {
    el.inputDispatchEmail.value = state.ticketCtx.caller_email ?? '';
    el.inputDispatchSms.value = state.ticketCtx.caller_mobile ?? '';
  }

  if (opts?.persist !== false) {
    const currentTicket = getEffectiveTicketId();
    if (!req.psa_ticket_id || req.psa_ticket_id === currentTicket) {
      state.session = recordTicketSelection(state.session, req.psa_ticket_id ?? currentTicket, req.id);
    } else {
      state.session = {
        ...state.session,
        lastViewedRequestId: req.id,
        lastViewedTicketId: req.psa_ticket_id ?? null,
      };
    }
    persistCurrentSession();
  }

  render();
  ensurePollingRunning();

  if (opts?.fetchDetails !== false) {
    void getClient()
      .getRequest(req.id)
      .then((res) => {
        syncRequestAcrossCaches(res.request);
        if (state.activeRequest?.id === req.id) {
          state.activeRequest = res.request;
          state.psaInternalNote = res.psa_internal_note;
        }
        renderLiveSections();
        ensurePollingRunning();
      })
      .catch(() => undefined);
  }
}

function openComposeForCurrentTicket(opts?: { persistExplicit?: boolean }): void {
  state.activeRequest = null;
  state.psaInternalNote = '';
  state.dispatchMode = 'none';
  state.activeReturnTarget = 'none';
  state.activeTab = 'ticket';

  if (state.ticketCtx) {
    hydrateComposerFromTicketContext(state.ticketCtx);
  }
  if (opts?.persistExplicit) {
    state.session = recordTicketSelection(
      state.session,
      getEffectiveTicketId(),
      COMPOSE_SELECTION_SENTINEL,
    );
    persistCurrentSession();
  }
  render();
  ensurePollingRunning();
}

async function loadHistory(opts?: { resetPage?: boolean; silent?: boolean }): Promise<void> {
  if (!hasConfiguredAuth(state.config)) return;
  const seq = ++historyLoadSeq;
  const nextPage = opts?.resetPage ? 1 : state.historyPage;
  if (opts?.resetPage) {
    state.historyPage = 1;
  }

  if (!opts?.silent) {
    state.historyLoading = true;
    renderHistoryPanel();
  }

  const effectiveTicket = getEffectiveTicketId();
  if (state.historyFilter === 'ticket' && !effectiveTicket) {
    state.historyFilter = 'all';
  }

  try {
    const res = await getClient().listRequests({
      view: state.historyFilter === 'pending' ? 'active' : 'all',
      status: state.historyFilter === 'verified' ? 'verified' : undefined,
      psa: state.historyFilter === 'ticket' ? 'syncro' : undefined,
      ticketId: state.historyFilter === 'ticket' ? effectiveTicket : undefined,
      search: state.historySearch.trim() || undefined,
      page: nextPage,
      pageSize: 20,
    });
    if (seq !== historyLoadSeq) return;

    state.historyItems =
      nextPage === 1
        ? res.requests
        : [
            ...state.historyItems,
            ...res.requests.filter(
              (incoming) => !state.historyItems.some((existing) => existing.id === incoming.id),
            ),
          ];
    state.historyPagination = res.pagination;
    state.historySummary = res.summary;
    state.historyRetention = res.retention;
    state.historyLoadedOnce = true;

    for (const item of res.requests) {
      if (isEffectivelyPending(item)) {
        state.activePendingRequests = upsertActivePendingList(state.activePendingRequests, item);
      }
    }
    ensurePollingRunning();
  } catch (err) {
    if (seq !== historyLoadSeq) return;
    if (err instanceof ExtensionApiError && err.status === 404) {
      state.historyItems = [];
      state.historyPagination = null;
      setError('History requires the latest 23Verify backend deployment.');
    } else if (!opts?.silent) {
      setError(err instanceof Error ? err.message : 'Unable to load verification history.');
    }
  } finally {
    if (seq === historyLoadSeq) {
      state.historyLoading = false;
      renderLiveSections();
    }
  }
}

async function refreshPodContext(opts?: {
  initialLoad?: boolean;
  preserveActiveRequest?: boolean;
}): Promise<void> {
  if (!hasConfiguredAuth(state.config)) {
    render();
    return;
  }
  const seq = ++contextLoadSeq;
  state.loading = true;
  setError(null);
  render();

  try {
    const res = await getClient().getContext({
      psa: 'syncro',
      ticketId: getEffectiveTicketId(),
    });
    if (seq !== contextLoadSeq) return;

    state.org = res.org;
    state.actorUser = res.user ?? null;
    state.caps = res.capabilities;
    state.challenges = res.challenges ?? null;
    state.codeOrigin = res.code_origin || 'https://23verify.com.au';
    state.ticketCtx = res.ticket_context;
    state.ticketRequests = Array.isArray(res.ticket_requests) ? res.ticket_requests : [];
    state.activePendingRequests = Array.isArray(res.active_requests) ? res.active_requests : [];

    const orgKey = buildOrgSessionKey(state.config.appOrigin, res.org.slug || state.config.orgSlug);
    if (state.session.orgKey !== orgKey) {
      state.session = await loadExtensionSessionState(orgKey);
      if (seq !== contextLoadSeq) return;
      state.blurbMode = state.session.blurbMode;
      if (opts?.initialLoad) {
        state.activeTab = state.session.activeTab;
      }
    }

    const activeOpt = getSelectedOption();
    state.selectedOptionKey = activeOpt ? getChallengeOptionKey(activeOpt) : null;
    hydrateComposerFromTicketContext(res.ticket_context);

    if (!opts?.preserveActiveRequest) {
      const currentTicket = getEffectiveTicketId();
      const resolution = resolveInitialRequestForTicket({
        ticketId: currentTicket,
        ticketRequests: state.ticketRequests,
        activeRequests: state.activePendingRequests,
        session: state.session,
      });

      if (resolution.kind === 'request') {
        state.activeRequest = resolution.request;
        state.psaInternalNote = '';
        state.dispatchMode = 'none';
        state.activeReturnTarget = 'none';
        // Hydrate psa_internal_note & latest status in background without delaying initial render
        const targetId = resolution.request.id;
        void getClient()
          .getRequest(targetId)
          .then((detail) => {
            if (seq !== contextLoadSeq) return;
            syncRequestAcrossCaches(detail.request);
            if (state.activeRequest?.id === targetId) {
              state.activeRequest = detail.request;
              state.psaInternalNote = detail.psa_internal_note;
              renderLiveSections();
            }
            ensurePollingRunning();
          })
          .catch(() => undefined);
      } else if (resolution.kind === 'fetch_by_id') {
        try {
          const detail = await getClient().getRequest(resolution.requestId);
          if (seq !== contextLoadSeq) return;
          const matchesCurrent =
            !currentTicket || detail.request.psa_ticket_id === currentTicket;
          if (matchesCurrent) {
            state.activeRequest = detail.request;
            state.psaInternalNote = detail.psa_internal_note;
            state.dispatchMode = 'none';
            state.activeReturnTarget = 'none';
            syncRequestAcrossCaches(detail.request);
          } else {
            const fallbackPending = state.ticketRequests.find((r) => isEffectivelyPending(r)) ?? null;
            state.activeRequest = fallbackPending;
            state.psaInternalNote = '';
            state.activeReturnTarget = 'none';
          }
        } catch {
          if (seq !== contextLoadSeq) return;
          const fallbackPending = currentTicket
            ? (state.ticketRequests.find((r) => isEffectivelyPending(r)) ?? null)
            : null;
          state.activeRequest = fallbackPending;
          state.psaInternalNote = '';
          state.activeReturnTarget = 'none';
        }
      } else {
        state.activeRequest = null;
        state.psaInternalNote = '';
        state.dispatchMode = 'none';
        state.activeReturnTarget = 'none';
      }
    }
  } catch (err) {
    if (seq !== contextLoadSeq) return;
    if (
      err instanceof ExtensionApiError &&
      (err.status === 401 ||
        err.code === 'auth_required' ||
        err.code === 'invalid_extension_token' ||
        err.code === 'extension_session_revoked')
    ) {
      if (state.config.extensionToken) {
        await clearLocalExtensionSession().catch(() => undefined);
        state.config = await loadExtensionConfig();
        state.actorUser = null;
      }
      setError('Your 23Verify sign-in session expired or was revoked. Click Sign in with 23Verify™ to reconnect.');
      state.settingsOpen = true;
    } else {
      setError(err instanceof Error ? err.message : 'Unable to load Syncro ticket context.');
    }
  } finally {
    if (seq === contextLoadSeq) {
      state.loading = false;
      render();
      ensurePollingRunning();
      if (state.activeTab === 'history' && !state.settingsOpen && hasConfiguredAuth(state.config)) {
        void loadHistory({ resetPage: true, silent: state.historyLoadedOnce });
      }
    }
  }
}

function hasAnyPendingToPoll(): boolean {
  if (state.activeRequest?.status === 'pending') return true;
  if (state.activePendingRequests.length > 0) return true;
  if (state.ticketRequests.some((r) => r.status === 'pending')) return true;
  return false;
}

function notifyRequestTransition(req: VerifyRequestPublicDto): void {
  const tag = req.psa_ticket_id ? `Ticket #${req.psa_ticket_id}` : 'Standalone check';
  if (req.status === 'verified') {
    setNotice(`✓ ${tag} (${req.short_code}) verified!`, 5000);
  } else if (req.status === 'failed') {
    setNotice(`✕ ${tag} (${req.short_code}) failed / mismatched.`, 5000);
  } else if (req.status === 'expired') {
    setNotice(`⏱ ${tag} (${req.short_code}) expired.`, 5000);
  }
}

async function runPollTick(): Promise<void> {
  if (pollInFlight || !hasConfiguredAuth(state.config)) return;
  if (!hasAnyPendingToPoll()) {
    stopPolling();
    return;
  }
  pollInFlight = true;
  try {
    const prevPendingMap = new Map<string, VerifyRequestPublicDto>();
    for (const r of state.activePendingRequests) {
      if (r.status === 'pending') prevPendingMap.set(r.id, r);
    }
    for (const r of state.ticketRequests) {
      if (r.status === 'pending') prevPendingMap.set(r.id, r);
    }

    const viewed = state.activeRequest;
    const viewedWasPending = viewed?.status === 'pending';
    if (viewed && viewedWasPending) {
      const detail = await getClient()
        .getRequest(viewed.id)
        .catch(() => null);
      if (detail) {
        syncRequestAcrossCaches(detail.request);
        if (state.activeRequest?.id === viewed.id) {
          state.activeRequest = detail.request;
          state.psaInternalNote = detail.psa_internal_note;
        }
        if (detail.request.status !== 'pending') {
          notifyRequestTransition(detail.request);
        }
      }
    }

    const otherPendingIds = Array.from(prevPendingMap.keys()).filter((id) => id !== viewed?.id);
    if (otherPendingIds.length > 0 || state.activeTab === 'history') {
      const activeList = await getClient()
        .listRequests({ view: 'active', pageSize: 25 })
        .catch(() => null);
      if (activeList) {
        const stillActiveIds = new Set(activeList.requests.map((r) => r.id));
        state.activePendingRequests = activeList.requests;
        if (state.activeRequest && isEffectivelyPending(state.activeRequest)) {
          state.activePendingRequests = upsertActivePendingList(
            state.activePendingRequests,
            state.activeRequest,
          );
        }

        // Check any previously pending check that is no longer active (verified, failed, or expired)
        const finalizedIds = otherPendingIds.filter((id) => !stillActiveIds.has(id));
        for (const finId of finalizedIds.slice(0, 4)) {
          const detail = await getClient()
            .getRequest(finId)
            .catch(() => null);
          if (detail) {
            syncRequestAcrossCaches(detail.request);
            if (detail.request.status !== 'pending') {
              notifyRequestTransition(detail.request);
            }
          }
        }
      }
    }

    renderLiveSections();
    if (!hasAnyPendingToPoll()) {
      stopPolling();
    }
  } finally {
    pollInFlight = false;
  }
}

function ensurePollingRunning(): void {
  if (!hasAnyPendingToPoll()) {
    stopPolling();
    return;
  }
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(() => {
    void runPollTick();
  }, 3500);
}

function handleIncomingTabContext(nextContext: PsaDetectedContext): void {
  if (isSameDetectedContext(state.detectedContext, nextContext)) return;

  const prevTicketId = getEffectiveTicketId();
  const nextTicketId = nextContext.ticketId;

  // Switching to a non-ticket tab (e.g. M365 Admin, Slack, Syncro dashboard) while a check
  // is open keeps that active check pinned on screen so mid-call workflows are never disrupted.
  if (!nextTicketId && state.activeRequest) {
    state.detectedContext = nextContext;
    return;
  }

  state.detectedContext = nextContext;
  state.pendingDetectedContext = null;

  // Navigating to a different Syncro ticket seamlessly switches to that ticket and
  // resumes any existing check on it while keeping other tickets' pending checks 1-click away.
  if (nextTicketId && nextTicketId !== prevTicketId) {
    state.manualTicketId = null;
    persistCurrentSession();
    if (!state.settingsOpen && hasConfiguredAuth(state.config)) {
      void refreshPodContext();
    } else {
      render();
    }
    return;
  }

  if (!nextTicketId && !state.manualTicketId && !state.activeRequest) {
    if (!state.settingsOpen && hasConfiguredAuth(state.config)) {
      void refreshPodContext();
    } else {
      render();
    }
    return;
  }

  render();
}

async function copyToClipboard(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    setNotice(`${label} copied to clipboard.`, 2500);
  } catch {
    setError('Unable to write to clipboard.');
  }
}

// ==================== Event Handlers ====================

el.btnCidTrigger.addEventListener('click', () => {
  setCidPopoverOpen(!cidPopoverOpen);
});

el.btnCidClose.addEventListener('click', () => {
  setCidPopoverOpen(false);
});

el.btnCidCopyId.addEventListener('click', () => {
  copyCidWithFeedback('id', getOrCreateExtensionCorrelationId());
});

el.btnCidCopyBundle.addEventListener('click', () => {
  const bundle = formatExtensionBugReportBundle({
    correlationId: getOrCreateExtensionCorrelationId(),
    requestId: getLastServerRequestId(),
    version: getExtensionVersion(),
    host: getTraceHost(),
    route: getTraceRoute(),
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    userAgent: navigator.userAgent,
  });
  copyCidWithFeedback('bundle', bundle);
});

document.addEventListener('pointerdown', (event) => {
  if (!cidPopoverOpen) return;
  const target = event.target as Node | null;
  if (target && !el.cidWrap.contains(target)) {
    setCidPopoverOpen(false);
  }
});

window.addEventListener('keydown', (event) => {
  if (!cidPopoverOpen) return;
  if (event.key === 'Escape') {
    setCidPopoverOpen(false);
    el.btnCidTrigger.focus();
  }
});

subscribeExtensionCorrelationId(() => {
  renderCorrelationTrace();
});

subscribeLastServerRequestId(() => {
  renderCorrelationTrace();
});

el.btnSettings.addEventListener('click', () => {
  state.settingsOpen = !state.settingsOpen;
  setError(null);
  render();
});

el.btnCancelSettings.addEventListener('click', () => {
  state.settingsOpen = false;
  setError(null);
  render();
});

el.btnRefresh.addEventListener('click', () => {
  if (state.activeTab === 'history') {
    void loadHistory({ resetPage: true });
    return;
  }
  if (state.activeRequest) {
    const targetId = state.activeRequest.id;
    void getClient()
      .getRequest(targetId)
      .then((res) => {
        syncRequestAcrossCaches(res.request);
        if (state.activeRequest?.id === targetId) {
          state.activeRequest = res.request;
          state.psaInternalNote = res.psa_internal_note;
        }
        renderLiveSections();
        ensurePollingRunning();
        setNotice('Verification status refreshed.', 2000);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Refresh failed.'));
    return;
  }
  void refreshPodContext();
});

el.tabTicket.addEventListener('click', () => {
  if (state.activeTab === 'ticket') return;
  state.activeTab = 'ticket';
  persistCurrentSession();
  render();
});

el.tabHistory.addEventListener('click', () => {
  state.activeTab = 'history';
  persistCurrentSession();
  render();
  void loadHistory({ resetPage: true, silent: state.historyLoadedOnce });
});

el.btnViewAllActive.addEventListener('click', () => {
  state.historyFilter = 'pending';
  state.activeTab = 'history';
  persistCurrentSession();
  render();
  void loadHistory({ resetPage: true });
});

el.btnTicketNewVerify.addEventListener('click', () => {
  openComposeForCurrentTicket({ persistExplicit: true });
});

el.btnActiveBack.addEventListener('click', () => {
  if (state.activeReturnTarget === 'history') {
    state.activeTab = 'history';
    state.activeReturnTarget = 'none';
    persistCurrentSession();
    render();
    void loadHistory({ resetPage: true, silent: state.historyLoadedOnce });
    return;
  }
  const currentTicket = getEffectiveTicketId();
  if (currentTicket) {
    const res = resolveInitialRequestForTicket({
      ticketId: currentTicket,
      ticketRequests: state.ticketRequests,
      activeRequests: state.activePendingRequests,
      session: state.session,
    });
    if (res.kind === 'request' && res.request.id !== state.activeRequest?.id) {
      openRequestDetail(res.request, { returnTarget: 'none', persist: true, fetchDetails: true });
      return;
    }
  }
  openComposeForCurrentTicket({ persistExplicit: true });
});

el.btnRerunVerify.addEventListener('click', () => {
  openComposeForCurrentTicket({ persistExplicit: true });
});

for (const btn of historyFilterButtons) {
  btn.addEventListener('click', () => {
    const nextFilter = btn.dataset.historyFilter as HistoryFilterMode | undefined;
    if (!nextFilter || nextFilter === state.historyFilter) return;
    state.historyFilter = nextFilter;
    renderHistoryPanel();
    void loadHistory({ resetPage: true });
  });
}

el.inputHistorySearch.addEventListener('input', () => {
  state.historySearch = el.inputHistorySearch.value;
  if (historySearchTimer !== null) {
    window.clearTimeout(historySearchTimer);
    historySearchTimer = null;
  }
  historySearchTimer = window.setTimeout(() => {
    void loadHistory({ resetPage: true });
  }, 260);
});

el.btnHistoryLoadMore.addEventListener('click', () => {
  if (state.historyLoading || !state.historyPagination?.has_next) return;
  state.historyPage += 1;
  void loadHistory({ resetPage: false });
});

el.btnOpenPsaConsole.addEventListener('click', () => {
  const origin = normalizeVerifyAppOrigin(el.inputAppOrigin.value || state.config.appOrigin);
  void chrome.tabs.create({ url: `${origin}/app/psa` });
});

async function beginOneClickSignIn(): Promise<void> {
  setError(null);
  setNotice(null);
  stopSignInPolling();

  const targetOrigin = normalizeVerifyAppOrigin(el.inputAppOrigin.value || state.config.appOrigin);
  el.btnSignInVerify.disabled = true;
  el.btnSwitchWorkspace.disabled = true;
  try {
    const granted = await ensureOriginHostPermission(targetOrigin);
    if (!granted) {
      setError(`Host permission was declined for ${targetOrigin}.`);
      return;
    }

    const started = await startExtensionAuth(targetOrigin, undefined, {
      orgSlug: el.inputOrgSlug.value.trim() || state.config.orgSlug || undefined,
    });
    state.signInPending = {
      appOrigin: targetOrigin,
      handoffId: started.handoff_id,
      pollSecret: started.poll_secret,
      authorizeUrl: started.authorize_url,
    };
    render();

    await chrome.tabs.create({ url: started.authorize_url });

    signInPollTimer = window.setInterval(() => {
      const pending = state.signInPending;
      if (!pending) {
        stopSignInPolling();
        return;
      }
      void pollExtensionAuth(pending.appOrigin, {
        handoffId: pending.handoffId,
        pollSecret: pending.pollSecret,
      })
        .then(async (res) => {
          if (res.status !== 'approved') return;
          stopSignInPolling();
          state.signInPending = null;
          await saveLocalExtensionConfig({
            appOrigin: pending.appOrigin,
            orgSlug: res.org.slug,
            extensionToken: res.extension_token,
            userDisplayName: res.user.display_name,
            userEmail: res.user.email ?? '',
          });
          state.config = await loadExtensionConfig();
          state.actorUser = res.user;
          state.settingsOpen = false;
          setNotice(`Signed in as ${res.user.display_name} (${res.org.name}).`);
          await refreshPodContext();
        })
        .catch((err) => {
          if (err instanceof ExtensionApiError && (err.status === 410 || err.status === 403)) {
            stopSignInPolling();
            state.signInPending = null;
            setError(err.message);
            render();
          }
        });
    }, 1500);
  } catch (err) {
    setError(err instanceof Error ? err.message : 'Unable to start 23Verify sign-in.');
  } finally {
    el.btnSignInVerify.disabled = false;
    el.btnSwitchWorkspace.disabled = false;
  }
}

el.btnSignInVerify.addEventListener('click', () => {
  void beginOneClickSignIn();
});

el.btnSwitchWorkspace.addEventListener('click', () => {
  void beginOneClickSignIn();
});

el.btnReopenSignin.addEventListener('click', () => {
  if (state.signInPending?.authorizeUrl) {
    void chrome.tabs.create({ url: state.signInPending.authorizeUrl });
  }
});

el.btnCancelSignin.addEventListener('click', () => {
  stopSignInPolling();
  state.signInPending = null;
  render();
});

el.btnSignOut.addEventListener('click', () => {
  el.btnSignOut.disabled = true;
  setError(null);
  void (async () => {
    try {
      if (state.config.extensionToken) {
        await getClient().logoutExtension().catch(() => undefined);
      }
      stopPolling();
      stopSignInPolling();
      await clearLocalExtensionSession();
      state.config = await loadExtensionConfig();
      state.session = createDefaultSessionState('');
      state.activeTab = 'ticket';
      state.activeRequest = null;
      state.activeReturnTarget = 'none';
      state.ticketRequests = [];
      state.activePendingRequests = [];
      state.historyItems = [];
      state.historyPagination = null;
      state.historySummary = null;
      state.historyRetention = null;
      state.historyLoadedOnce = false;
      state.org = null;
      state.actorUser = null;
      state.caps = null;
      state.ticketCtx = null;
      state.bsbScreen = null;
      state.quickStartSnapshot = null;
      state.quickStartPasteOpen = false;
      state.quickStartPendingOrigin = null;
      state.quickStartPermissionMsg = null;
      state.settingsOpen = true;
      setNotice('Signed out of 23Verify™.');
      render();
    } finally {
      el.btnSignOut.disabled = false;
    }
  })();
});

el.formSettings.addEventListener('submit', (e) => {
  e.preventDefault();
  setError(null);

  const rawSlug = el.inputOrgSlug.value.trim();
  const nextOrigin = normalizeVerifyAppOrigin(el.inputAppOrigin.value);

  el.btnSaveSettings.disabled = true;
  void (async () => {
    try {
      const granted = await ensureOriginHostPermission(nextOrigin);
      if (!granted) {
        setError(`Host permission was declined for ${nextOrigin}.`);
        return;
      }
      await saveLocalExtensionConfig({
        appOrigin: nextOrigin,
        orgSlug: rawSlug,
      });
      state.config = await loadExtensionConfig();
      if (hasConfiguredAuth(state.config)) {
        state.settingsOpen = false;
        setNotice('Server settings saved.');
        await refreshPodContext();
      } else {
        setNotice(`Server environment saved (${nextOrigin}). Click Sign in with 23Verify™ above.`);
        render();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      el.btnSaveSettings.disabled = false;
    }
  })();
});

el.btnToggleManualTicket.addEventListener('click', () => {
  el.formManualTicket.classList.toggle('is-hidden');
  if (!el.formManualTicket.classList.contains('is-hidden')) {
    el.inputManualTicketId.value = getEffectiveTicketId() ?? '';
    el.inputManualTicketId.focus();
  }
});

el.formManualTicket.addEventListener('submit', (e) => {
  e.preventDefault();
  const cleanId = el.inputManualTicketId.value.trim();
  if (cleanId && !/^\d+$/.test(cleanId)) {
    setError('Syncro Ticket ID must be numeric (e.g. 3055).');
    return;
  }
  state.manualTicketId = cleanId || null;
  if (cleanId) {
    state.quickStartSnapshot = null;
    state.quickStartPasteOpen = false;
  }
  persistCurrentSession();
  el.formManualTicket.classList.add('is-hidden');
  void refreshPodContext();
});

el.btnSwitchTicket.addEventListener('click', () => {
  if (!state.pendingDetectedContext) return;
  state.detectedContext = state.pendingDetectedContext;
  state.pendingDetectedContext = null;
  state.manualTicketId = null;
  persistCurrentSession();
  void refreshPodContext();
});

el.btnAddCustomField.addEventListener('click', () => {
  if (!isAdHocCustomFieldsAllowed() || state.customFields.length >= MAX_VERIFY_CUSTOM_FIELDS) return;
  state.customFields.push(createCustomFieldDraft());
  renderCustomFieldsList();
});

for (const chip of presetButtons) {
  chip.addEventListener('click', () => {
    const presetLabel = chip.dataset.presetLabel;
    if (!presetLabel) return;
    addPresetCustomField(presetLabel);
  });
}

el.btnSwitchToBsb.addEventListener('click', () => {
  const bsbOpt = getEffectiveCatalog().items.find((it) => it.kind === 'bsb_verify');
  if (bsbOpt) selectChallengeOption(bsbOpt);
});

// Live passive APRA BSB screener while typing a 6-digit BSB
el.inputBsb.addEventListener('input', () => {
  renderBsbLockControl();
  if (bsbScreenTimer !== null) {
    window.clearTimeout(bsbScreenTimer);
    bsbScreenTimer = null;
  }
  const digits = el.inputBsb.value.replace(/\D/g, '');
  if (digits.length !== 6) {
    state.bsbScreen = null;
    renderBsbScreen();
    return;
  }
  bsbScreenTimer = window.setTimeout(() => {
    void getClient()
      .screenBsb(digits)
      .then((res) => {
        state.bsbScreen = res;
        renderBsbScreen();
      })
      .catch(() => {
        state.bsbScreen = null;
        renderBsbScreen();
      });
  }, 220);
});

el.inputAccountNumber.addEventListener('input', () => {
  renderBsbLockControl();
});

el.inputLockBank.addEventListener('change', () => {
  renderBsbLockControl();
});

el.inputMedicareNumber.addEventListener('input', () => {
  el.inputMedicareNumber.value = formatAustralianMedicareInput(el.inputMedicareNumber.value);
  renderMedicareValidation();
});

el.inputMedicareIrn.addEventListener('input', () => {
  el.inputMedicareIrn.value = el.inputMedicareIrn.value.replace(/[^1-9]/g, '').slice(0, 1);
  renderMedicareValidation();
});

el.formCompose.addEventListener('submit', (e) => {
  e.preventDefault();
  setError(null);
  setNotice(null);

  const effectiveTicket = getEffectiveTicketId();
  const callerName = el.inputCallerName.value.trim();
  const callerEmail = el.inputCallerEmail.value.trim();
  const callerMobile = el.inputCallerMobile.value.trim();
  const strength = el.selectStrength.value as KycStrength;

  if (state.selectedKind === 'patient_verify' && strength === 'lite') {
    setError(
      'Patient / Medicare verification requires Standard (Photo ID + 3D Selfie) or Strong assurance per RACGP 6th Ed. CG2.',
    );
    return;
  }

  const activeOpt = getSelectedOption();
  if (!activeOpt) {
    setError('No verification challenges are enabled for this workspace.');
    return;
  }

  const callerNameMode = resolveExtensionBuiltinFieldMode(activeOpt, 'caller_name');
  const emailMode = resolveExtensionBuiltinFieldMode(activeOpt, 'expected_email');
  const mobileMode = resolveExtensionBuiltinFieldMode(activeOpt, 'expected_mobile');
  const amountMode = resolveExtensionBuiltinFieldMode(activeOpt, 'amount_aud');

  const customFieldsActive =
    activeOpt.type === 'custom'
      ? activeOpt.fields.length > 0 || activeOpt.allow_ad_hoc_custom_fields
      : activeOpt.kind === 'action_approval';

  let cleanedCustomFields: VerifyRequestCustomField[] = [];
  if (customFieldsActive) {
    const hasIncomplete = state.customFields.some((f) => {
      const hasLabel = f.label.trim().length > 0;
      const hasValue = f.value.trim().length > 0;
      if (hasLabel && !hasValue && !f.required && f.lockedLabel) {
        return false;
      }
      return hasLabel !== hasValue;
    });
    if (hasIncomplete) {
      setError('Complete both label and value for each custom field, or remove incomplete rows.');
      return;
    }
    cleanedCustomFields = state.customFields
      .map((f) => ({ label: f.label.trim(), value: f.value.trim() }))
      .filter((f) => f.label.length > 0 && f.value.length > 0);
  }

  const quickStartRef = !effectiveTicket ? el.inputExternalRef.value.trim() : '';
  const payload: Record<string, unknown> = {
    kind: activeOpt.kind,
    ...(activeOpt.type === 'custom' ? { challenge_template_id: activeOpt.id } : {}),
    action_summary:
      el.inputActionSummary.value.trim() ||
      (activeOpt.kind === 'patient_verify'
        ? 'Verify patient identity & Medicare card'
        : quickStartRef
          ? `Verify caller identity — Ref ${quickStartRef}`
          : 'Verify caller identity on Syncro ticket'),
    required_strength: strength,
    expires_in_minutes:
      activeOpt.type === 'custom' && activeOpt.expires_in_minutes
        ? activeOpt.expires_in_minutes
        : 30,
    ...(effectiveTicket ? { psa_provider: 'syncro', psa_ticket_id: effectiveTicket } : {}),
    ...(state.ticketCtx?.ticket_number
      ? { external_ref: state.ticketCtx.ticket_number }
      : effectiveTicket
        ? { external_ref: `SYNCRO#${effectiveTicket}` }
        : quickStartRef
          ? { external_ref: quickStartRef }
          : {}),
    ...(callerNameMode !== 'hidden' && callerName ? { recipient_label: callerName } : {}),
    ...(callerNameMode !== 'hidden' && state.caps?.can_blind_crm_match && callerName
      ? { expected_full_name: callerName }
      : {}),
    ...(emailMode !== 'hidden' && callerEmail ? { expected_email: callerEmail } : {}),
    ...(mobileMode !== 'hidden' && callerMobile ? { expected_mobile: callerMobile } : {}),
    ...(cleanedCustomFields.length > 0 ? { custom_fields: cleanedCustomFields } : {}),
  };

  if (state.selectedKind === 'bsb_verify') {
    const bsb = el.inputBsb.value.trim();
    const acctNum = el.inputAccountNumber.value.trim();
    const acctName = el.inputAccountName.value.trim();
    const rawAmount = amountMode === 'hidden' ? '' : el.inputBsbAmount.value.trim();
    if (!bsb) {
      setError('Enter an Australian 6-digit BSB (e.g. 062-000).');
      return;
    }
    payload.bsb = bsb;
    if (acctNum) payload.account_number = acctNum;
    if (acctName) payload.account_name = acctName;
    if (rawAmount) {
      const parsedAmount = Number.parseFloat(rawAmount);
      if (Number.isFinite(parsedAmount) && parsedAmount > 0) {
        payload.amount_aud = parsedAmount;
      }
    }
    if (el.inputLockBank.checked && !el.inputLockBank.disabled) {
      payload.lock_bank_to_recipient = true;
    }
  }

  if (activeOpt.kind === 'action_approval') {
    const rawAmount = amountMode === 'hidden' ? '' : el.inputActionAmount.value.trim();
    if (rawAmount) {
      const parsedAmount = Number.parseFloat(rawAmount);
      if (Number.isFinite(parsedAmount) && parsedAmount > 0) {
        payload.amount_aud = parsedAmount;
      }
    }
  }

  if (state.selectedKind === 'patient_verify') {
    payload.require_medicare = true;
    const canBlind = Boolean(state.caps?.can_blind_crm_match);
    const rawMedicare = canBlind ? el.inputMedicareNumber.value.trim() : '';
    if (rawMedicare) {
      const medCheck = normalizeAustralianMedicareNumber(rawMedicare);
      if (!medCheck.ok) {
        setError(medCheck.reason);
        return;
      }
      payload.expected_medicare_number = rawMedicare;
      const rawIrn = el.inputMedicareIrn.value.trim();
      if (rawIrn) payload.expected_medicare_irn = rawIrn;
    }
    const rawBirth = canBlind ? el.inputPatientBirth.value.trim() : '';
    if (rawBirth) {
      if (isRegulatedOrg()) {
        payload.expected_dob = rawBirth;
      } else {
        payload.expected_birth_ym = rawBirth;
      }
    }
  }

  el.btnGenerateCode.disabled = true;
  void (async () => {
    try {
      const res = await getClient().createRequest(payload);
      if (callerEmail) el.inputDispatchEmail.value = callerEmail;
      if (callerMobile) el.inputDispatchSms.value = callerMobile;
      if (state.historyLoadedOnce && (state.historyFilter === 'all' || state.historyFilter === 'pending' || (state.historyFilter === 'ticket' && res.request.psa_ticket_id === getEffectiveTicketId()))) {
        state.historyItems = mergeRequestIntoList(state.historyItems, res.request, 50);
      }
      const pendingStatusRule = state.caps?.lifecycle_summary?.pending_status;
      setNotice(
        pendingStatusRule
          ? `Spoken code ${res.request.short_code} ready · Syncro status → "${pendingStatusRule}".`
          : `Spoken code ${res.request.short_code} ready.`,
      );
      openRequestDetail(res.request, {
        returnTarget: 'none',
        persist: true,
        fetchDetails: false,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate verification code.');
    } finally {
      el.btnGenerateCode.disabled = false;
    }
  })();
});

el.btnCancelCheck.addEventListener('click', () => {
  const req = state.activeRequest;
  if (!req || req.status !== 'pending') return;
  el.btnCancelCheck.disabled = true;
  setError(null);
  void (async () => {
    try {
      const res = await getClient().cancelRequest(req.id);
      state.activeRequest = res.request;
      syncRequestAcrossCaches(res.request);
      setNotice(`Verification ${req.short_code} cancelled.`);
      renderLiveSections();
      ensurePollingRunning();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel pending request.');
    } finally {
      el.btnCancelCheck.disabled = false;
    }
  })();
});

el.btnNewCheck.addEventListener('click', () => {
  if (state.pendingDetectedContext) {
    state.detectedContext = state.pendingDetectedContext;
    state.pendingDetectedContext = null;
    state.manualTicketId = null;
    persistCurrentSession();
    void refreshPodContext();
    return;
  }
  openComposeForCurrentTicket({ persistExplicit: true });
});

el.btnCopyCode.addEventListener('click', () => {
  if (!state.activeRequest) return;
  void copyToClipboard(state.activeRequest.short_code, 'Spoken code');
});

el.btnCopyBlurb.addEventListener('click', () => {
  const req = state.activeRequest;
  if (!req) return;
  const blurb = buildCopyBlurb({
    orgName: state.org?.name || 'Our IT Team',
    shortCode: req.short_code,
    confirmUrl: req.confirm_url,
    codeDomain: state.codeOrigin,
    actionSummary: req.action_summary,
    externalRef: req.external_ref,
    expiresAtIso: req.expires_at,
    mode: state.blurbMode,
  });
  void copyToClipboard(
    blurb,
    state.blurbMode === 'zero_link' ? 'Zero-link ticket blurb' : 'Standard ticket blurb',
  );
});

el.btnModeZeroLink.addEventListener('click', () => {
  state.blurbMode = 'zero_link';
  persistCurrentSession();
  renderActiveRequest();
});

el.btnModeStandard.addEventListener('click', () => {
  state.blurbMode = 'standard';
  persistCurrentSession();
  renderActiveRequest();
});

function buildHistoryReceiptUrl(requestId: string): string {
  const origin = normalizeVerifyAppOrigin(state.config.appOrigin).replace(/\/+$/, '');
  return `${origin}/app/history?request=${encodeURIComponent(requestId)}`;
}

el.btnCopyReceipt.addEventListener('click', () => {
  const req = state.activeRequest;
  if (!req) return;
  const historyUrl = buildHistoryReceiptUrl(req.id);
  const text =
    state.psaInternalNote ||
    `✅ 23Verify Confirmed | Code ${req.short_code} | SHA-256 ${req.receipt_hash ?? ''}\nVerify History / Receipt: ${historyUrl}`;
  void copyToClipboard(text, 'Compliance receipt note');
});

el.btnOpenHistoryWeb.addEventListener('click', () => {
  const req = state.activeRequest;
  if (!req) return;
  void chrome.tabs.create({ url: buildHistoryReceiptUrl(req.id) });
});

el.btnPostNote.addEventListener('click', () => {
  const req = state.activeRequest;
  if (!req) return;
  el.btnPostNote.disabled = true;
  el.btnPostNote.textContent = 'Posting…';
  setError(null);
  void (async () => {
    try {
      const res = await getClient().postNote(req.id);
      if (res.psa_internal_note) state.psaInternalNote = res.psa_internal_note;
      const refreshed = await getClient().getRequest(req.id);
      state.activeRequest = refreshed.request;
      state.psaInternalNote = refreshed.psa_internal_note;
      syncRequestAcrossCaches(refreshed.request);
      setNotice('Private internal note posted to Syncro MSP.');
      renderLiveSections();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post note to Syncro MSP.');
    } finally {
      el.btnPostNote.disabled = false;
      el.btnPostNote.textContent = 'Post Note to Syncro';
    }
  })();
});

el.btnToggleEmail.addEventListener('click', () => {
  state.dispatchMode = state.dispatchMode === 'email' ? 'none' : 'email';
  renderActiveRequest();
});

el.btnToggleSms.addEventListener('click', () => {
  state.dispatchMode = state.dispatchMode === 'sms' ? 'none' : 'sms';
  renderActiveRequest();
});

el.formDispatchEmail.addEventListener('submit', (e) => {
  e.preventDefault();
  const req = state.activeRequest;
  if (!req) return;
  el.btnSendEmail.disabled = true;
  setError(null);
  void (async () => {
    try {
      const res = await getClient().notifyRequest(req.id, {
        channel: 'email_zero_link',
        recipient_email: el.inputDispatchEmail.value.trim(),
      });
      state.dispatchMode = 'none';
      setNotice(`Zero-link email sent to ${res.recipient_masked}.`);
      renderActiveRequest();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send email.');
    } finally {
      el.btnSendEmail.disabled = false;
    }
  })();
});

el.formDispatchSms.addEventListener('submit', (e) => {
  e.preventDefault();
  const req = state.activeRequest;
  if (!req) return;
  el.btnSendSms.disabled = true;
  setError(null);
  void (async () => {
    try {
      const res = await getClient().notifyRequest(req.id, {
        channel: 'sms_code_only',
        recipient_mobile: el.inputDispatchSms.value.trim(),
      });
      state.dispatchMode = 'none';
      setNotice(`Code-only SMS sent to ${res.recipient_masked}.`);
      renderActiveRequest();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send SMS.');
    } finally {
      el.btnSendSms.disabled = false;
    }
  })();
});

// ==================== PHASE C: QUICK START CONTROLLERS ====================

function renderQuickStartBar(): void {
  const effectiveTicket = getEffectiveTicketId();
  const showQuickStart = !effectiveTicket;
  el.qsBar.classList.toggle('is-hidden', !showQuickStart);
  el.fieldExternalRef.classList.toggle('is-hidden', !showQuickStart);
  if (!showQuickStart) return;

  const tabReadAllowed = state.config.allowQuickStartTabRead;
  el.btnQsReadTab.classList.toggle('is-hidden', !tabReadAllowed);
  el.qsPolicyDisabled.classList.toggle('is-hidden', tabReadAllowed);
  el.qsHintText.textContent = tabReadAllowed
    ? 'Any PSA / CRM · Alt+Shift+V or Right-click'
    : 'Smart Paste & manual mode';

  if (state.quickStartPermissionMsg && tabReadAllowed) {
    el.qsPermissionText.textContent = state.quickStartPermissionMsg;
    el.btnQsGrantOrigin.classList.toggle('is-hidden', !state.quickStartPendingOrigin);
    if (state.quickStartPendingOrigin) {
      try {
        const host = new URL(state.quickStartPendingOrigin).hostname;
        el.btnQsGrantOrigin.textContent = `Allow ${host}`;
      } catch {
        el.btnQsGrantOrigin.textContent = 'Allow This Site Once';
      }
    }
    el.qsPermissionBox.classList.remove('is-hidden');
  } else {
    el.qsPermissionBox.classList.add('is-hidden');
  }

  el.qsPasteDrawer.classList.toggle('is-hidden', !state.quickStartPasteOpen);

  const snap = state.quickStartSnapshot;
  if (!snap) {
    el.qsPrefillBanner.classList.add('is-hidden');
    return;
  }

  const originLabel =
    snap.source === 'clipboard'
      ? 'Smart Paste'
      : snap.source === 'selection'
        ? `selection on ${snap.host || snap.psaLabel}`
        : snap.host || snap.psaLabel;
  el.qsPrefillSummary.textContent = `Pre-filled from ${originLabel} — review before sending`;

  if (snap.redactedCount > 0) {
    el.qsRedactionPill.textContent = `🛡 ${snap.redactedCount} sensitive ID${snap.redactedCount === 1 ? '' : 's'} stripped locally (APP 9)`;
    el.qsRedactionPill.classList.remove('is-hidden');
  } else {
    el.qsRedactionPill.classList.add('is-hidden');
  }

  el.qsAltChips.replaceChildren();
  const hasAlts = snap.alternateEmails.length > 0 || snap.alternatePhones.length > 0;
  el.qsAltChips.classList.toggle('is-hidden', !hasAlts);
  for (const email of snap.alternateEmails) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'v23x-qs-chip';
    chip.textContent = `Use ${email}`;
    chip.addEventListener('click', () => {
      el.inputCallerEmail.value = email;
      setNotice(`Caller email set to ${email}.`);
    });
    el.qsAltChips.appendChild(chip);
  }
  for (const phone of snap.alternatePhones) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'v23x-qs-chip';
    chip.textContent = `Use ${phone}`;
    chip.addEventListener('click', () => {
      el.inputCallerMobile.value = phone;
      setNotice(`Caller mobile set to ${phone}.`);
    });
    el.qsAltChips.appendChild(chip);
  }
  el.qsPrefillBanner.classList.remove('is-hidden');
}

function applyQuickStartSnapshot(snapshot: QuickStartSnapshot): void {
  state.quickStartSnapshot = snapshot;
  state.quickStartPasteOpen = false;
  state.quickStartPermissionMsg = null;
  state.quickStartPendingOrigin = null;
  state.manualTicketId = null;
  state.activeTab = 'ticket';
  state.activeRequest = null;

  if (snapshot.ticketRef) {
    el.inputExternalRef.value = snapshot.ticketRef;
  }
  if (snapshot.callerName) {
    el.inputCallerName.value = snapshot.callerName;
  }
  if (snapshot.callerEmail) {
    el.inputCallerEmail.value = snapshot.callerEmail;
  }
  if (snapshot.callerMobile) {
    el.inputCallerMobile.value = snapshot.callerMobile;
  }

  const refSuffix = snapshot.ticketRef ? ` (${snapshot.ticketRef})` : '';
  if (snapshot.ticketSubject) {
    el.inputActionSummary.value = `Verify caller${refSuffix}: ${snapshot.ticketSubject.slice(0, 100)}`;
  } else if (snapshot.ticketRef) {
    el.inputActionSummary.value = `Verify caller identity — ${snapshot.psaLabel} ${snapshot.ticketRef}`;
  } else if (!el.inputActionSummary.value.trim()) {
    el.inputActionSummary.value = `Verify caller identity — ${snapshot.psaLabel}`;
  }

  const extractedFields = [
    snapshot.callerName ? 'name' : null,
    snapshot.callerEmail ? 'email' : null,
    snapshot.callerMobile ? 'phone' : null,
    snapshot.ticketRef ? 'ticket ref' : null,
  ].filter(Boolean);

  setError(null);
  setNotice(
    extractedFields.length > 0
      ? `Quick Start pre-filled ${extractedFields.join(', ')} from ${snapshot.psaLabel}. Review before generating code.`
      : `Quick Start connected to ${snapshot.psaLabel}. Enter or paste caller details below.`,
  );
  render();
}

async function triggerQuickStartTabRead(): Promise<void> {
  if (!state.config.allowQuickStartTabRead) {
    setError('Quick Start tab reading is disabled by your IT policy.');
    return;
  }
  el.btnQsReadTab.disabled = true;
  setError(null);
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'v23:read_active_tab_quick_start',
    })) as QuickStartReadResponse | undefined;

    if (!res) {
      setError('Extension background worker did not respond. Try again.');
      return;
    }
    if (res.ok) {
      applyQuickStartSnapshot(res.snapshot);
      return;
    }
    if (res.code === 'needs_host_permission') {
      state.quickStartPermissionMsg = res.error;
      state.quickStartPendingOrigin = res.origin ?? null;
      render();
      return;
    }
    setError(res.error);
  } catch (err) {
    setError(err instanceof Error ? err.message : 'Unable to read active tab.');
  } finally {
    el.btnQsReadTab.disabled = false;
  }
}

el.btnQsReadTab.addEventListener('click', () => {
  void triggerQuickStartTabRead();
});

el.btnQsGrantOrigin.addEventListener('click', () => {
  const origin = state.quickStartPendingOrigin;
  if (!origin) return;
  el.btnQsGrantOrigin.disabled = true;
  void (async () => {
    try {
      const granted = await requestQuickStartHostPermission(origin);
      if (granted) {
        state.quickStartPermissionMsg = null;
        state.quickStartPendingOrigin = null;
        await triggerQuickStartTabRead();
      } else {
        setError(`Site access was declined for ${origin}. Use Alt+Shift+V, Right-click, or Smart Paste instead.`);
      }
    } finally {
      el.btnQsGrantOrigin.disabled = false;
    }
  })();
});

el.btnQsDismissPerm.addEventListener('click', () => {
  state.quickStartPermissionMsg = null;
  state.quickStartPendingOrigin = null;
  render();
});

el.btnQsSmartPaste.addEventListener('click', () => {
  state.quickStartPasteOpen = !state.quickStartPasteOpen;
  render();
  if (state.quickStartPasteOpen) {
    el.inputQsPaste.focus();
  }
});

el.btnQsCancelPaste.addEventListener('click', () => {
  state.quickStartPasteOpen = false;
  el.inputQsPaste.value = '';
  render();
});

el.btnQsApplyPaste.addEventListener('click', () => {
  const raw = el.inputQsPaste.value.trim();
  if (!raw) {
    setError('Paste ticket text, a caller signature, or contact details first.');
    return;
  }
  const snapshot = parseQuickStartFromClipboardText(raw, {
    excludeEmail: state.actorUser?.email || state.config.userEmail,
  });
  el.inputQsPaste.value = '';
  applyQuickStartSnapshot(snapshot);
});

el.btnQsClear.addEventListener('click', () => {
  state.quickStartSnapshot = null;
  el.inputExternalRef.value = '';
  el.inputCallerName.value = '';
  el.inputCallerEmail.value = '';
  el.inputCallerMobile.value = '';
  setNotice('Cleared Quick Start pre-fill.');
  render();
});

// Listen for real-time tab updates from background.ts
chrome.runtime.onMessage.addListener((rawMessage) => {
  const msg = rawMessage as Partial<ExtensionMessage> | null;
  if (msg?.type === 'v23:active_ticket_changed' && msg.context) {
    handleIncomingTabContext(msg.context);
  }
  if (msg?.type === 'v23:quick_start_captured' && msg.snapshot) {
    applyQuickStartSnapshot(msg.snapshot);
  }
});

// React if Enterprise Managed Policy changes while panel is open
chrome.storage.onChanged.addListener((_changes, areaName) => {
  if (areaName !== 'managed') return;
  void loadExtensionConfig().then((cfg) => {
    state.config = cfg;
    render();
    if (hasConfiguredAuth(cfg)) void refreshPodContext();
  });
});

// Bootstrap
async function bootstrap(): Promise<void> {
  await hydrateExtensionCorrelationId();
  renderCorrelationTrace();
  state.config = await loadExtensionConfig();
  let pendingQuickStart: QuickStartSnapshot | null = null;
  try {
    const res = (await chrome.runtime.sendMessage({
      type: 'v23:get_active_ticket',
    })) as { ok?: boolean; context?: PsaDetectedContext } | undefined;
    if (res?.context) {
      state.detectedContext = res.context;
    }
    const qsRes = (await chrome.runtime.sendMessage({
      type: 'v23:get_pending_quick_start',
    })) as { ok?: boolean; snapshot?: QuickStartSnapshot | null } | undefined;
    if (qsRes?.snapshot) {
      pendingQuickStart = qsRes.snapshot;
    }
  } catch {
    // Service worker may still be waking; fallback until next tab event.
  }

  render();
  if (hasConfiguredAuth(state.config)) {
    await refreshPodContext({ initialLoad: true });
    if (pendingQuickStart && !getEffectiveTicketId()) {
      applyQuickStartSnapshot(pendingQuickStart);
    }
  }
}

void bootstrap();
