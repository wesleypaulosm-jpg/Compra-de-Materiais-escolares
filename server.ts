import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  SUPABASE_REQUIRED_TABLES,
  type SupabaseStatusResponse,
  type SupabaseTableCheck,
} from './src/lib/supabaseSchema';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const SUPER_ADMIN_EMAIL = 'wesleypaulosm@gmail.com';
const VALID_ROLES = new Set(['admin_pleno', 'admin_secundario', 'usuario']);
const VALID_LEVEL_KEYS = new Set([
  'infantil',
  'fund1',
  'fund2',
  'medio',
  'personalizado',
]);
const VALID_ORDER_STATUSES = new Set([
  'pendente',
  'confirmado',
  'pago',
  'entregue',
]);

interface VerifiedAuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
}

interface AuthedRequest extends Request {
  verifiedUser?: VerifiedAuthUser;
}

interface TokenCacheEntry {
  user: VerifiedAuthUser;
  expiresAt: number;
}

const tokenCache = new Map<string, TokenCacheEntry>();
const SERVER_BRIDGE_SECRET = crypto.randomBytes(32);
const verifyLoginAttempts = new Map<string, { count: number; resetAt: number }>();

function checkVerifyLoginRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = verifyLoginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    if (verifyLoginAttempts.size >= 1000) {
      const oldest = verifyLoginAttempts.keys().next().value;
      if (oldest) verifyLoginAttempts.delete(oldest);
    }
    verifyLoginAttempts.set(key, { count: 1, resetAt: now + 5 * 60_000 });
    return true;
  }
  if (entry.count >= 12) {
    return false;
  }
  entry.count += 1;
  return true;
}

function signSupabaseProof(email: string): string {
  const cleanEmail = email.trim().toLowerCase();
  const exp = Date.now() + 120_000;
  const payload = Buffer.from(JSON.stringify({ email: cleanEmail, exp })).toString(
    'base64url'
  );
  const sig = crypto
    .createHmac('sha256', SERVER_BRIDGE_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySupabaseProof(token: string, expectedEmail: string): boolean {
  if (!token || !expectedEmail) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', SERVER_BRIDGE_SECRET)
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as { email?: string; exp?: number };
    if (
      typeof parsed.email !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      return false;
    }
    return parsed.email === expectedEmail.trim().toLowerCase();
  } catch {
    return false;
  }
}

function readFirebaseApiKey(): string {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { apiKey?: string };
    return typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  } catch {
    return '';
  }
}

const FIREBASE_WEB_API_KEY = readFirebaseApiKey();

function cleanEnvVal(raw?: string): string {
  if (!raw) return '';
  let val = raw.trim();
  while (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1).trim();
  }
  val = val.replace(/^Bearer\s+/i, '').trim();
  if (
    !val ||
    /^(MY_|YOUR_|CHANGEME|PLACEHOLDER|REPLACE_ME)/i.test(val) ||
    val === 'undefined' ||
    val === 'null'
  ) {
    return '';
  }
  return val;
}

let serviceRoleRejectedUntil = 0;
let lastRejectedServiceKey = '';
let serviceRoleRestDeniedUntil = 0;
let lastRestDeniedServiceKey = '';

function isServiceRoleRejected(serviceRoleKey: string): boolean {
  if (!serviceRoleKey) return false;
  if (lastRejectedServiceKey !== serviceRoleKey) {
    serviceRoleRejectedUntil = 0;
    return false;
  }
  return Date.now() < serviceRoleRejectedUntil;
}

function markServiceRoleRejected(serviceRoleKey: string): void {
  if (!serviceRoleKey) return;
  lastRejectedServiceKey = serviceRoleKey;
  serviceRoleRejectedUntil = Date.now() + 60_000;
}

function isServiceRoleRestDenied(serviceRoleKey: string): boolean {
  if (!serviceRoleKey) return false;
  if (lastRestDeniedServiceKey !== serviceRoleKey) {
    serviceRoleRestDeniedUntil = 0;
    return false;
  }
  return Date.now() < serviceRoleRestDeniedUntil;
}

function markServiceRoleRestDenied(serviceRoleKey: string): void {
  if (!serviceRoleKey) return;
  lastRestDeniedServiceKey = serviceRoleKey;
  serviceRoleRestDeniedUntil = Date.now() + 60_000;
}

function getSupabaseConfig(): {
  configured: boolean;
  baseUrl: string;
  apiKey: string;
  anonKey: string;
  serviceRoleKey: string;
  activeKeyMode: 'service_role' | 'anon' | 'none';
  projectHost: string | null;
} {
  const rawUrl = cleanEnvVal(process.env.SUPABASE_URL);
  const baseUrl = rawUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const serviceRoleKey = cleanEnvVal(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const anonKey = cleanEnvVal(process.env.SUPABASE_ANON_KEY);

  const usableServiceKey =
    serviceRoleKey && !isServiceRoleRejected(serviceRoleKey) ? serviceRoleKey : '';
  const apiKey = usableServiceKey || anonKey;
  const activeKeyMode = usableServiceKey
    ? 'service_role'
    : anonKey
      ? 'anon'
      : 'none';

  if (!baseUrl || !apiKey) {
    return {
      configured: false,
      baseUrl: '',
      apiKey: '',
      anonKey,
      serviceRoleKey,
      activeKeyMode: 'none',
      projectHost: null,
    };
  }

  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        configured: false,
        baseUrl: '',
        apiKey: '',
        anonKey,
        serviceRoleKey,
        activeKeyMode: 'none',
        projectHost: null,
      };
    }
    return {
      configured: true,
      baseUrl: parsed.origin,
      apiKey,
      anonKey,
      serviceRoleKey,
      activeKeyMode,
      projectHost: parsed.host,
    };
  } catch {
    return {
      configured: false,
      baseUrl: '',
      apiKey: '',
      anonKey,
      serviceRoleKey,
      activeKeyMode: 'none',
      projectHost: null,
    };
  }
}

function buildSupabaseHeaders(
  apiKey: string,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    'Content-Type': 'application/json',
  };
  if (apiKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers[k] = v;
    }
  }
  return headers;
}

