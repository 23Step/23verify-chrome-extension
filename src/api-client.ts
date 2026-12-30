import {
  VERIFY23_CORRELATION_HEADER,
  VERIFY23_REQUEST_ID_HEADER,
  getOrCreateExtensionCorrelationId,
  recordLastServerRequestId,
} from './correlation.js';
import type {
  CancelPodRequestResponse,
  CreatePodRequestResponse,
  ExtensionAuthPollResponse,
  ExtensionAuthStartResponse,
  ListPodRequestsResponse,
  NotifyPodRequestResponse,
  PodBsbScreenResponse,
  PollPodRequestResponse,
  PostPodNoteResponse,
  PsaPodContextResponse,
  SupportedExtensionPsa,
  VerifyNotificationChannel,
} from './types.js';

export class ExtensionApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requiredPlan?: string;
  readonly requestId?: string | null;
  readonly correlationId?: string;

  constructor(
    message: string,
    status: number,
    code?: string,
    requiredPlan?: string,
    trace?: { requestId?: string | null; correlationId?: string },
  ) {
    super(message);
    this.name = 'ExtensionApiError';
    this.status = status;
    this.code = code;
    this.requiredPlan = requiredPlan;
    this.requestId = trace?.requestId ?? null;
    this.correlationId = trace?.correlationId;
  }
}

export interface PodApiClientOptions {
  appOrigin: string;
  extensionToken: string;
  orgSlug?: string;
  fetchImpl?: typeof fetch;
}

async function fetchExtensionJson<T>(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch,
): Promise<T> {
  const correlationId = getOrCreateExtensionCorrelationId();
  const headers = new Headers(init.headers ?? {});
  headers.set('Accept', 'application/json');
  headers.set(VERIFY23_CORRELATION_HEADER, correlationId);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetchFn(url, {
    ...init,
    headers,
    credentials: 'omit',
    cache: 'no-store',
  });

  const serverRequestId = res.headers.get(VERIFY23_REQUEST_ID_HEADER);
  if (serverRequestId) {
    recordLastServerRequestId(serverRequestId);
  }

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    code?: string;
    required_plan?: string;
  };

  if (!res.ok) {
    throw new ExtensionApiError(
      data.error || data.message || `Request failed (HTTP ${res.status})`,
      res.status,
      data.code,
      data.required_plan,
      { requestId: serverRequestId, correlationId },
    );
  }

  return data as T;
}

export function startExtensionAuth(
  appOrigin: string,
  fetchImpl?: typeof fetch,
  opts?: { orgSlug?: string },
): Promise<ExtensionAuthStartResponse> {
  const baseOrigin = appOrigin.replace(/\/+$/, '');
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  const orgSlug = opts?.orgSlug?.trim();
  return fetchExtensionJson<ExtensionAuthStartResponse>(
    `${baseOrigin}/api/v1/psa-pod/extension-auth/start`,
    {
      method: 'POST',
      body: JSON.stringify(orgSlug ? { org_slug: orgSlug } : {}),
    },
    fetchFn,
  );
}

export function pollExtensionAuth(
  appOrigin: string,
  input: { handoffId: string; pollSecret: string },
  fetchImpl?: typeof fetch,
): Promise<ExtensionAuthPollResponse> {
  const baseOrigin = appOrigin.replace(/\/+$/, '');
  const fetchFn = fetchImpl ?? globalThis.fetch.bind(globalThis);
  return fetchExtensionJson<ExtensionAuthPollResponse>(
    `${baseOrigin}/api/v1/psa-pod/extension-auth/poll`,
    {
      method: 'POST',
      body: JSON.stringify({
        handoff_id: input.handoffId,
        poll_secret: input.pollSecret,
      }),
    },
    fetchFn,
  );
}

