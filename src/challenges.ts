import {
  MAX_VERIFY_CUSTOM_FIELD_VALUE_CHARS,
  type ChallengeBuiltinFieldKey,
  type ChallengeFieldMode,
  type KycStrength,
  type PodCapabilities,
  type PsaPodTicketContextDto,
  type SurfaceChallengeCatalogDto,
  type SurfaceChallengeOption,
  type VerifyRequestKind,
} from './types.js';

export function buildFallbackExtensionCatalog(
  caps: PodCapabilities | null,
): SurfaceChallengeCatalogDto {
  const allowStrong = caps?.allow_strong !== false;
  return {
    surface: 'psa_pod',
    policy: {
      block_bank_requests: false,
      block_strong_3fa_when_bank_blocked: true,
      min_strength: null,
      max_strength: null,
      allow_ad_hoc_custom_fields: true,
      require_template_on_psa_pod: false,
    },
    bank_disallowed: false,
    patient_disallowed: false,
    allowed_strengths: allowStrong ? ['lite', 'standard', 'strong'] : ['lite', 'standard'],
    items: [
      {
        type: 'builtin',
        id: 'caller_verify',
        kind: 'caller_verify',
        label: 'Verify Caller',
        description: 'General anti-vishing caller identity check.',
        default_strength: 'standard',
        builtin_fields: {},
      },
      {
        type: 'builtin',
        id: 'bsb_verify',
        kind: 'bsb_verify',
        label: 'Verify BSB / Bank',
        description: 'APRA ADI BSB & supplier bank verification.',
        default_strength: allowStrong ? 'strong' : 'standard',
        builtin_fields: {},
      },
      {
        type: 'builtin',
        id: 'action_approval',
        kind: 'action_approval',
        label: 'Action Approval',
        description: 'Explicit sign-off receipt with optional amount and custom fields.',
        default_strength: allowStrong ? 'strong' : 'standard',
        builtin_fields: {},
      },
      {
        type: 'builtin',
        id: 'patient_verify',
        kind: 'patient_verify',
        label: 'Verify Patient',
        description: 'RACGP CG2 Australian Medicare + Photo ID verification.',
        default_strength: 'standard',
        builtin_fields: {},
      },
    ],
  };
}

export function getChallengeOptionKey(opt: Pick<SurfaceChallengeOption, 'type' | 'id'>): string {
  return `${opt.type}:${opt.id}`;
}

export function resolveSelectedExtensionChallenge(
  catalog: SurfaceChallengeCatalogDto,
  selectedKey: string | null,
): SurfaceChallengeOption | null {
  if (catalog.items.length === 0) return null;
  if (selectedKey) {
    const found = catalog.items.find((it) => getChallengeOptionKey(it) === selectedKey);
    if (found) return found;
  }
  return catalog.items[0] ?? null;
}

export function resolveExtensionBuiltinFieldMode(
  option: SurfaceChallengeOption | null,
  key: ChallengeBuiltinFieldKey,
): ChallengeFieldMode {
  if (!option) return key === 'amount_aud' ? 'hidden' : 'optional';
  const configured = option.builtin_fields?.[key];
  if (key === 'amount_aud') {
    if (option.kind !== 'action_approval' && option.kind !== 'bsb_verify') return 'hidden';
    if (configured) return configured;
    return option.type === 'custom' ? 'hidden' : 'optional';
  }
  if (key === 'action_summary') {
    if (option.type !== 'custom') return 'optional';
    return configured ?? 'optional';
  }
  return configured ?? 'optional';
}

export function getExtensionAllowedStrengths(
  catalog: SurfaceChallengeCatalogDto,
  kind: VerifyRequestKind,
): KycStrength[] {
  return catalog.allowed_strengths.filter((s) => !(kind === 'patient_verify' && s === 'lite'));
}

function normalizeLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

function formatProviderLabel(provider: string | null | undefined): string {
  switch ((provider ?? 'syncro').toLowerCase()) {
    case 'syncro':
      return 'Syncro';
    case 'halopsa':
      return 'HaloPSA';
    case 'connectwise':
      return 'ConnectWise';
    case 'autotask':
      return 'Autotask';
    case 'atera':
      return 'Atera';
    default:
      return 'Ticket';
  }
}

function lookupPsaField(
  psaFields: Record<string, string> | undefined,
  fieldName: string,
): { key: string; value: string } | null {
  if (!psaFields) return null;
  const trimmed = fieldName.trim();
  if (!trimmed) return null;
  if (Object.prototype.hasOwnProperty.call(psaFields, trimmed) && psaFields[trimmed]?.trim()) {
    return { key: trimmed, value: psaFields[trimmed]!.trim() };
  }
  const target = normalizeLookupKey(trimmed);
  for (const [k, v] of Object.entries(psaFields)) {
    if (normalizeLookupKey(k) === target && v.trim()) {
      return { key: k, value: v.trim() };
    }
  }
  return null;
}