async function findSupabaseAuthUserIdByEmail(
  baseUrl: string,
  serviceRoleKey: string,
  email: string
): Promise<string> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !serviceRoleKey) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    for (let page = 1; page <= 5; page++) {
      const listResp = await fetch(
        `${baseUrl}/auth/v1/admin/users?page=${page}&per_page=200`,
        {
          method: 'GET',
          headers: buildSupabaseHeaders(serviceRoleKey),
          signal: controller.signal,
        }
      );
      if (!listResp.ok) {
        if (listResp.status === 401 || listResp.status === 403) {
          markServiceRoleRejected(serviceRoleKey);
        }
        return '';
      }
      const listData = (await listResp.json().catch(() => null)) as {
        users?: Array<{ id?: string; email?: string }>;
      } | null;
      const pageUsers = listData?.users || [];
      const match = pageUsers.find(
        (u) =>
          typeof u.email === 'string' &&
          u.email.toLowerCase() === cleanEmail
      );
      if (match?.id) return match.id;
      if (pageUsers.length < 200) break;
    }
    return '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function updateSupabaseAuthUserById(params: {
  baseUrl: string;
  serviceRoleKey: string;
  authUserId: string;
  password?: string;
  displayName?: string;
}): Promise<boolean> {
  const { baseUrl, serviceRoleKey, authUserId, password, displayName } = params;
  if (!authUserId || !serviceRoleKey) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const body: Record<string, unknown> = { email_confirm: true };
    if (password && password.length >= 6) {
      body.password = password;
    }
    if (displayName && displayName.trim()) {
      const cleanName = displayName.trim().slice(0, 100);
      body.user_metadata = { display_name: cleanName, full_name: cleanName };
    }
    const resp = await fetch(
      `${baseUrl}/auth/v1/admin/users/${encodeURIComponent(authUserId)}`,
      {
        method: 'PUT',
        headers: buildSupabaseHeaders(serviceRoleKey),
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    );
    if (resp.status === 401 || resp.status === 403) {
      markServiceRoleRejected(serviceRoleKey);
    }
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function createSupabaseAuthUser(params: {
  email: string;
  password?: string;
  displayName: string;
  firebaseUid: string;
}): Promise<{
  ok: boolean;
  created: boolean;
  alreadyExists: boolean;
  supabaseAuthId?: string;
  errorText?: string;
}> {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      created: false,
      alreadyExists: false,
      errorText: 'Supabase não configurado.',
    };
  }

  const serviceRoleKey =
    cfg.serviceRoleKey && !isServiceRoleRejected(cfg.serviceRoleKey)
      ? cfg.serviceRoleKey
      : '';
  const anonKey = cfg.anonKey;
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.displayName.trim().slice(0, 100) || 'Usuário';

  if (serviceRoleKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let shouldFallbackToAnon = false;
    try {
      const adminBody: Record<string, unknown> = {
        email: cleanEmail,
        email_confirm: true,
        user_metadata: {
          display_name: cleanName,
          full_name: cleanName,
          firebase_uid: params.firebaseUid,
        },
      };
      if (params.password && params.password.length >= 6) {
        adminBody.password = params.password;
      }
      const resp = await fetch(`${cfg.baseUrl}/auth/v1/admin/users`, {
        method: 'POST',
        headers: buildSupabaseHeaders(serviceRoleKey),
        body: JSON.stringify(adminBody),
        signal: controller.signal,
      });
      const data = (await resp.json().catch(() => null)) as {
        id?: string;
        msg?: string;
        message?: string;
        error_code?: string;
      } | null;

      if (resp.ok) {
        return {
          ok: true,
          created: true,
          alreadyExists: false,
          supabaseAuthId: data?.id,
        };
      }
      const errMsg = data?.msg || data?.message || `HTTP ${resp.status}`;
      if (
        resp.status === 422 ||
        data?.error_code === 'email_exists' ||
        errMsg.toLowerCase().includes('already')
      ) {
        return { ok: true, created: false, alreadyExists: true };
      }
      if (
        (resp.status === 401 ||
          resp.status === 403 ||
          errMsg.toLowerCase().includes('invalid api key')) &&
        anonKey
      ) {
        markServiceRoleRejected(serviceRoleKey);
        shouldFallbackToAnon = true;
      } else {
        return {
          ok: false,
          created: false,
          alreadyExists: false,
          errorText: errMsg,
        };
      }
    } catch (err) {
      if (!anonKey) {
        return {
          ok: false,
          created: false,
          alreadyExists: false,
          errorText:
            err instanceof Error
              ? err.message
              : 'Erro ao criar usuário no Supabase Auth.',
        };
      }
      shouldFallbackToAnon = true;
    } finally {
      clearTimeout(timer);
    }
    if (!shouldFallbackToAnon) {
      return {
        ok: false,
        created: false,
        alreadyExists: false,
        errorText: 'Falha no cadastro Supabase Auth.',
      };
    }
  }

  if (!anonKey || !params.password || params.password.length < 6) {
    return {
      ok: false,
      created: false,
      alreadyExists: false,
      errorText:
        'Para criar no Authentication oficial do Supabase sem SUPABASE_SERVICE_ROLE_KEY, informe uma senha com no mínimo 6 caracteres.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(`${cfg.baseUrl}/auth/v1/signup`, {
      method: 'POST',
      headers: buildSupabaseHeaders(anonKey),
      body: JSON.stringify({
        email: cleanEmail,
        password: params.password,
        data: {
          display_name: cleanName,
          full_name: cleanName,
          firebase_uid: params.firebaseUid,
        },
      }),
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => null)) as {
      id?: string;
      user?: { id?: string };
      msg?: string;
      message?: string;
      error_description?: string;
      code?: string;
      error_code?: string;
    } | null;

    if (resp.ok) {
      return {
        ok: true,
        created: true,
        alreadyExists: false,
        supabaseAuthId: data?.user?.id || data?.id,
      };
    }

    const errMsg =
      data?.msg || data?.message || data?.error_description || `HTTP ${resp.status}`;
    if (
      resp.status === 422 ||
      data?.error_code === 'user_already_exists' ||
      data?.code === 'user_already_exists' ||
      errMsg.toLowerCase().includes('already registered') ||
      errMsg.toLowerCase().includes('already exists')
    ) {
      return { ok: true, created: false, alreadyExists: true };
    }

    return {
      ok: false,
      created: false,
      alreadyExists: false,
      errorText: errMsg,
    };
  } catch (err) {
    return {
      ok: false,
      created: false,
      alreadyExists: false,
      errorText:
        err instanceof Error
          ? err.message
          : 'Erro ao registrar usuário no Supabase Auth.',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function sbFetchWithKey<T>(
  baseUrl: string,
  apiKey: string,
  restPath: string,
  options?: {
    method?: string;
    body?: unknown;
    prefer?: string;
  }
): Promise<{ ok: boolean; status: number; data: T | null; errorText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const headers = buildSupabaseHeaders(
      apiKey,
      options?.prefer ? { Prefer: options.prefer } : undefined
    );
    const resp = await fetch(`${baseUrl}/rest/v1/${restPath}`, {
      method: options?.method || 'GET',
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await resp.text();
    let parsed: T | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        parsed = null;
      }
    }

    if (!resp.ok) {
      const msg =
        parsed &&
        typeof parsed === 'object' &&
        'message' in parsed &&
        typeof (parsed as { message?: unknown }).message === 'string'
          ? (parsed as { message: string }).message
          : text || `HTTP ${resp.status}`;
      return { ok: false, status: resp.status, data: parsed, errorText: msg };
    }

    return { ok: true, status: resp.status, data: parsed, errorText: '' };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Falha de comunicação com Supabase.';
    return { ok: false, status: 502, data: null, errorText: message };
  } finally {
    clearTimeout(timer);
  }
}

function isInvalidApiKeyError(status: number, errorText: string): boolean {
  const lower = errorText.toLowerCase();
  if (lower.includes('permission denied')) return false;
  return (
    status === 401 ||
    lower.includes('invalid api key') ||
    lower.includes('invalid jwt') ||
    lower.includes('no api key')
  );
}

function describeSupabaseKeyType(key: string): string {
  if (!key) return 'none';
  if (key.startsWith('sb_publishable_')) return 'sb_publishable';
  if (key.startsWith('sb_secret_')) return 'sb_secret';
  if (key.startsWith('eyJ')) {
    try {
      const parts = key.split('.');
      if (parts.length === 3 && parts[1]) {
        const payload = JSON.parse(
          Buffer.from(parts[1], 'base64url').toString('utf8')
        ) as { role?: string; ref?: string };
        return `jwt:${payload.role || 'unknown'}`;
      }
    } catch {
      return 'jwt:malformed';
    }
    return 'jwt:malformed';
  }
  return 'other';
}

async function sbRequest<T>(
  restPath: string,
  options?: {
    method?: string;
    body?: unknown;
    prefer?: string;
  }
): Promise<{ ok: boolean; status: number; data: T | null; errorText: string }> {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      status: 503,
      data: null,
      errorText: 'SUPABASE_URL ou SUPABASE_ANON_KEY não configurados.',
    };
  }

  const useAnonDirectly =
    cfg.activeKeyMode === 'service_role' &&
    cfg.anonKey &&
    isServiceRoleRestDenied(cfg.serviceRoleKey);

  const activeRestKey = useAnonDirectly ? cfg.anonKey : cfg.apiKey;
  const primary = await sbFetchWithKey<T>(cfg.baseUrl, activeRestKey, restPath, options);
  if (
    !primary.ok &&
    !useAnonDirectly &&
    cfg.activeKeyMode === 'service_role' &&
    cfg.anonKey &&
    cfg.anonKey !== cfg.apiKey
  ) {
    if (isInvalidApiKeyError(primary.status, primary.errorText)) {
      markServiceRoleRejected(cfg.serviceRoleKey);
      return sbFetchWithKey<T>(cfg.baseUrl, cfg.anonKey, restPath, options);
    }
    if (primary.errorText.toLowerCase().includes('permission denied')) {
      const fallback = await sbFetchWithKey<T>(cfg.baseUrl, cfg.anonKey, restPath, options);
      if (fallback.ok) {
        markServiceRoleRestDenied(cfg.serviceRoleKey);
        return fallback;
      }
    }
  }

  return primary;
}