export function createPodApiClient(opts: PodApiClientOptions) {
  const baseOrigin = opts.appOrigin.replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers ?? {});
    const extToken = (opts.extensionToken ?? '').trim();
    if (extToken) {
      headers.set('Authorization', `Bearer ${extToken}`);
      headers.set('X-23Verify-Extension-Token', extToken);
    }
    return fetchExtensionJson<T>(`${baseOrigin}${path}`, { ...init, headers }, fetchFn);
  }

  function orgQuerySuffix(leading: '?' | '&' = '?'): string {
    const slug = (opts.orgSlug ?? '').trim();
    return slug ? `${leading}org=${encodeURIComponent(slug)}` : '';
  }

  return {
    getContext(input: { psa: SupportedExtensionPsa; ticketId?: string | null }) {
      const params = new URLSearchParams();
      params.set('psa', input.psa);
      if (opts.orgSlug?.trim()) params.set('org', opts.orgSlug.trim());
      if (input.ticketId?.trim()) params.set('ticket_id', input.ticketId.trim());
      return requestJson<PsaPodContextResponse>(`/api/v1/psa-pod/context?${params.toString()}`);
    },

    listRequests(input?: {
      view?: 'all' | 'active' | 'history';
      status?: string;
      psa?: SupportedExtensionPsa;
      ticketId?: string | null;
      search?: string;
      page?: number;
      pageSize?: number;
    }) {
      const params = new URLSearchParams();
      if (opts.orgSlug?.trim()) params.set('org', opts.orgSlug.trim());
      if (input?.view) params.set('view', input.view);
      if (input?.status && input.status !== 'all') params.set('status', input.status);
      if (input?.psa) params.set('psa', input.psa);
      if (input?.ticketId?.trim()) params.set('ticket_id', input.ticketId.trim());
      if (input?.search?.trim()) params.set('search', input.search.trim());
      if (input?.page && input.page > 1) params.set('page', String(input.page));
      if (input?.pageSize) params.set('page_size', String(input.pageSize));
      const qs = params.toString();
      return requestJson<ListPodRequestsResponse>(`/api/v1/psa-pod/requests${qs ? `?${qs}` : ''}`);
    },

    createRequest(payload: Record<string, unknown>) {
      return requestJson<CreatePodRequestResponse>(
        `/api/v1/psa-pod/requests${orgQuerySuffix('?')}`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    },

    getRequest(requestId: string) {
      return requestJson<PollPodRequestResponse>(
        `/api/v1/psa-pod/requests/${encodeURIComponent(requestId)}${orgQuerySuffix('?')}`,
      );
    },

    notifyRequest(
      requestId: string,
      payload: {
        channel: VerifyNotificationChannel;
        recipient_email?: string;
        recipient_mobile?: string;
      },
    ) {
      return requestJson<NotifyPodRequestResponse>(
        `/api/v1/psa-pod/requests/${encodeURIComponent(requestId)}/notify${orgQuerySuffix('?')}`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    },

    postNote(requestId: string) {
      return requestJson<PostPodNoteResponse>(
        `/api/v1/psa-pod/requests/${encodeURIComponent(requestId)}/post-note${orgQuerySuffix('?')}`,
        {
          method: 'POST',
        },
      );
    },

    cancelRequest(requestId: string) {
      return requestJson<CancelPodRequestResponse>(
        `/api/v1/psa-pod/requests/${encodeURIComponent(requestId)}/cancel${orgQuerySuffix('?')}`,
        {
          method: 'POST',
        },
      );
    },

    screenBsb(bsb: string) {
      return requestJson<PodBsbScreenResponse>(
        `/api/v1/psa-pod/screen${orgQuerySuffix('?')}`,
        {
          method: 'POST',
          body: JSON.stringify({ bsb }),
        },
      );
    },

    logoutExtension() {
      return requestJson<{ ok: boolean }>('/api/v1/psa-pod/extension-auth/logout', {
        method: 'POST',
        body: JSON.stringify({}),
      });
    },
  };
}