function resolveSegment(
  rawSegment: string,
  ticketCtx: PsaPodTicketContextDto | null,
  fallbackTicketId: string | null,
  allowPiiTokens: boolean,
): { value: string; source: string } | null {
  const seg = rawSegment.trim();
  if (!seg) return null;
  const providerLabel = formatProviderLabel(ticketCtx?.psa_provider);

  const psaMatch = seg.match(/^psa_field[:.](.+)$/i);
  if (psaMatch) {
    const hit = lookupPsaField(ticketCtx?.psa_fields, psaMatch[1] ?? '');
    return hit ? { value: hit.value, source: `${providerLabel}: ${hit.key}` } : null;
  }

  const read = (v: string | null | undefined, max = 180): string =>
    (v ?? '').replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);

  switch (seg.toLowerCase()) {
    case 'ticket_number': {
      const val = read(ticketCtx?.ticket_number ?? ticketCtx?.ticket_id ?? fallbackTicketId, 64);
      return val ? { value: val, source: `${providerLabel}: Ticket #` } : null;
    }
    case 'ticket_id': {
      const val = read(ticketCtx?.ticket_id ?? fallbackTicketId ?? ticketCtx?.ticket_number, 64);
      return val ? { value: val, source: `${providerLabel}: Ticket ID` } : null;
    }
    case 'external_ref': {
      const val = read(ticketCtx?.ticket_number ?? ticketCtx?.ticket_id ?? fallbackTicketId, 120);
      return val ? { value: val, source: `${providerLabel}: Reference` } : null;
    }
    case 'ticket_summary': {
      const val = read(ticketCtx?.ticket_summary, 120);
      return val ? { value: val, source: `${providerLabel}: Summary` } : null;
    }
    case 'company_name': {
      const val = read(ticketCtx?.company_name, 120);
      return val ? { value: val, source: `${providerLabel}: Company` } : null;
    }
    case 'psa_provider': {
      const val = read(ticketCtx?.psa_provider ?? 'syncro', 32).toUpperCase();
      return val ? { value: val, source: 'PSA Provider' } : null;
    }
    case 'asset_name': {
      const val = read(ticketCtx?.asset_name, 120);
      return val ? { value: val, source: `${providerLabel}: Asset` } : null;
    }
    case 'asset_serial': {
      const val = read(ticketCtx?.asset_serial, 80);
      return val ? { value: val, source: `${providerLabel}: Asset Serial` } : null;
    }
    case 'tech_name': {
      const val = read(ticketCtx?.tech_name, 100);
      return val ? { value: val, source: `${providerLabel}: Technician` } : null;
    }
    case 'ticket_status': {
      const val = read(ticketCtx?.ticket_status, 64);
      return val ? { value: val, source: `${providerLabel}: Status` } : null;
    }
    case 'ticket_type': {
      const val = read(ticketCtx?.ticket_type, 80);
      return val ? { value: val, source: `${providerLabel}: Type` } : null;
    }
    case 'ticket_priority': {
      const val = read(ticketCtx?.ticket_priority, 40);
      return val ? { value: val, source: `${providerLabel}: Priority` } : null;
    }
    case 'site_name': {
      const val = read(ticketCtx?.site_name, 100);
      return val ? { value: val, source: `${providerLabel}: Site` } : null;
    }
    case 'caller_name': {
      if (!allowPiiTokens) return null;
      const val = read(ticketCtx?.caller_name, 120);
      return val ? { value: val, source: `${providerLabel}: Caller Name` } : null;
    }
    case 'caller_email': {
      if (!allowPiiTokens) return null;
      const val = read(ticketCtx?.caller_email, 160);
      return val ? { value: val, source: `${providerLabel}: Caller Email` } : null;
    }
    case 'caller_mobile': {
      if (!allowPiiTokens) return null;
      const val = read(ticketCtx?.caller_mobile, 40);
      return val ? { value: val, source: `${providerLabel}: Caller Mobile` } : null;
    }
    default:
      return null;
  }
}

export function renderExtensionActionSummary(
  template: string,
  ticketCtx: PsaPodTicketContextDto | null,
  fallbackTicketId: string | null,
): string {
  let rendered = template.replace(/\{\{([^}]+)\}\}/g, (_m, expr: string) => {
    for (const seg of expr.split('|')) {
      const hit = resolveSegment(seg, ticketCtx, fallbackTicketId, false);
      if (hit) return hit.value;
    }
    return '';
  });

  rendered = rendered
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/(?:\s*[—–-]\s*|\s+)(?:ticket|ref|reference)\s*#?\s*(?=$|[—–-])/gi, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s—–:|,-]+$/g, '')
    .trim();

  return (rendered || 'Verify caller identity').slice(0, 240);
}

export function renderExtensionFieldValue(
  template: string | null | undefined,
  ticketCtx: PsaPodTicketContextDto | null,
  fallbackTicketId: string | null,
): { value: string; matchedSource: string | null } {
  const raw = (template ?? '').trim();
  if (!raw) return { value: '', matchedSource: null };
  if (!/\{\{[^}]+\}\}/.test(raw)) {
    return { value: raw.slice(0, MAX_VERIFY_CUSTOM_FIELD_VALUE_CHARS), matchedSource: null };
  }

  const sources: string[] = [];
  const rendered = raw
    .replace(/\{\{([^}]+)\}\}/g, (_m, expr: string) => {
      for (const seg of expr.split('|')) {
        const hit = resolveSegment(seg, ticketCtx, fallbackTicketId, true);
        if (hit) {
          if (!sources.includes(hit.source)) sources.push(hit.source);
          return hit.value;
        }
      }
      return '';
    })
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_VERIFY_CUSTOM_FIELD_VALUE_CHARS);

  const staticRemainder = raw
    .replace(/\{\{[^}]+\}\}/g, '')
    .replace(/[—–\-:|,/()[\]#\s]+/g, '');
  if (sources.length === 0 && !staticRemainder) {
    return { value: '', matchedSource: null };
  }

  return {
    value: rendered,
    matchedSource: sources.length > 0 ? sources.join(' + ') : null,
  };
}