async function verifyFirebaseIdToken(
  idToken: string
): Promise<VerifiedAuthUser | null> {
  if (!idToken || idToken.length < 20 || !FIREBASE_WEB_API_KEY) {
    return null;
  }

  const tokenHash = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = tokenCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        FIREBASE_WEB_API_KEY
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: controller.signal,
      }
    );

    if (!resp.ok) {
      tokenCache.delete(tokenHash);
      return null;
    }

    const payload = (await resp.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        disabled?: boolean;
      }>;
    };

    const userRecord = payload.users?.[0];
    if (!userRecord || !userRecord.localId || userRecord.disabled) {
      return null;
    }

    const verified: VerifiedAuthUser = {
      uid: userRecord.localId,
      email: (userRecord.email || '').trim().toLowerCase(),
      emailVerified: Boolean(userRecord.emailVerified),
      displayName: (userRecord.displayName || '').trim(),
    };

    if (tokenCache.size >= 500) {
      const oldestKey = tokenCache.keys().next().value;
      if (oldestKey) tokenCache.delete(oldestKey);
    }
    tokenCache.set(tokenHash, {
      user: verified,
      expiresAt: Date.now() + 60_000,
    });

    return verified;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function verifySupabaseAccessToken(
  accessToken: string
): Promise<VerifiedAuthUser | null> {
  const cfg = getSupabaseConfig();
  if (!cfg.configured || !accessToken || accessToken.length < 20) {
    return null;
  }

  const tokenHash = crypto
    .createHash('sha256')
    .update(`sb:${accessToken}`)
    .digest('hex');
  const cached = tokenCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const authKey = cfg.anonKey || cfg.apiKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const resp = await fetch(`${cfg.baseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: authKey,
        Authorization: `Bearer ${accessToken}`,
      },
      signal: controller.signal,
    });

    if (!resp.ok) {
      tokenCache.delete(tokenHash);
      return null;
    }

    const data = (await resp.json()) as {
      id?: string;
      email?: string;
      email_confirmed_at?: string | null;
      confirmed_at?: string | null;
      banned_until?: string | null;
      user_metadata?: {
        display_name?: string;
        full_name?: string;
        name?: string;
      };
    };

    if (!data.id || (data.banned_until && Date.parse(data.banned_until) > Date.now())) {
      return null;
    }

    const rawName =
      data.user_metadata?.display_name ||
      data.user_metadata?.full_name ||
      data.user_metadata?.name ||
      '';

    const verified: VerifiedAuthUser = {
      uid: data.id,
      email: (data.email || '').trim().toLowerCase(),
      emailVerified: Boolean(data.email_confirmed_at || data.confirmed_at),
      displayName: String(rawName).trim(),
    };

    if (tokenCache.size >= 500) {
      const oldestKey = tokenCache.keys().next().value;
      if (oldestKey) tokenCache.delete(oldestKey);
    }
    tokenCache.set(tokenHash, {
      user: verified,
      expiresAt: Date.now() + 30_000,
    });

    return verified;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Token de autenticação ausente.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const providerHint = String(req.headers['x-auth-provider'] || '').toLowerCase();

  let verified: VerifiedAuthUser | null = null;
  if (providerHint === 'supabase') {
    verified = await verifySupabaseAccessToken(token);
  } else {
    verified = await verifyFirebaseIdToken(token);
    if (!verified) {
      verified = await verifySupabaseAccessToken(token);
    }
  }

  if (!verified) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }
  req.verifiedUser = verified;
  next();
}

function emailToSafeId(email: string): string {
  return email.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

function clampNumber(
  val: unknown,
  min: number,
  max: number,
  decimals?: number
): number {
  const num = typeof val === 'number' ? val : Number(val);
  const safe = Number.isFinite(num) ? num : min;
  const clamped = Math.max(min, Math.min(max, safe));
  if (typeof decimals === 'number') {
    return Number(clamped.toFixed(decimals));
  }
  return Math.round(clamped);
}

interface SbUserRow {
  uid: string;
  display_name: string;
  email: string;
  role: 'admin_pleno' | 'admin_secundario' | 'usuario';
  active: boolean;
  created_at?: string;
  updated_at?: string;
}

interface SbInviteRow {
  id: string;
  email: string;
  display_name: string;
  role: 'admin_secundario' | 'usuario';
  created_by: string;
  created_at?: string;
}

interface SbWorkspaceRow {
  id?: string;
  owner_id?: string;
  updated_by?: string;
  active_list_id: string;
  lists: unknown[];
  discount_config: Record<string, unknown>;
  updated_at?: string;
}

interface SbOrderRow {
  id: string;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  level_key: string;
  level_label: string;
  people_count: number;
  items_count: number;
  units_count: number;
  unit_list_price: number;
  discount_percent: number;
  final_total_price: number;
  status: string;
  notes: string;
  items_summary: string;
  levels: unknown[];
  created_at?: string;
  updated_at?: string;
}

function mapUserFromDb(row: SbUserRow) {
  return {
    uid: row.uid,
    displayName: row.display_name,
    email: row.email,
    role: VALID_ROLES.has(row.role) ? row.role : 'usuario',
    active: Boolean(row.active),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function mapInviteFromDb(row: SbInviteRow) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role === 'admin_secundario' ? 'admin_secundario' : 'usuario',
    createdBy: row.created_by,
    createdAt: row.created_at || null,
  };
}

function mapOrderFromDb(row: SbOrderRow) {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    ownerEmail: row.owner_email,
    levelKey: VALID_LEVEL_KEYS.has(row.level_key)
      ? row.level_key
      : 'personalizado',
    levelLabel: row.level_label,
    peopleCount: Number(row.people_count) || 1,
    itemsCount: Number(row.items_count) || 0,
    unitsCount: Number(row.units_count) || 0,
    unitListPrice: Number(row.unit_list_price) || 0,
    discountPercent: Number(row.discount_percent) || 0,
    finalTotalPrice: Number(row.final_total_price) || 0,
    status: VALID_ORDER_STATUSES.has(row.status) ? row.status : 'pendente',
    notes: row.notes || '',
    itemsSummary: row.items_summary || '',
    levels: Array.isArray(row.levels) ? row.levels : [],
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function isBootstrappedSuperAdmin(user: VerifiedAuthUser): boolean {
  return (
    user.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
    user.emailVerified
  );
}

async function resolveAccountInSupabase(
  user: VerifiedAuthUser,
  preferredName?: string,
  supabaseVerified = false
): Promise<{
  ok: boolean;
  account: ReturnType<typeof mapUserFromDb> | null;
  errorText?: string;
}> {
  const existingRes = await sbRequest<SbUserRow[]>(
    `users?uid=eq.${encodeURIComponent(user.uid)}&select=*&limit=1`
  );
  if (!existingRes.ok) {
    return { ok: false, account: null, errorText: existingRes.errorText };
  }

  const existing = existingRes.data?.[0];
  const superAdmin = isBootstrappedSuperAdmin(user);

  if (existing) {
    if (superAdmin && existing.role !== 'admin_pleno') {
      const patchRes = await sbRequest<SbUserRow[]>(
        `users?uid=eq.${encodeURIComponent(user.uid)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: {
            role: 'admin_pleno',
            updated_at: new Date().toISOString(),
          },
        }
      );
      if (patchRes.ok && patchRes.data?.[0]) {
        return { ok: true, account: mapUserFromDb(patchRes.data[0]) };
      }
    }
    return { ok: true, account: mapUserFromDb(existing) };
  }

  const cleanEmail = (user.email || '').trim().toLowerCase();
  if (cleanEmail) {
    const byEmailRes = await sbRequest<SbUserRow[]>(
      `users?email=eq.${encodeURIComponent(cleanEmail)}&select=*&limit=1`
    );
    const existingByEmail = byEmailRes.ok ? byEmailRes.data?.[0] : undefined;
    if (existingByEmail) {
      if (!user.emailVerified && !supabaseVerified) {
        return {
          ok: false,
          account: null,
          errorText:
            'Já existe uma conta cadastrada com este e-mail. Confirme seu e-mail ou entre com sua senha/Google.',
        };
      }

      const oldUid = existingByEmail.uid;
      const nowIso = new Date().toISOString();
      if (oldUid && oldUid !== user.uid) {
        await sbRequest(`orders?owner_id=eq.${encodeURIComponent(oldUid)}`, {
          method: 'PATCH',
          body: { owner_id: user.uid, updated_at: nowIso },
        }).catch(() => {});
        await sbRequest(`workspaces?owner_id=eq.${encodeURIComponent(oldUid)}`, {
          method: 'PATCH',
          body: { owner_id: user.uid, updated_at: nowIso },
        }).catch(() => {});
      }

      const patchEmailRes = await sbRequest<SbUserRow[]>(
        `users?email=eq.${encodeURIComponent(cleanEmail)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: {
            uid: user.uid,
            ...(superAdmin ? { role: 'admin_pleno' } : {}),
            updated_at: nowIso,
          },
        }
      );
      if (patchEmailRes.ok && patchEmailRes.data?.[0]) {
        return { ok: true, account: mapUserFromDb(patchEmailRes.data[0]) };
      }
    }
  }

  let assignedRole: 'admin_pleno' | 'admin_secundario' | 'usuario' = superAdmin
    ? 'admin_pleno'
    : 'usuario';
  let assignedName =
    (preferredName || '').trim() ||
    user.displayName ||
    user.email.split('@')[0] ||
    'Usuário';

  if (!superAdmin && user.email && (user.emailVerified || supabaseVerified)) {
    const inviteId = emailToSafeId(user.email);
    const invRes = await sbRequest<SbInviteRow[]>(
      `invites?id=eq.${encodeURIComponent(inviteId)}&select=*&limit=1`
    );
    const invite = invRes.data?.[0];
    if (invRes.ok && invite) {
      if (invite.role === 'admin_secundario' || invite.role === 'usuario') {
        assignedRole = invite.role;
      }
      if (invite.display_name) {
        assignedName = invite.display_name;
      }
      await sbRequest(`invites?id=eq.${encodeURIComponent(inviteId)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
  }

  const nowIso = new Date().toISOString();
  const insertRow: SbUserRow = {
    uid: user.uid,
    display_name: assignedName.slice(0, 100) || 'Usuário',
    email: (user.email || `${user.uid}@local.com`).slice(0, 150),
    role: assignedRole,
    active: true,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const upsertRes = await sbRequest<SbUserRow[]>('users?on_conflict=uid', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=representation',
    body: insertRow,
  });

  if (!upsertRes.ok) {
    return { ok: false, account: null, errorText: upsertRes.errorText };
  }

  const saved = upsertRes.data?.[0] || insertRow;
  return { ok: true, account: mapUserFromDb(saved) };
}

async function checkSupabaseStatus(): Promise<SupabaseStatusResponse> {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) {
    return {
      configured: false,
      connected: false,
      tablesReady: false,
      projectHost: null,
      missingTables: [...SUPABASE_REQUIRED_TABLES],
      tableChecks: SUPABASE_REQUIRED_TABLES.map((t) => ({
        table: t,
        exists: false,
      })),
      message:
        'Defina SUPABASE_URL e SUPABASE_ANON_KEY nas variáveis de ambiente (Secrets) para ativar o Supabase.',
    };
  }

  const checks: SupabaseTableCheck[] = await Promise.all(
    SUPABASE_REQUIRED_TABLES.map(async (table) => {
      const r = await sbRequest<unknown[]>(`${table}?select=*&limit=1`);
      if (r.ok) {
        return { table, exists: true };
      }
      return {
        table,
        exists: false,
        error: r.errorText,
      };
    })
  );

  const missingTables = checks.filter((c) => !c.exists).map((c) => c.table);
  const hasNetworkOrAuthError = checks.some(
    (c) =>
      !c.exists &&
      c.error &&
      !c.error.includes('Could not find the table') &&
      !c.error.includes('PGRST205') &&
      !c.error.includes('does not exist')
  );
  const connected = missingTables.length === 0 || !hasNetworkOrAuthError;
  const tablesReady = missingTables.length === 0;

  let message = 'Supabase conectado e pronto.';
  if (!connected) {
    const firstErr = checks.find((c) => c.error)?.error || 'Erro de conexão';
    message = `Não foi possível conectar ao Supabase: ${firstErr}`;
  } else if (!tablesReady) {
    message = `Conectado ao Supabase (${cfg.projectHost}), mas faltam tabelas no banco: ${missingTables.join(', ')}. Execute o script SQL abaixo no SQL Editor do Supabase.`;
  }

  const serviceRoleInvalid = isServiceRoleRejected(cfg.serviceRoleKey);
  const serviceRoleReady = Boolean(cfg.serviceRoleKey && !serviceRoleInvalid);

  return {
    configured: true,
    connected,
    tablesReady,
    projectHost: cfg.projectHost,
    missingTables,
    tableChecks: checks,
    message,
    serviceRoleReady,
    serviceRoleInvalid,
  };
}

function buildApiRouter(): express.Router {
  const router = express.Router();

  router.get('/health', async (req, res) => {
    if (req.query.check === 'supabase') {
      const cfg = getSupabaseConfig();
      const [serviceProbe, anonProbe] = await Promise.all([
        cfg.configured && cfg.serviceRoleKey
          ? sbFetchWithKey<unknown[]>(cfg.baseUrl, cfg.serviceRoleKey, 'users?select=uid&limit=1')
          : Promise.resolve(null),
        cfg.configured && cfg.anonKey
          ? sbFetchWithKey<unknown[]>(cfg.baseUrl, cfg.anonKey, 'users?select=uid&limit=1')
          : Promise.resolve(null),
      ]);
      const status = await checkSupabaseStatus();
      res.json({
        ok: true,
        supabaseConfigured: status.configured,
        supabaseConnected: status.connected,
        supabaseTablesReady: status.tablesReady,
        projectHost: status.projectHost,
        missingTablesCount: status.missingTables.length,
        errorSummary: status.tableChecks.find((c) => !c.exists)?.error || null,
        activeKeyMode: cfg.activeKeyMode,
        hasAnonKey: Boolean(cfg.anonKey),
        hasServiceRoleKey: Boolean(cfg.serviceRoleKey),
        serviceRoleInvalid: isServiceRoleRejected(cfg.serviceRoleKey),
        serviceRoleKeyType: describeSupabaseKeyType(cfg.serviceRoleKey),
        anonKeyType: describeSupabaseKeyType(cfg.anonKey),
        serviceProbe: serviceProbe
          ? { ok: serviceProbe.ok, status: serviceProbe.status, error: serviceProbe.errorText || null }
          : null,
        anonProbe: anonProbe
          ? { ok: anonProbe.ok, status: anonProbe.status, error: anonProbe.errorText || null }
          : null,
      });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/supabase/status', requireAuth, async (_req, res) => {
    const status = await checkSupabaseStatus();
    res.json(status);
  });

  router.post('/supabase/verify-login', async (req, res) => {
    const cfg = getSupabaseConfig();
    if (!cfg.configured) {
      res.json({ ok: false, verified: false, reason: 'not_configured' });
      return;
    }

    const body = (req.body || {}) as { email?: string; password?: string };
    const cleanEmail =
      typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (
      !cleanEmail ||
      !cleanEmail.includes('@') ||
      cleanEmail.length > 150 ||
      password.length < 6 ||
      password.length > 200
    ) {
      res.status(400).json({ ok: false, verified: false, reason: 'invalid_input' });
      return;
    }

    const rateKey = `${req.ip || 'unknown'}:${cleanEmail}`;
    if (!checkVerifyLoginRateLimit(rateKey)) {
      res.status(429).json({
        ok: false,
        verified: false,
        reason: 'too_many_requests',
      });
      return;
    }

    const authKey = cfg.anonKey || cfg.apiKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
      const resp = await fetch(`${cfg.baseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: buildSupabaseHeaders(authKey),
        body: JSON.stringify({ email: cleanEmail, password }),
        signal: controller.signal,
      });

      const data = (await resp.json().catch(() => null)) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: {
          id?: string;
          email?: string;
          email_confirmed_at?: string | null;
          confirmed_at?: string | null;
          user_metadata?: {
            display_name?: string;
            full_name?: string;
            name?: string;
          };
        };
        error_code?: string;
        code?: string | number;
        msg?: string;
        error_description?: string;
      } | null;

      if (!resp.ok || !data?.user) {
        const errCode = String(data?.error_code || '').toLowerCase();
        const errMsg = String(
          data?.msg || data?.error_description || ''
        ).toLowerCase();
        if (
          errCode === 'email_not_confirmed' ||
          errMsg.includes('email not confirmed')
        ) {
          res.json({
            ok: true,
            verified: false,
            reason: 'email_not_confirmed',
          });
          return;
        }
        res.json({
          ok: true,
          verified: false,
          reason: 'invalid_credentials',
        });
        return;
      }

      let displayName =
        data.user.user_metadata?.display_name ||
        data.user.user_metadata?.full_name ||
        data.user.user_metadata?.name ||
        '';

      if (!displayName) {
        const rowRes = await sbRequest<SbUserRow[]>(
          `users?email=eq.${encodeURIComponent(cleanEmail)}&select=display_name&limit=1`
        );
        if (rowRes.ok && rowRes.data?.[0]?.display_name) {
          displayName = rowRes.data[0].display_name;
        }
      }

      const resolvedName =
        displayName.trim().slice(0, 100) ||
        cleanEmail.split('@')[0] ||
        'Usuário';

      const isConfirmedInSupabase = Boolean(
        data.user.email_confirmed_at || data.user.confirmed_at
      );

      res.json({
        ok: true,
        verified: true,
        displayName: resolvedName,
        supabaseProof: isConfirmedInSupabase
          ? signSupabaseProof(cleanEmail)
          : '',
        session:
          data.access_token && data.user.id
            ? {
                accessToken: data.access_token,
                refreshToken: data.refresh_token || '',
                expiresAt:
                  Date.now() + (Number(data.expires_in) || 3600) * 1000,
                user: {
                  uid: data.user.id,
                  email: cleanEmail,
                  displayName: resolvedName,
                  emailVerified: isConfirmedInSupabase,
                },
              }
            : undefined,
      });
    } catch {
      res.status(502).json({
        ok: false,
        verified: false,
        reason: 'network_error',
      });
    } finally {
      clearTimeout(timer);
    }
  });

  router.post('/supabase/refresh-session', async (req, res) => {
    const cfg = getSupabaseConfig();
    if (!cfg.configured) {
      res.status(503).json({ ok: false });
      return;
    }

    const body = (req.body || {}) as { refreshToken?: string };
    const refreshToken =
      typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if (!refreshToken || refreshToken.length > 500) {
      res.status(400).json({ ok: false });
      return;
    }

    const authKey = cfg.anonKey || cfg.apiKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(
        `${cfg.baseUrl}/auth/v1/token?grant_type=refresh_token`,
        {
          method: 'POST',
          headers: buildSupabaseHeaders(authKey),
          body: JSON.stringify({ refresh_token: refreshToken }),
          signal: controller.signal,
        }
      );
      if (!resp.ok) {
        res.status(401).json({ ok: false });
        return;
      }
      const data = (await resp.json().catch(() => null)) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: {
          id?: string;
          email?: string;
          email_confirmed_at?: string | null;
          confirmed_at?: string | null;
          user_metadata?: {
            display_name?: string;
            full_name?: string;
            name?: string;
          };
        };
      } | null;

      if (!data?.access_token || !data.user?.id) {
        res.status(401).json({ ok: false });
        return;
      }

      const rawName =
        data.user.user_metadata?.display_name ||
        data.user.user_metadata?.full_name ||
        data.user.user_metadata?.name ||
        (data.user.email || '').split('@')[0] ||
        'Usuário';

      res.json({
        ok: true,
        session: {
          accessToken: data.access_token,
          refreshToken: data.refresh_token || refreshToken,
          expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
          user: {
            uid: data.user.id,
            email: (data.user.email || '').trim().toLowerCase(),
            displayName: String(rawName).trim().slice(0, 100) || 'Usuário',
            emailVerified: Boolean(
              data.user.email_confirmed_at || data.user.confirmed_at
            ),
          },
        },
      });
    } catch {
      res.status(502).json({ ok: false });
    } finally {
      clearTimeout(timer);
    }
  });

  router.get('/supabase/bootstrap', requireAuth, async (req: AuthedRequest, res) => {
    const verified = req.verifiedUser!;
    const preferredName =
      typeof req.query.preferredName === 'string' ? req.query.preferredName : '';
    const proofHeader =
      typeof req.headers['x-supabase-proof'] === 'string'
        ? req.headers['x-supabase-proof']
        : '';
    const supabaseVerified = verifySupabaseProof(proofHeader, verified.email);

    const status = await checkSupabaseStatus();
    if (!status.configured || !status.tablesReady) {
      res.status(200).json({ ready: false, status });
      return;
    }

    const accResult = await resolveAccountInSupabase(
      verified,
      preferredName,
      supabaseVerified
    );
    if (!accResult.ok || !accResult.account) {
      res.status(502).json({
        ready: false,
        error: accResult.errorText || 'Falha ao carregar conta no Supabase.',
      });
      return;
    }

    const account = accResult.account;
    const isAdmin =
      account.active &&
      (account.role === 'admin_pleno' || account.role === 'admin_secundario');

    const [sharedRes, personalRes, ordersRes, usersRes, invitesRes] =
      await Promise.all([
        sbRequest<SbWorkspaceRow[]>(
          'shared_workspaces?id=eq.coletiva&select=*&limit=1'
        ),
        !isAdmin
          ? sbRequest<SbWorkspaceRow[]>(
              `workspaces?owner_id=eq.${encodeURIComponent(account.uid)}&select=*&limit=1`
            )
          : Promise.resolve({ ok: true, status: 200, data: null, errorText: '' }),
        isAdmin
          ? sbRequest<SbOrderRow[]>(
              'orders?select=*&order=created_at.desc&limit=1000'
            )
          : sbRequest<SbOrderRow[]>(
              `orders?owner_id=eq.${encodeURIComponent(account.uid)}&select=*&order=created_at.desc&limit=200`
            ),
        isAdmin
          ? sbRequest<SbUserRow[]>(
              'users?select=*&order=display_name.asc&limit=1000'
            )
          : Promise.resolve({ ok: true, status: 200, data: [], errorText: '' }),
        isAdmin
          ? sbRequest<SbInviteRow[]>(
              'invites?select=*&order=display_name.asc&limit=500'
            )
          : Promise.resolve({ ok: true, status: 200, data: [], errorText: '' }),
      ]);

    const sharedRow = sharedRes.data?.[0];
    const personalRow = personalRes.data?.[0];

    res.json({
      ready: true,
      status,
      account,
      sharedWorkspace:
        sharedRow && Array.isArray(sharedRow.lists) && sharedRow.lists.length > 0
          ? {
              lists: sharedRow.lists,
              activeListId: sharedRow.active_list_id,
              discountConfig: sharedRow.discount_config,
            }
          : null,
      personalWorkspace:
        personalRow &&
        Array.isArray(personalRow.lists) &&
        personalRow.lists.length > 0
          ? {
              lists: personalRow.lists,
              activeListId: personalRow.active_list_id,
              discountConfig: personalRow.discount_config,
            }
          : null,
      orders: Array.isArray(ordersRes.data)
        ? ordersRes.data.map(mapOrderFromDb)
        : [],
      users: Array.isArray(usersRes.data)
        ? usersRes.data.map(mapUserFromDb)
        : [],
      invites: Array.isArray(invitesRes.data)
        ? invitesRes.data.map(mapInviteFromDb)
        : [],
    });
  });

  router.get('/supabase/orders', requireAuth, async (req: AuthedRequest, res) => {
    const verified = req.verifiedUser!;
    const accResult = await resolveAccountInSupabase(verified);
    if (!accResult.ok || !accResult.account) {
      res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
      return;
    }
    const account = accResult.account;
    const isAdmin =
      account.active &&
      (account.role === 'admin_pleno' || account.role === 'admin_secundario');

    const ordersRes = isAdmin
      ? await sbRequest<SbOrderRow[]>(
          'orders?select=*&order=created_at.desc&limit=1000'
        )
      : await sbRequest<SbOrderRow[]>(
          `orders?owner_id=eq.${encodeURIComponent(account.uid)}&select=*&order=created_at.desc&limit=200`
        );

    if (!ordersRes.ok) {
      res.status(502).json({ error: ordersRes.errorText });
      return;
    }

    res.json({
      orders: (ordersRes.data || []).map(mapOrderFromDb),
    });
  });

  router.put('/supabase/workspace', requireAuth, async (req: AuthedRequest, res) => {
    const verified = req.verifiedUser!;
    const accResult = await resolveAccountInSupabase(verified);
    if (!accResult.ok || !accResult.account) {
      res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
      return;
    }
    const account = accResult.account;
    const body = req.body as {
      scope?: 'shared' | 'personal';
      activeListId?: string;
      lists?: unknown[];
      discountConfig?: Record<string, unknown>;
    };

    if (
      !body ||
      (body.scope !== 'shared' && body.scope !== 'personal') ||
      !Array.isArray(body.lists) ||
      body.lists.length === 0 ||
      !body.discountConfig ||
      typeof body.discountConfig !== 'object'
    ) {
      res.status(400).json({ error: 'Dados de lista inválidos.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const activeListId = String(body.activeListId || 'default').slice(0, 128);

    if (body.scope === 'shared') {
      const isAdmin =
        account.active &&
        (account.role === 'admin_pleno' || account.role === 'admin_secundario');
      if (!isAdmin) {
        res.status(403).json({ error: 'Apenas administradores podem salvar listas compartilhadas.' });
        return;
      }
      const saveRes = await sbRequest<SbWorkspaceRow[]>(
        'shared_workspaces?on_conflict=id',
        {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=representation',
          body: {
            id: 'coletiva',
            updated_by: account.uid,
            active_list_id: activeListId,
            lists: body.lists.slice(0, 25),
            discount_config: body.discountConfig,
            updated_at: nowIso,
          },
        }
      );
      if (!saveRes.ok) {
        res.status(502).json({ error: saveRes.errorText });
        return;
      }
      res.json({ ok: true });
      return;
    }

    const savePersonal = await sbRequest<SbWorkspaceRow[]>(
      'workspaces?on_conflict=owner_id',
      {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          owner_id: account.uid,
          active_list_id: activeListId,
          lists: body.lists.slice(0, 25),
          discount_config: body.discountConfig,
          updated_at: nowIso,
        },
      }
    );
    if (!savePersonal.ok) {
      res.status(502).json({ error: savePersonal.errorText });
      return;
    }
    res.json({ ok: true });
  });

  router.post(
    '/supabase/orders/upsert',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      const account = accResult.account;
      const isAdmin =
        account.active &&
        (account.role === 'admin_pleno' || account.role === 'admin_secundario');

      const incoming = req.body?.order as Record<string, unknown> | undefined;
      if (!incoming || typeof incoming !== 'object') {
        res.status(400).json({ error: 'Payload de pedido inválido.' });
        return;
      }

      const orderId = String(incoming.id || '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 150);
      if (!orderId) {
        res.status(400).json({ error: 'ID do pedido inválido.' });
        return;
      }

      const requestedOwnerId = String(incoming.ownerId || account.uid).slice(0, 150);
      if (!isAdmin && requestedOwnerId !== account.uid) {
        res.status(403).json({ error: 'Sem permissão para criar pedido em nome de outro usuário.' });
        return;
      }

      const existingRes = await sbRequest<SbOrderRow[]>(
        `orders?id=eq.${encodeURIComponent(orderId)}&select=*&limit=1`
      );
      if (!existingRes.ok) {
        res.status(502).json({ error: existingRes.errorText });
        return;
      }
      const existing = existingRes.data?.[0];
      if (existing && !isAdmin) {
        if (existing.owner_id !== account.uid) {
          res.status(403).json({ error: 'Sem permissão para editar este pedido.' });
          return;
        }
        if (existing.status !== 'pendente') {
          res.status(403).json({
            error: `Seu pedido já está com status "${existing.status}" e não pode ser alterado diretamente.`,
          });
          return;
        }
      }

      const rawLevelKey = String(incoming.levelKey || 'personalizado');
      const levelKey = VALID_LEVEL_KEYS.has(rawLevelKey)
        ? rawLevelKey
        : 'personalizado';
      const rawStatus = String(incoming.status || 'pendente');
      const status =
        isAdmin && VALID_ORDER_STATUSES.has(rawStatus)
          ? rawStatus
          : existing?.status || 'pendente';

      const nowIso = new Date().toISOString();
      const row: SbOrderRow = {
        id: orderId,
        owner_id: isAdmin ? requestedOwnerId : account.uid,
        owner_name:
          String(incoming.ownerName || account.displayName || 'Participante')
            .trim()
            .slice(0, 100) || 'Participante',
        owner_email:
          String(incoming.ownerEmail || account.email || 'participante@local')
            .trim()
            .slice(0, 150) || 'participante@local',
        level_key: levelKey,
        level_label:
          String(incoming.levelLabel || 'Lista Escolar')
            .trim()
            .slice(0, 120) || 'Lista Escolar',
        people_count: clampNumber(incoming.peopleCount, 1, 10000),
        items_count: clampNumber(incoming.itemsCount, 0, 5000),
        units_count: clampNumber(incoming.unitsCount, 0, 1000000),
        unit_list_price: clampNumber(incoming.unitListPrice, 0, 10000000, 2),
        discount_percent: clampNumber(incoming.discountPercent, 0, 90, 2),
        final_total_price: clampNumber(incoming.finalTotalPrice, 0, 100000000, 2),
        status,
        notes: String(incoming.notes || '').slice(0, 500),
        items_summary: String(incoming.itemsSummary || '').slice(0, 95000),
        levels: Array.isArray(incoming.levels)
          ? incoming.levels.slice(0, 30)
          : [],
        created_at: existing?.created_at || nowIso,
        updated_at: nowIso,
      };

      const saveRes = await sbRequest<SbOrderRow[]>('orders?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: row,
      });

      if (!saveRes.ok) {
        res.status(502).json({ error: saveRes.errorText });
        return;
      }

      res.json({
        ok: true,
        order: mapOrderFromDb(saveRes.data?.[0] || row),
      });
    }
  );

  router.patch(
    '/supabase/orders/:id',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      const account = accResult.account;
      const isPleno = account.active && account.role === 'admin_pleno';
      const isAdmin =
        account.active &&
        (account.role === 'admin_pleno' || account.role === 'admin_secundario');

      const orderId = String(req.params.id || '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 150);

      const existingRes = await sbRequest<SbOrderRow[]>(
        `orders?id=eq.${encodeURIComponent(orderId)}&select=*&limit=1`
      );
      if (!existingRes.ok) {
        res.status(502).json({ error: existingRes.errorText });
        return;
      }
      const existing = existingRes.data?.[0];
      if (!existing) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      if (!isAdmin) {
        if (existing.owner_id !== account.uid || existing.status !== 'pendente') {
          res.status(403).json({ error: 'Sem permissão para editar este pedido.' });
          return;
        }
      }

      const patch = (req.body || {}) as Record<string, unknown>;
      const dbPatch: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };

      if (patch.ownerName !== undefined && isPleno) {
        dbPatch.owner_name =
          String(patch.ownerName).trim().slice(0, 100) || 'Participante';
      }
      if (patch.levelKey !== undefined) {
        const lk = String(patch.levelKey);
        if (VALID_LEVEL_KEYS.has(lk)) dbPatch.level_key = lk;
      }
      if (patch.levelLabel !== undefined) {
        dbPatch.level_label =
          String(patch.levelLabel).trim().slice(0, 120) || 'Lista';
      }
      if (patch.peopleCount !== undefined) {
        dbPatch.people_count = clampNumber(patch.peopleCount, 1, 10000);
      }
      if (patch.itemsCount !== undefined) {
        dbPatch.items_count = clampNumber(patch.itemsCount, 0, 5000);
      }
      if (patch.unitsCount !== undefined) {
        dbPatch.units_count = clampNumber(patch.unitsCount, 0, 1000000);
      }
      if (patch.unitListPrice !== undefined) {
        dbPatch.unit_list_price = clampNumber(patch.unitListPrice, 0, 10000000, 2);
      }
      if (patch.discountPercent !== undefined) {
        dbPatch.discount_percent = clampNumber(patch.discountPercent, 0, 90, 2);
      }
      if (patch.finalTotalPrice !== undefined) {
        dbPatch.final_total_price = clampNumber(
          patch.finalTotalPrice,
          0,
          100000000,
          2
        );
      }
      if (patch.status !== undefined && isAdmin) {
        const st = String(patch.status);
        if (VALID_ORDER_STATUSES.has(st)) dbPatch.status = st;
      }
      if (patch.notes !== undefined) {
        dbPatch.notes = String(patch.notes).slice(0, 500);
      }
      if (patch.itemsSummary !== undefined) {
        dbPatch.items_summary = String(patch.itemsSummary).slice(0, 95000);
      }
      if (patch.levels !== undefined && Array.isArray(patch.levels)) {
        dbPatch.levels = patch.levels.slice(0, 30);
      }

      const updRes = await sbRequest<SbOrderRow[]>(
        `orders?id=eq.${encodeURIComponent(orderId)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: dbPatch,
        }
      );
      if (!updRes.ok) {
        res.status(502).json({ error: updRes.errorText });
        return;
      }

      res.json({
        ok: true,
        order: updRes.data?.[0] ? mapOrderFromDb(updRes.data[0]) : null,
      });
    }
  );

  router.delete(
    '/supabase/orders/:id',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      const account = accResult.account;
      const isPleno = account.active && account.role === 'admin_pleno';
      const orderId = String(req.params.id || '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 150);

      const existingRes = await sbRequest<SbOrderRow[]>(
        `orders?id=eq.${encodeURIComponent(orderId)}&select=id,owner_id,status&limit=1`
      );
      if (!existingRes.ok) {
        res.status(502).json({ error: existingRes.errorText });
        return;
      }
      const existing = existingRes.data?.[0];
      if (!existing) {
        res.json({ ok: true });
        return;
      }

      if (
        !isPleno &&
        !(existing.owner_id === account.uid && existing.status === 'pendente')
      ) {
        res.status(403).json({ error: 'Apenas o Administrador Pleno pode excluir este pedido.' });
        return;
      }

      const delRes = await sbRequest(
        `orders?id=eq.${encodeURIComponent(orderId)}`,
        { method: 'DELETE' }
      );
      if (!delRes.ok) {
        res.status(502).json({ error: delRes.errorText });
        return;
      }
      res.json({ ok: true });
    }
  );

  router.post(
    '/supabase/auth-sync-user',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const body = (req.body || {}) as {
        displayName?: string;
        password?: string;
      };
      const preferredName =
        typeof body.displayName === 'string'
          ? body.displayName.trim().slice(0, 100)
          : '';
      const password =
        typeof body.password === 'string' && body.password.length >= 6
          ? body.password
          : undefined;

      const accResult = await resolveAccountInSupabase(verified, preferredName);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({
          ok: false,
          error: accResult.errorText || 'Falha ao salvar perfil no Supabase.',
        });
        return;
      }

      const authResult = await createSupabaseAuthUser({
        email: verified.email || accResult.account.email,
        password,
        displayName: preferredName || accResult.account.displayName,
        firebaseUid: verified.uid,
      });

      res.json({
        ok: true,
        account: accResult.account,
        authStatus: {
          created: authResult.created,
          alreadyExists: authResult.alreadyExists,
          error: authResult.ok ? undefined : authResult.errorText,
        },
      });
    }
  );

  router.post('/supabase/users', requireAuth, async (req: AuthedRequest, res) => {
    const verified = req.verifiedUser!;
    const accResult = await resolveAccountInSupabase(verified);
    if (!accResult.ok || !accResult.account) {
      res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
      return;
    }
    if (!accResult.account.active || accResult.account.role !== 'admin_pleno') {
      res.status(403).json({ error: 'Apenas o Administrador Pleno pode cadastrar usuários.' });
      return;
    }

    const body = req.body as {
      uid?: string;
      displayName?: string;
      email?: string;
      password?: string;
      role?: string;
      active?: boolean;
    };
    const rawUid = String(body.uid || '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 150);
    const displayName = String(body.displayName || '').trim().slice(0, 100);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 150);
    const password =
      typeof body.password === 'string' && body.password.length >= 6 && body.password.length <= 200
        ? body.password
        : undefined;
    const role = VALID_ROLES.has(String(body.role))
      ? (String(body.role) as SbUserRow['role'])
      : 'usuario';

    if (!displayName || !email.includes('@')) {
      res.status(400).json({ error: 'Dados de usuário inválidos.' });
      return;
    }

    const existingByEmail = await sbRequest<SbUserRow[]>(
      `users?email=eq.${encodeURIComponent(email)}&select=uid&limit=1`
    );
    if (existingByEmail.ok && existingByEmail.data?.[0]) {
      const existingUid = existingByEmail.data[0].uid;
      if (!rawUid || existingUid !== rawUid) {
        res.status(409).json({
          error: 'Este e-mail já está cadastrado na tabela de usuários do Supabase.',
        });
        return;
      }
    }

    const cfg = getSupabaseConfig();
    const usableServiceKey =
      cfg.serviceRoleKey && !isServiceRoleRejected(cfg.serviceRoleKey)
        ? cfg.serviceRoleKey
        : '';

    let resolvedUid = rawUid;
    let authResult: Awaited<ReturnType<typeof createSupabaseAuthUser>>;

    if (!resolvedUid) {
      authResult = await createSupabaseAuthUser({
        email,
        password,
        displayName,
        firebaseUid: '',
      });
      if (authResult.supabaseAuthId) {
        resolvedUid = authResult.supabaseAuthId;
      } else if (authResult.alreadyExists) {
        if (usableServiceKey) {
          const existingAuthId = await findSupabaseAuthUserIdByEmail(
            cfg.baseUrl,
            usableServiceKey,
            email
          );
          if (existingAuthId) {
            resolvedUid = existingAuthId;
            if (password) {
              await updateSupabaseAuthUserById({
                baseUrl: cfg.baseUrl,
                serviceRoleKey: usableServiceKey,
                authUserId: existingAuthId,
                password,
                displayName,
              });
            }
          }
        }
        if (!resolvedUid && authResult.ok) {
          resolvedUid = crypto.randomUUID();
        }
      }
      if (!resolvedUid) {
        res.status(502).json({
          error:
            authResult.errorText ||
            'Não foi possível criar o usuário no Authentication do Supabase.',
        });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const saveRes = await sbRequest<SbUserRow[]>('users?on_conflict=uid', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        uid: resolvedUid,
        display_name: displayName,
        email,
        role,
        active: body.active !== false,
        created_at: nowIso,
        updated_at: nowIso,
      },
    });
    if (!saveRes.ok) {
      res.status(502).json({ error: saveRes.errorText });
      return;
    }

    if (rawUid) {
      authResult = await createSupabaseAuthUser({
        email,
        password,
        displayName,
        firebaseUid: resolvedUid,
      });
      if (authResult.alreadyExists && password && usableServiceKey) {
        const existingAuthId = await findSupabaseAuthUserIdByEmail(
          cfg.baseUrl,
          usableServiceKey,
          email
        );
        if (existingAuthId) {
          await updateSupabaseAuthUserById({
            baseUrl: cfg.baseUrl,
            serviceRoleKey: usableServiceKey,
            authUserId: existingAuthId,
            password,
            displayName,
          });
        }
      }
    }

    const savedRow = saveRes.data?.[0];
    res.json({
      ok: true,
      user: savedRow
        ? mapUserFromDb(savedRow)
        : {
            uid: resolvedUid,
            displayName,
            email,
            role,
            active: body.active !== false,
          },
      authStatus: {
        created: authResult!.created,
        alreadyExists: authResult!.alreadyExists,
        error: authResult!.ok ? undefined : authResult!.errorText,
      },
    });
  });

  router.patch(
    '/supabase/users/:uid',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      if (!accResult.account.active || accResult.account.role !== 'admin_pleno') {
        res.status(403).json({ error: 'Apenas o Administrador Pleno pode alterar permissões.' });
        return;
      }

      const targetUid = String(req.params.uid || '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 150);
      if (!targetUid || targetUid === accResult.account.uid) {
        res.status(400).json({ error: 'Operação não permitida para o próprio usuário.' });
        return;
      }

      const body = (req.body || {}) as {
        role?: string;
        active?: boolean;
        displayName?: string;
      };
      const patch: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (body.role !== undefined && VALID_ROLES.has(body.role)) {
        patch.role = body.role;
      }
      if (typeof body.active === 'boolean') {
        patch.active = body.active;
      }
      if (typeof body.displayName === 'string' && body.displayName.trim()) {
        patch.display_name = body.displayName.trim().slice(0, 100);
      }

      const updRes = await sbRequest<SbUserRow[]>(
        `users?uid=eq.${encodeURIComponent(targetUid)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: patch,
        }
      );
      if (!updRes.ok) {
        res.status(502).json({ error: updRes.errorText });
        return;
      }
      res.json({
        ok: true,
        user: updRes.data?.[0] ? mapUserFromDb(updRes.data[0]) : null,
      });
    }
  );

  router.delete(
    '/supabase/users/:uid',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      if (!accResult.account.active || accResult.account.role !== 'admin_pleno') {
        res.status(403).json({ error: 'Apenas o Administrador Pleno pode excluir usuários.' });
        return;
      }

      const targetUid = String(req.params.uid || '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 150);
      if (!targetUid || targetUid === accResult.account.uid) {
        res.status(400).json({ error: 'Não é possível excluir o próprio usuário.' });
        return;
      }

      const existingRes = await sbRequest<SbUserRow[]>(
        `users?uid=eq.${encodeURIComponent(targetUid)}&select=uid,email,role&limit=1`
      );
      if (!existingRes.ok) {
        res.status(502).json({ error: existingRes.errorText });
        return;
      }
      const existing = existingRes.data?.[0];
      if (!existing) {
        res.json({ ok: true, authDeleted: false });
        return;
      }

      if (
        existing.email &&
        existing.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase()
      ) {
        res.status(403).json({
          error: 'O Administrador Pleno principal não pode ser excluído.',
        });
        return;
      }

      let authDeleted = false;
      let authWarning = '';
      const cfg = getSupabaseConfig();
      if (!cfg.serviceRoleKey) {
        authWarning =
          'Usuário excluído da tabela do app, mas permanece em Authentication → Users no Supabase porque a chave SUPABASE_SERVICE_ROLE_KEY ainda não foi configurada nos Secrets.';
      } else if (isServiceRoleRejected(cfg.serviceRoleKey)) {
        authWarning =
          'Usuário excluído da tabela do app, mas permanece em Authentication → Users no Supabase porque a chave SUPABASE_SERVICE_ROLE_KEY configurada nos Secrets foi recusada como inválida.';
      } else if (cfg.configured) {
        const isUuid =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            targetUid
          );
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          let authUserId = isUuid ? targetUid : '';
          if (!authUserId && existing.email) {
            authUserId = await findSupabaseAuthUserIdByEmail(
              cfg.baseUrl,
              cfg.serviceRoleKey,
              existing.email
            );
            if (!authUserId && isServiceRoleRejected(cfg.serviceRoleKey)) {
              authWarning =
                'Usuário excluído da tabela do app, mas a SUPABASE_SERVICE_ROLE_KEY foi recusada ao acessar Authentication → Users do Supabase.';
            }
          }
          if (authUserId) {
            const delAuthResp = await fetch(
              `${cfg.baseUrl}/auth/v1/admin/users/${encodeURIComponent(authUserId)}`,
              {
                method: 'DELETE',
                headers: buildSupabaseHeaders(cfg.serviceRoleKey),
                signal: controller.signal,
              }
            );
            if (delAuthResp.ok) {
              authDeleted = true;
            } else if (delAuthResp.status === 404) {
              authDeleted = true;
            } else {
              if (delAuthResp.status === 401 || delAuthResp.status === 403) {
                markServiceRoleRejected(cfg.serviceRoleKey);
              }
              authWarning =
                'Usuário excluído da tabela do app, mas o Supabase recusou a exclusão em Authentication → Users (verifique se SUPABASE_SERVICE_ROLE_KEY é a chave service_role / secret correta).';
            }
          }
        } catch {
          authWarning =
            'Usuário excluído da tabela do app, mas houve falha de rede ao remover de Authentication → Users no Supabase.';
        } finally {
          clearTimeout(timer);
        }
      }

      await sbRequest(`workspaces?owner_id=eq.${encodeURIComponent(targetUid)}`, {
        method: 'DELETE',
      }).catch(() => {});

      if (existing.email) {
        await sbRequest(
          `invites?id=eq.${encodeURIComponent(emailToSafeId(existing.email))}`,
          { method: 'DELETE' }
        ).catch(() => {});
      }

      const delRes = await sbRequest(
        `users?uid=eq.${encodeURIComponent(targetUid)}`,
        { method: 'DELETE' }
      );
      if (!delRes.ok) {
        res.status(502).json({ error: delRes.errorText });
        return;
      }

      res.json({
        ok: true,
        authDeleted,
        ...(authWarning ? { authWarning } : {}),
      });
    }
  );

  router.post(
    '/supabase/invites',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      if (!accResult.account.active || accResult.account.role !== 'admin_pleno') {
        res.status(403).json({ error: 'Apenas o Administrador Pleno pode criar pré-cadastros.' });
        return;
      }

      const body = req.body as {
        id?: string;
        email?: string;
        displayName?: string;
        role?: string;
      };
      const email = String(body.email || '').trim().toLowerCase().slice(0, 150);
      const displayName = String(body.displayName || '').trim().slice(0, 100);
      const id =
        String(body.id || emailToSafeId(email))
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 150) || emailToSafeId(email);
      const role =
        body.role === 'admin_secundario' ? 'admin_secundario' : 'usuario';

      if (!email.includes('@') || !displayName) {
        res.status(400).json({ error: 'Dados de pré-cadastro inválidos.' });
        return;
      }

      const saveRes = await sbRequest<SbInviteRow[]>('invites?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=representation',
        body: {
          id,
          email,
          display_name: displayName,
          role,
          created_by: accResult.account.uid,
          created_at: new Date().toISOString(),
        },
      });
      if (!saveRes.ok) {
        res.status(502).json({ error: saveRes.errorText });
        return;
      }
      res.json({
        ok: true,
        invite: saveRes.data?.[0] ? mapInviteFromDb(saveRes.data[0]) : null,
      });
    }
  );

  router.delete(
    '/supabase/invites/:id',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      if (!accResult.account.active || accResult.account.role !== 'admin_pleno') {
        res.status(403).json({ error: 'Apenas o Administrador Pleno pode remover pré-cadastros.' });
        return;
      }
      const inviteId = String(req.params.id || '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 150);

      const delRes = await sbRequest(
        `invites?id=eq.${encodeURIComponent(inviteId)}`,
        { method: 'DELETE' }
      );
      if (!delRes.ok) {
        res.status(502).json({ error: delRes.errorText });
        return;
      }
      res.json({ ok: true });
    }
  );

  router.post(
    '/supabase/migrate',
    requireAuth,
    async (req: AuthedRequest, res) => {
      const verified = req.verifiedUser!;
      const accResult = await resolveAccountInSupabase(verified);
      if (!accResult.ok || !accResult.account) {
        res.status(502).json({ error: accResult.errorText || 'Erro no Supabase.' });
        return;
      }
      const account = accResult.account;
      const isAdmin =
        account.active &&
        (account.role === 'admin_pleno' || account.role === 'admin_secundario');
      if (!isAdmin) {
        res.status(403).json({ error: 'Apenas administradores podem migrar dados para o Supabase.' });
        return;
      }

      const body = (req.body || {}) as {
        users?: Array<{
          uid: string;
          displayName: string;
          email: string;
          role: string;
          active: boolean;
        }>;
        invites?: Array<{
          id: string;
          email: string;
          displayName: string;
          role: string;
          createdBy?: string;
        }>;
        sharedWorkspace?: {
          activeListId: string;
          lists: unknown[];
          discountConfig: Record<string, unknown>;
        } | null;
        orders?: Array<Record<string, unknown>>;
      };

      const nowIso = new Date().toISOString();
      const summary = { users: 0, invites: 0, workspaces: 0, orders: 0 };

      if (Array.isArray(body.users) && body.users.length > 0 && account.role === 'admin_pleno') {
        const userRows: SbUserRow[] = body.users
          .filter((u) => u && u.uid && u.email)
          .slice(0, 500)
          .map((u) => ({
            uid: String(u.uid).slice(0, 150),
            display_name: String(u.displayName || 'Usuário').slice(0, 100),
            email: String(u.email).trim().toLowerCase().slice(0, 150),
            role: VALID_ROLES.has(u.role)
              ? (u.role as SbUserRow['role'])
              : 'usuario',
            active: u.active !== false,
            created_at: nowIso,
            updated_at: nowIso,
          }));
        if (userRows.length > 0) {
          const r = await sbRequest('users?on_conflict=uid', {
            method: 'POST',
            prefer: 'resolution=merge-duplicates',
            body: userRows,
          });
          if (!r.ok) {
            res.status(502).json({ error: `Erro ao migrar usuários: ${r.errorText}` });
            return;
          }
          summary.users = userRows.length;
        }
      }

      if (Array.isArray(body.invites) && body.invites.length > 0 && account.role === 'admin_pleno') {
        const invRows: SbInviteRow[] = body.invites
          .filter((i) => i && i.id && i.email)
          .slice(0, 500)
          .map((i) => ({
            id: String(i.id).slice(0, 150),
            email: String(i.email).trim().toLowerCase().slice(0, 150),
            display_name: String(i.displayName || 'Convidado').slice(0, 100),
            role: i.role === 'admin_secundario' ? 'admin_secundario' : 'usuario',
            created_by: String(i.createdBy || account.uid).slice(0, 150),
            created_at: nowIso,
          }));
        if (invRows.length > 0) {
          const r = await sbRequest('invites?on_conflict=id', {
            method: 'POST',
            prefer: 'resolution=merge-duplicates',
            body: invRows,
          });
          if (!r.ok) {
            res.status(502).json({ error: `Erro ao migrar pré-cadastros: ${r.errorText}` });
            return;
          }
          summary.invites = invRows.length;
        }
      }

      if (
        body.sharedWorkspace &&
        Array.isArray(body.sharedWorkspace.lists) &&
        body.sharedWorkspace.lists.length > 0
      ) {
        const r = await sbRequest('shared_workspaces?on_conflict=id', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: {
            id: 'coletiva',
            updated_by: account.uid,
            active_list_id: String(
              body.sharedWorkspace.activeListId || 'default'
            ).slice(0, 128),
            lists: body.sharedWorkspace.lists.slice(0, 25),
            discount_config: body.sharedWorkspace.discountConfig || {},
            updated_at: nowIso,
          },
        });
        if (!r.ok) {
          res.status(502).json({ error: `Erro ao migrar listas: ${r.errorText}` });
          return;
        }
        summary.workspaces = 1;
      }

      if (Array.isArray(body.orders) && body.orders.length > 0) {
        const orderRows: SbOrderRow[] = body.orders
          .filter((o) => o && o.id && o.ownerId)
          .slice(0, 500)
          .map((o) => ({
            id: String(o.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 150),
            owner_id: String(o.ownerId).slice(0, 150),
            owner_name: String(o.ownerName || 'Participante').slice(0, 100),
            owner_email: String(o.ownerEmail || 'participante@local').slice(0, 150),
            level_key: VALID_LEVEL_KEYS.has(String(o.levelKey))
              ? String(o.levelKey)
              : 'personalizado',
            level_label: String(o.levelLabel || 'Lista Escolar').slice(0, 120),
            people_count: clampNumber(o.peopleCount, 1, 10000),
            items_count: clampNumber(o.itemsCount, 0, 5000),
            units_count: clampNumber(o.unitsCount, 0, 1000000),
            unit_list_price: clampNumber(o.unitListPrice, 0, 10000000, 2),
            discount_percent: clampNumber(o.discountPercent, 0, 90, 2),
            final_total_price: clampNumber(o.finalTotalPrice, 0, 100000000, 2),
            status: VALID_ORDER_STATUSES.has(String(o.status))
              ? String(o.status)
              : 'pendente',
            notes: String(o.notes || '').slice(0, 500),
            items_summary: String(o.itemsSummary || '').slice(0, 95000),
            levels: Array.isArray(o.levels) ? o.levels.slice(0, 30) : [],
            created_at: nowIso,
            updated_at: nowIso,
          }));
        if (orderRows.length > 0) {
          const r = await sbRequest('orders?on_conflict=id', {
            method: 'POST',
            prefer: 'resolution=merge-duplicates',
            body: orderRows,
          });
          if (!r.ok) {
            res.status(502).json({ error: `Erro ao migrar pedidos: ${r.errorText}` });
            return;
          }
          summary.orders = orderRows.length;
        }
      }

      res.json({ ok: true, summary });
    }
  );

  return router;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.use('/api', buildApiRouter());

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lista Coletiva server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
