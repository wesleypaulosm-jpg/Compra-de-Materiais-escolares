import {
  DiscountConfig,
  GradeList,
  SpreadsheetOrder,
  UserAccount,
  UserInvite,
  UserRole,
} from '../types/stationery';
import { auth } from './firebase';
import { SupabaseStatusResponse } from './supabaseSchema';

export interface SupabaseWorkspacePayload {
  lists: GradeList[];
  activeListId: string;
  discountConfig: DiscountConfig;
}

export interface SupabaseBootstrapResponse {
  ready: boolean;
  status?: SupabaseStatusResponse;
  error?: string;
  account?: UserAccount;
  sharedWorkspace?: SupabaseWorkspacePayload | null;
  personalWorkspace?: SupabaseWorkspacePayload | null;
  orders?: SpreadsheetOrder[];
  users?: UserAccount[];
  invites?: UserInvite[];
}

export interface SupabaseAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: {
    uid: string;
    email: string;
    displayName: string;
    emailVerified: boolean;
  };
}

const SB_SESSION_KEY = 'listacoletiva_sb_session_v1';
const sessionListeners = new Set<
  (session: SupabaseAuthSession | null) => void
>();

export function getSupabaseSession(): SupabaseAuthSession | null {
  try {
    const raw = sessionStorage.getItem(SB_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SupabaseAuthSession;
    if (!parsed?.accessToken || !parsed?.user?.uid) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function setSupabaseSession(session: SupabaseAuthSession | null): void {
  try {
    if (session) {
      sessionStorage.setItem(SB_SESSION_KEY, JSON.stringify(session));
    } else {
      sessionStorage.removeItem(SB_SESSION_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  for (const listener of sessionListeners) {
    listener(session);
  }
}

export function clearSupabaseSession(): void {
  setSupabaseSession(null);
}

export function onSupabaseSessionChange(
  listener: (session: SupabaseAuthSession | null) => void
): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

let refreshingPromise: Promise<SupabaseAuthSession | null> | null = null;

async function ensureFreshSupabaseSession(
  current: SupabaseAuthSession
): Promise<SupabaseAuthSession | null> {
  if (current.expiresAt > Date.now() + 60_000) {
    return current;
  }
  if (!current.refreshToken) {
    return current;
  }
  if (refreshingPromise) {
    return refreshingPromise;
  }
  refreshingPromise = (async () => {
    try {
      const resp = await fetch('/api/supabase/refresh-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      if (!resp.ok) {
        clearSupabaseSession();
        return null;
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        session?: SupabaseAuthSession;
      };
      if (data.ok && data.session) {
        setSupabaseSession(data.session);
        return data.session;
      }
      clearSupabaseSession();
      return null;
    } catch {
      return current;
    } finally {
      refreshingPromise = null;
    }
  })();
  return refreshingPromise;
}

let supabaseBackendReady = false;

export function isSupabaseBackendReady(): boolean {
  return supabaseBackendReady;
}

export function setSupabaseBackendReady(ready: boolean): void {
  supabaseBackendReady = ready;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (user) {
    const token = await user.getIdToken();
    return {
      Authorization: `Bearer ${token}`,
      'X-Auth-Provider': 'firebase',
      'Content-Type': 'application/json',
    };
  }

  const sbSession = getSupabaseSession();
  if (sbSession) {
    const fresh = await ensureFreshSupabaseSession(sbSession);
    if (fresh?.accessToken) {
      return {
        Authorization: `Bearer ${fresh.accessToken}`,
        'X-Auth-Provider': 'supabase',
        'Content-Type': 'application/json',
      };
    }
  }

  throw new Error('Usuário não autenticado.');
}

async function apiRequest<T>(
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    timeoutMs?: number;
  }
): Promise<T> {
  const headers = await getAuthHeaders();
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(),
    options?.timeoutMs ?? 12000
  );

  try {
    const resp = await fetch(path, {
      method: options?.method || 'GET',
      headers,
      body:
        options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await resp.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!resp.ok) {
      const errMsg =
        data &&
        typeof data === 'object' &&
        'error' in data &&
        typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `Erro HTTP ${resp.status}`;
      throw new Error(errMsg);
    }

    return data as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchSupabaseStatus(): Promise<SupabaseStatusResponse | null> {
  try {
    const status = await apiRequest<SupabaseStatusResponse>(
      '/api/supabase/status',
      { timeoutMs: 8000 }
    );
    setSupabaseBackendReady(Boolean(status?.configured && status?.tablesReady));
    return status;
  } catch {
    return null;
  }
}

export async function bootstrapSupabase(
  preferredName?: string,
  supabaseProof?: string
): Promise<SupabaseBootstrapResponse | null> {
  try {
    const headers = await getAuthHeaders();
    if (supabaseProof) {
      headers['X-Supabase-Proof'] = supabaseProof;
    }
    const qs = preferredName
      ? `?preferredName=${encodeURIComponent(preferredName)}`
      : '';
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetch(`/api/supabase/bootstrap${qs}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const text = await resp.text();
      const res = text ? (JSON.parse(text) as SupabaseBootstrapResponse) : null;
      setSupabaseBackendReady(Boolean(res?.ready));
      return res;
    } finally {
      window.clearTimeout(timer);
    }
  } catch (err) {
    console.warn('Supabase bootstrap fallback:', err);
    return null;
  }
}

export interface VerifySupabaseLoginResult {
  ok: boolean;
  verified: boolean;
  reason?: string;
  displayName?: string;
  supabaseProof?: string;
  session?: SupabaseAuthSession;
}

export async function verifySupabaseLogin(params: {
  email: string;
  password: string;
}): Promise<VerifySupabaseLoginResult | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch('/api/supabase/verify-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: controller.signal,
    });
    const text = await resp.text();
    if (!text) return null;
    return JSON.parse(text) as VerifySupabaseLoginResult;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchSupabaseOrders(): Promise<SpreadsheetOrder[]> {
  const res = await apiRequest<{ orders: SpreadsheetOrder[] }>(
    '/api/supabase/orders'
  );
  return Array.isArray(res.orders) ? res.orders : [];
}

export async function saveSupabaseWorkspace(params: {
  scope: 'shared' | 'personal';
  activeListId: string;
  lists: GradeList[];
  discountConfig: DiscountConfig;
}): Promise<void> {
  await apiRequest('/api/supabase/workspace', {
    method: 'PUT',
    body: params,
  });
}

export async function upsertSupabaseOrder(
  order: Record<string, unknown>
): Promise<SpreadsheetOrder> {
  const res = await apiRequest<{ ok: boolean; order: SpreadsheetOrder }>(
    '/api/supabase/orders/upsert',
    {
      method: 'POST',
      body: { order },
    }
  );
  return res.order;
}

export async function patchSupabaseOrder(
  orderId: string,
  patch: Record<string, unknown>
): Promise<SpreadsheetOrder | null> {
  const res = await apiRequest<{ ok: boolean; order: SpreadsheetOrder | null }>(
    `/api/supabase/orders/${encodeURIComponent(orderId)}`,
    {
      method: 'PATCH',
      body: patch,
    }
  );
  return res.order ?? null;
}

export async function deleteSupabaseOrder(orderId: string): Promise<void> {
  await apiRequest(`/api/supabase/orders/${encodeURIComponent(orderId)}`, {
    method: 'DELETE',
  });
}

export interface SupabaseAuthSyncResult {
  ok: boolean;
  user?: UserAccount | null;
  authStatus?: {
    created: boolean;
    alreadyExists: boolean;
    error?: string;
  };
}

export async function syncSelfToSupabaseAuth(params: {
  displayName?: string;
  password?: string;
}): Promise<SupabaseAuthSyncResult | null> {
  try {
    return await apiRequest<SupabaseAuthSyncResult>('/api/supabase/auth-sync-user', {
      method: 'POST',
      body: params,
      timeoutMs: 10000,
    });
  } catch {
    return null;
  }
}

export async function upsertSupabaseUser(user: {
  uid?: string;
  displayName: string;
  email: string;
  password?: string;
  role: UserRole;
  active: boolean;
}): Promise<SupabaseAuthSyncResult> {
  return apiRequest<SupabaseAuthSyncResult>('/api/supabase/users', {
    method: 'POST',
    body: user,
  });
}

export async function patchSupabaseUser(
  uid: string,
  patch: {
    role?: UserRole;
    active?: boolean;
    displayName?: string;
  }
): Promise<void> {
  await apiRequest(`/api/supabase/users/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    body: patch,
  });
}

export async function deleteSupabaseUser(
  uid: string
): Promise<{ ok: boolean; authDeleted?: boolean; authWarning?: string }> {
  return apiRequest<{ ok: boolean; authDeleted?: boolean; authWarning?: string }>(
    `/api/supabase/users/${encodeURIComponent(uid)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function upsertSupabaseInvite(invite: {
  id: string;
  email: string;
  displayName: string;
  role: 'admin_secundario' | 'usuario';
}): Promise<void> {
  await apiRequest('/api/supabase/invites', {
    method: 'POST',
    body: invite,
  });
}

export async function deleteSupabaseInvite(inviteId: string): Promise<void> {
  await apiRequest(`/api/supabase/invites/${encodeURIComponent(inviteId)}`, {
    method: 'DELETE',
  });
}

export async function migrateToSupabase(payload: {
  users?: UserAccount[];
  invites?: UserInvite[];
  sharedWorkspace?: SupabaseWorkspacePayload | null;
  orders?: SpreadsheetOrder[];
}): Promise<{
  ok: boolean;
  summary?: {
    users: number;
    invites: number;
    workspaces: number;
    orders: number;
  };
  error?: string;
}> {
  return apiRequest('/api/supabase/migrate', {
    method: 'POST',
    body: payload,
    timeoutMs: 15000,
  });
}
